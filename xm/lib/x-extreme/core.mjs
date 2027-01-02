/** Helpers shared by the measured and the evidence modes of `xm what-if`. */

import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { modifyJSON } from '../x-build/core.mjs';

const OUTPUT_TAIL_CHARS = 2000;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;

export class UsageError extends Error {}

class Interrupted extends Error {
  constructor({ name, exitCode }) {
    super(`stopped by ${name}`);
    this.exitCode = exitCode;
  }
}

let stopRunning = null;
let interruption = null;

/** Lets a signal stop the running command and unwind through `finally`, so no process or checkout stays behind. */
export function unwindOnSignals() {
  for (const [name, exitCode] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(name, () => {
      interruption ??= { name, exitCode };
      stopRunning?.();
    });
  }
}

const REPEATABLE = ['protect', 'scope', 'exclude', 'case', 'tests', 'broken', 'checker', 'question'];
const SWITCHES = ['json', 'all', 'searched'];

export function parseArgs(args, allowed) {
  const flags = Object.fromEntries(REPEATABLE.map((name) => [name, []]));
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || !allowed.includes(name)) throw new UsageError(`unknown argument: ${args[i]}`);
    if (SWITCHES.includes(name)) { flags[name] = true; continue; }
    const value = args[++i];
    if (!value?.trim()) throw new UsageError(`--${name} needs a value`);
    if (REPEATABLE.includes(name)) flags[name].push(value);
    else flags[name] = value;
  }
  return flags;
}

export function required(flags, names) {
  for (const name of names) if (!flags[name]?.length) throw new UsageError(`--${name} is required`);
}

export function positiveInteger(raw, fallback, name) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new UsageError(`--${name} must be a positive integer`);
  return value;
}

export function git(args, cwd, env) {
  const result = spawnSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}

export function cleanHead() {
  const dirty = git(['status', '--porcelain', '--', ':/']).trim();
  if (dirty) throw new Error(`commit the attempt first; the working tree has uncommitted changes:\n${dirty}`);
  return git(['rev-parse', 'HEAD']).trim();
}

/**
 * Runs the command in its own process group, and stops what is
 * left of the group at the end, so no child runs into the next measurement.
 */
export async function runShell(command, timeout, cwd) {
  const started = process.hrtime.bigint();
  const child = spawn(command, { cwd, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = { stdout: [], stderr: [] };
  let bytes = 0;
  let stopped = null;
  const killGroup = () => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      // macOS answers EPERM when only exited processes are left in the group.
      if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error;
    }
  };
  const stop = (reason) => {
    stopped ??= reason;
    killGroup();
    child.stdout.destroy();
    child.stderr.destroy();
  };
  for (const name of ['stdout', 'stderr']) {
    child[name].on('data', (chunk) => {
      chunks[name].push(chunk);
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) stop('too much output');
    });
  }
  const timer = setTimeout(() => stop(`timed out after ${timeout} ms`), timeout);
  stopRunning = () => stop('interrupted');
  if (interruption) stopRunning();
  let status;
  let signal;
  try {
    [status, signal] = await new Promise((done, fail) => {
      child.on('error', fail);
      child.on('close', (...result) => done(result));
    });
  } finally {
    clearTimeout(timer);
    stopRunning = null;
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  killGroup();
  if (interruption) throw new Interrupted(interruption);
  const output = Buffer.concat([...chunks.stdout, ...chunks.stderr]).toString('utf8');
  if (status === 0 && !stopped) return { ok: true, ms, output };
  const cause = stopped ?? (signal ? `signal ${signal}` : `exit ${status}`);
  return { ok: false, stopped: Boolean(stopped), ms, output, error: `${cause}: ${command}\n${output.trim().slice(-OUTPUT_TAIL_CHARS)}` };
}

/** An error when a command moved HEAD or left changes, because the result then no longer describes the commit. */
export function changedSince(commit) {
  try {
    return cleanHead() === commit ? null : 'the command moved HEAD';
  } catch (error) {
    return `the command changed the working tree; ${error.message}`;
  }
}

export const topLevel = () => git(['rev-parse', '--show-toplevel']).trim();
export const storeDir = () => join(topLevel(), '.xm', 'extreme');

/** A tracked run file would be rolled back together with a rejected attempt. */
export function requireIgnoredStore() {
  if (spawnSync('git', ['check-ignore', '-q', join(storeDir(), `${newId()}.json`)]).status !== 0) throw new Error('add .xm/ to .gitignore first; run records must stay outside the attempt commits');
}

export const newId = () => new Date().toISOString().replace(/\D/g, '') + '-' + randomUUID();

export function save(run) {
  mkdirSync(storeDir(), { recursive: true });
  writeFileSync(join(storeDir(), `${run.id}.json`), `${JSON.stringify(run, null, 2)}\n`);
}

/** Adds the claim to the stored run, because another `try` can finish while this one runs its commands. */
export const recordClaim = (id, claim) => modifyJSON(join(storeDir(), `${id}.json`), (run) => {
  run.claims.push(claim);
  return run;
});

export const recordRecheck = (id, index, recheck) => modifyJSON(join(storeDir(), `${id}.json`), (run) => {
  run.claims[index].recheck = recheck;
  return run;
});

export function load(id, modes) {
  const dir = storeDir();
  const latest = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')).sort().at(-1) : undefined;
  if (id && !/^[\w-]+$/.test(id)) throw new UsageError('--id has an invalid format');
  const file = id ? `${id}.json` : latest;
  if (!file || !existsSync(join(dir, file))) throw new Error('no extreme run found; start one with `xm what-if init` or `xm what-if open`');
  const run = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  run.mode ??= 'faster'; // runs recorded before the other modes existed
  if (modes && !modes.includes(run.mode)) throw new UsageError(`run ${run.id} uses the ${run.mode} mode, which does not have this command; pass --id for another run`);
  return run;
}
