/**
 * json-file.mjs — the lock and the atomic write behind every JSON file that
 * several xm processes update. Node built-ins only: x-dashboard, x-panel, and x-memory
 * ship without x-build and carry a copy of this file (scripts/sync-bundle.sh).
 */

import { mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

// Park the thread without burning CPU. Every caller is synchronous, so there is
// no await to yield on; Atomics.wait on a private SharedArrayBuffer is the only
// real sleep available here.
const SLEEP_SAB = new Int32Array(new SharedArrayBuffer(4));
export function sleepSync(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(SLEEP_SAB, 0, 0, ms);
}

// How long a writer waits for a contended lock before failing loud. Longer than
// DEAD_OWNER_MS, so the next writer reclaims a lock left by a crashed process.
const LOCK_WAIT_MS = 2500;
// Not zero: a live owner in another PID namespace (a container) also looks dead.
const DEAD_OWNER_MS = 1000;
// A lock without a PID may belong to a live writer that has not written it yet.
const UNKNOWN_OWNER_MS = 10_000;

function* acquire(path) {
  const lockPath = path + '.lock';
  mkdirSync(dirname(path), { recursive: true });

  // Acquire the lock FIRST (separate from running fn), so an error from fn
  // propagates cleanly instead of being mistaken for lock contention.
  let acquired = false;
  const waitStarted = Date.now();
  let backoffMs = 1;
  while (!acquired && Date.now() - waitStarted < LOCK_WAIT_MS) {
    try {
      writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
      acquired = true;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e; // unexpected fs error — surface it
      // Reclaim a lock left behind by a crashed process.
      // Without this, one stale .lock degraded every later write forever.
      try {
        if (deadStaleOwner(lockPath) && reclaimDeadOwner(lockPath)) continue;
      } catch (error) { if (error.code !== 'ENOENT') throw error; continue; }
      // Lock genuinely held by a live writer. Sleep for real instead of spinning:
      // a busy-spin burns the very CPU the lock holder needs to finish, so under
      // load (N concurrent writers) every waiter slowed everyone down and the old
      // fixed 50×20ms budget ran out. Jittered backoff also breaks the lockstep
      // retries that made waiters collide on the same instant.
      yield Math.max(1, Math.round(backoffMs * (0.5 + Math.random())));
      backoffMs = Math.min(backoffMs * 2, 40);
    }
  }

  if (!acquired) {
    // Fail loud (L6): never silently write unlocked — a concurrent writer may be
    // mid-update and an unlocked write would clobber it. Surface the contention.
    process.stderr.write(`[xm] lock contention on ${path} — could not acquire ${lockPath} within ${LOCK_WAIT_MS}ms.\n`);
    process.stderr.write(`     If a process crashed, remove the stale lock: rm ${JSON.stringify(lockPath)}\n`);
    throw new Error(`could not acquire lock for ${path}`);
  }

  return lockPath;
}

function reclaimDeadOwner(lockPath) {
  const guard = lockPath + '.reap';
  try { writeFileSync(guard, String(process.pid), { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    // Serialize recovery of a dead reaper just as we serialize recovery of a dead writer.
    if (deadStaleOwner(guard)) reclaimDeadOwner(guard);
    return false;
  }
  try {
    if (!deadStaleOwner(lockPath)) return false;
    unlinkSync(lockPath);
    return true;
  } finally { unlinkSync(guard); }
}

function deadStaleOwner(path) {
  let pid;
  try { pid = Number(readFileSync(path, 'utf8')); }
  catch (error) {
    // Another user's private lock in a shared directory: the owner is unknown, so wait for it.
    if (error.code === 'EACCES') return false;
    throw error;
  }
  const age = Date.now() - statSync(path).mtimeMs;
  // A writer killed between creating the lock and writing its PID leaves no owner to check.
  if (!Number.isSafeInteger(pid) || pid <= 0) return age > UNKNOWN_OWNER_MS;
  if (age <= DEAD_OWNER_MS) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

/** Read and update inside the synchronous callback while holding the non-reentrant lock. */
export function withFileLock(path, fn) {
  const attempts = acquire(path);
  let step = attempts.next();
  while (!step.done) { sleepSync(step.value); step = attempts.next(); }
  return runLocked(step.value, fn);
}

export async function withFileLockAsync(path, fn) {
  const attempts = acquire(path);
  let step = attempts.next();
  while (!step.done) { await new Promise(resolve => setTimeout(resolve, step.value)); step = attempts.next(); }
  const lockPath = step.value;
  try { return await fn(); }
  finally { release(lockPath); }
}

function runLocked(lockPath, fn) {
  try {
    return fn();
  } finally {
    release(lockPath);
  }
}

function release(lockPath) {
  try { unlinkSync(lockPath); } catch { /* best effort */ }
}

export function writeJSONAtomic(path, data) {
  writeFileAtomic(path, JSON.stringify(data, null, 2) + '\n');
}

/** Replaces the file in one step. The temporary name is unique, so two writers never share it. */
export function writeFileAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}
