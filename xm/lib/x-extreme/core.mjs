/** Helpers shared by the measured and the evidence modes of `xm extreme`. */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUTPUT_TAIL_CHARS = 2000;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;

export class UsageError extends Error {}

const REPEATABLE = ['protect', 'scope', 'exclude', 'case', 'tests', 'broken', 'checker'];

export function parseArgs(args, allowed) {
  const flags = Object.fromEntries(REPEATABLE.map((name) => [name, []]));
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || !allowed.includes(name)) throw new UsageError(`unknown argument: ${args[i]}`);
    if (name === 'json') { flags.json = true; continue; }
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

export function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}

export function cleanHead() {
  const dirty = git(['status', '--porcelain', '--', ':/']).trim();
  if (dirty) throw new Error(`commit the attempt first; the working tree has uncommitted changes:\n${dirty}`);
  return git(['rev-parse', 'HEAD']).trim();
}

export const tail = (result) => `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().slice(-OUTPUT_TAIL_CHARS);

export function runShell(command, timeout, cwd) {
  const started = process.hrtime.bigint();
  const result = spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout, maxBuffer: MAX_OUTPUT_BYTES });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status === 0) return { ok: true, ms, output };
  const cause = result.error?.message ?? (result.signal ? `signal ${result.signal}` : `exit ${result.status}`);
  return { ok: false, ms, output, error: `${cause}: ${command}\n${tail(result)}` };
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
  if (spawnSync('git', ['check-ignore', '-q', join(storeDir(), 'run.json')]).status !== 0) throw new Error('add .xm/ to .gitignore first; run records must stay outside the attempt commits');
}

export const newId = () => new Date().toISOString().replace(/\D/g, '').slice(0, 17);

export function save(run) {
  mkdirSync(storeDir(), { recursive: true });
  writeFileSync(join(storeDir(), `${run.id}.json`), `${JSON.stringify(run, null, 2)}\n`);
}

export function load(id, modes) {
  const dir = storeDir();
  const latest = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')).sort().at(-1) : undefined;
  if (id && !/^[\w-]+$/.test(id)) throw new UsageError('--id has an invalid format');
  const file = id ? `${id}.json` : latest;
  if (!file || !existsSync(join(dir, file))) throw new Error('no extreme run found; start one with `xm extreme init` or `xm extreme open`');
  const run = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  run.mode ??= 'faster'; // runs recorded before the other modes existed
  if (modes && !modes.includes(run.mode)) throw new UsageError(`run ${run.id} uses the ${run.mode} mode, which does not have this command; pass --id for another run`);
  return run;
}
