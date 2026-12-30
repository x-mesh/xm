#!/usr/bin/env node
/**
 * x-extreme-cli.mjs — the yardstick behind /xm:extreme. It times a frozen
 * command, checks every timed run, and decides keep or revert, so that a
 * speedup is a recorded measurement and not the model's own claim.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isMainModule } from './is-main-module.mjs';

export const STALL_LIMIT = 3;
const MIN_GAIN = 0.03;
const MIN_GAIN_SINGLE_RUN = 0.3;
const DEFAULT_RUNS = 3;
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const OUTPUT_TAIL_CHARS = 2000;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

const USAGE = `Usage: xm extreme <command>

  init --target TEXT --goal 100x --measure CMD --check CMD --protect PATH [--protect PATH ...]
       [--runs ${DEFAULT_RUNS}] [--timeout-ms N]     Freeze the yardstick and time the baseline
  measure --note TEXT [--id ID]        Time the committed attempt and decide keep or revert
  audit --cmd CMD [--id ID]            Run the held-out check against the best commit
  status [--id ID]                     Show the baseline, attempts, and speedup

All commands accept --json. Exit codes: 0 ok or keep, 1 error, 2 usage, 3 revert or failed audit.
`;

class UsageError extends Error {}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Keep only when every candidate run beats every run of the current best, and
 * the medians differ by the minimum gain. scripts/sim-extreme-verdict.mjs shows
 * the false-keep rate; one run has no spread to compare, so it needs a larger gain.
 */
export function judge(bestTimes, candidateTimes) {
  const gain = 1 - median(candidateTimes) / median(bestTimes);
  const single = Math.min(bestTimes.length, candidateTimes.length) < 3;
  const required = single ? MIN_GAIN_SINGLE_RUN : MIN_GAIN;
  if (Math.max(...candidateTimes) >= Math.min(...bestTimes)) return { keep: false, gain, reason: 'the run times overlap with the current best' };
  if (gain < required) return { keep: false, gain, reason: `the gain is below ${required * 100}%` };
  return { keep: true, gain, reason: 'every run is faster than the current best' };
}

export function parseGoal(raw) {
  const match = /^(\d+(?:\.\d+)?)x$/i.exec(raw ?? '');
  const goal = match ? Number(match[1]) : NaN;
  if (!Number.isFinite(goal) || goal <= 1) throw new UsageError('--goal must be a multiplier above 1, such as 100x');
  return goal;
}

function parseArgs(args, allowed) {
  const flags = { protect: [] };
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || !allowed.includes(name)) throw new UsageError(`unknown argument: ${args[i]}`);
    if (name === 'json') { flags.json = true; continue; }
    const value = args[++i];
    if (!value?.trim()) throw new UsageError(`--${name} needs a value`);
    if (name === 'protect') flags.protect.push(value);
    else flags[name] = value;
  }
  return flags;
}

function required(flags, names) {
  for (const name of names) if (!flags[name]) throw new UsageError(`--${name} is required`);
}

function positiveInteger(raw, fallback, name) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new UsageError(`--${name} must be a positive integer`);
  return value;
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}

function cleanHead() {
  const dirty = git(['status', '--porcelain', '--', ':/']).trim();
  if (dirty) throw new Error(`commit the attempt first; the working tree has uncommitted changes:\n${dirty}`);
  return git(['rev-parse', 'HEAD']).trim();
}

/** Git blob ids of the protected paths, so an attempt cannot edit the tests or the yardstick. */
function protectedDigest(paths) {
  const listing = git(['ls-tree', '-r', 'HEAD', '--', ...paths]);
  for (const path of paths) {
    if (!git(['ls-tree', 'HEAD', '--', path]).trim()) throw new Error(`--protect ${path} matches no committed file`);
  }
  return createHash('sha256').update(listing).digest('hex');
}

const tail = (result) => `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().slice(-OUTPUT_TAIL_CHARS);

function runShell(command, timeout) {
  const started = process.hrtime.bigint();
  const result = spawnSync(command, { shell: true, encoding: 'utf8', timeout, maxBuffer: MAX_OUTPUT_BYTES });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  if (result.status === 0) return { ok: true, ms };
  const cause = result.error?.message ?? (result.signal ? `signal ${result.signal}` : `exit ${result.status}`);
  return { ok: false, ms, error: `${cause}: ${command}\n${tail(result)}` };
}

/** An error when a command moved HEAD or left changes, because the result then no longer describes the commit. */
function changedSince(commit) {
  try {
    return cleanHead() === commit ? null : 'the command moved HEAD';
  } catch (error) {
    return `the command changed the working tree; ${error.message}`;
  }
}

/** Times the command and checks each run. The check is not part of the time. */
function timeRuns(run, commit) {
  const times = [];
  for (let i = 0; i < run.runs; i++) {
    const measured = runShell(run.measure, run.timeout_ms);
    if (!measured.ok) return { ok: false, times, error: `measure run ${i + 1} failed, ${measured.error}` };
    const checked = runShell(run.check, run.timeout_ms);
    if (!checked.ok) return { ok: false, times, error: `check after run ${i + 1} failed, ${checked.error}` };
    const changed = changedSince(commit);
    if (changed) return { ok: false, times, error: `run ${i + 1} is not valid: ${changed}` };
    times.push(Math.round(measured.ms));
  }
  return { ok: true, times };
}

const storeDir = () => join(git(['rev-parse', '--show-toplevel']).trim(), '.xm', 'extreme');

function save(run) {
  mkdirSync(storeDir(), { recursive: true });
  writeFileSync(join(storeDir(), `${run.id}.json`), `${JSON.stringify(run, null, 2)}\n`);
}

function load(id) {
  const dir = storeDir();
  const latest = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')).sort().at(-1) : undefined;
  if (id && !/^[\w-]+$/.test(id)) throw new UsageError('--id has an invalid format');
  const file = id ? `${id}.json` : latest;
  if (!file || !existsSync(join(dir, file))) throw new Error('no extreme run found; start one with `xm extreme init`');
  return JSON.parse(readFileSync(join(dir, file), 'utf8'));
}

export function summarize(run) {
  const speedup = median(run.baseline.times) / median(run.best.times);
  const lastKeep = run.attempts.findLastIndex((attempt) => attempt.verdict === 'keep');
  const stalled = run.attempts.length - 1 - lastKeep;
  const goalMet = speedup >= run.goal;
  const audited = run.audit?.commit === run.best.commit ? (run.audit.ok ? 'passed' : 'failed') : 'missing';
  let next = 'continue';
  if (goalMet || stalled >= STALL_LIMIT) next = audited === 'missing' ? 'audit' : 'stop';
  return { id: run.id, target: run.target, goal: run.goal, speedup: Number(speedup.toFixed(2)), goal_met: goalMet, baseline_ms: median(run.baseline.times), best_ms: median(run.best.times), best_commit: run.best.commit, attempts: run.attempts.length, stalled, audit: audited, next };
}

function init(args) {
  const flags = parseArgs(args, ['target', 'goal', 'measure', 'check', 'protect', 'runs', 'timeout-ms', 'json']);
  required(flags, ['target', 'goal', 'measure', 'check']);
  if (!flags.protect.length) throw new UsageError('--protect is required: name the tests and scripts that define a correct result');
  const run = {
    schema_version: 1,
    id: new Date().toISOString().replace(/\D/g, '').slice(0, 17),
    target: flags.target,
    goal: parseGoal(flags.goal),
    measure: flags.measure,
    check: flags.check,
    protect: flags.protect,
    runs: positiveInteger(flags.runs, DEFAULT_RUNS, 'runs'),
    timeout_ms: positiveInteger(flags['timeout-ms'], DEFAULT_TIMEOUT_MS, 'timeout-ms'),
  };
  // A tracked run file would be rolled back together with a rejected attempt.
  if (spawnSync('git', ['check-ignore', '-q', join(storeDir(), 'run.json')]).status !== 0) throw new Error('add .xm/ to .gitignore first; run records must stay outside the attempt commits');
  const commit = cleanHead();
  run.protected_sha256 = protectedDigest(run.protect);
  const timed = timeRuns(run, commit);
  if (!timed.ok) throw new Error(`the baseline is not valid: ${timed.error}`);
  run.baseline = { commit, times: timed.times };
  run.best = run.baseline;
  run.attempts = [];
  save(run);
  return { code: 0, result: summarize(run) };
}

function measure(args) {
  const flags = parseArgs(args, ['note', 'id', 'json']);
  required(flags, ['note']);
  const run = load(flags.id);
  const commit = cleanHead();
  if (commit === run.best.commit) throw new Error('HEAD is the current best commit; commit an attempt first');
  const attempt = { commit, note: flags.note, times: [] };
  if (protectedDigest(run.protect) !== run.protected_sha256) {
    Object.assign(attempt, { verdict: 'revert', reason: `a protected path changed: ${run.protect.join(', ')}` });
  } else {
    const timed = timeRuns(run, commit);
    const verdict = timed.ok ? judge(run.best.times, timed.times) : { keep: false, reason: timed.error };
    Object.assign(attempt, { times: timed.times, verdict: verdict.keep ? 'keep' : 'revert', reason: verdict.reason });
  }
  // Restoring the tree also undoes a merge commit, which `git revert` refuses without a mainline.
  // The command stops on uncommitted work, because the restore would overwrite it.
  const previousBest = run.best.commit;
  if (attempt.verdict === 'keep') run.best = { commit, times: attempt.times };
  run.attempts.push(attempt);
  save(run);
  const revert = attempt.verdict === 'revert' ? { revert_command: `{ git diff --quiet HEAD || { echo 'uncommitted changes: commit or discard them first' >&2; false; }; } && git restore --source=${previousBest} --staged --worktree ':/' && git commit --allow-empty -m 'revert: restore ${previousBest.slice(0, 8)}'` } : {};
  return { code: attempt.verdict === 'keep' ? 0 : 3, result: { attempt, ...revert, ...summarize(run) } };
}

function audit(args) {
  const flags = parseArgs(args, ['cmd', 'id', 'json']);
  required(flags, ['cmd']);
  const run = load(flags.id);
  const head = cleanHead();
  // After a revert HEAD is a new commit with the best commit's tree, so compare trees, not ids.
  if (git(['rev-parse', 'HEAD^{tree}']) !== git(['rev-parse', `${run.best.commit}^{tree}`])) throw new Error(`HEAD does not match the best commit ${run.best.commit}; revert the rejected attempts first`);
  const checked = runShell(flags.cmd, run.timeout_ms);
  const error = checked.ok ? changedSince(head) : checked.error;
  run.audit = { commit: run.best.commit, cmd: flags.cmd, ok: !error, ...(error ? { error } : {}) };
  save(run);
  return { code: error ? 3 : 0, result: { audit_result: run.audit, ...summarize(run) } };
}

function status(args) {
  const run = load(parseArgs(args, ['id', 'json']).id);
  return { code: 0, result: { ...summarize(run), history: run.attempts } };
}

function print(result) {
  const lines = [];
  if (result.attempt) lines.push(`${result.attempt.verdict}: ${result.attempt.reason}`);
  if (result.revert_command) lines.push(`revert with: ${result.revert_command}`);
  if (result.audit_result?.error) lines.push(result.audit_result.error);
  for (const item of result.history ?? []) lines.push(`${item.verdict}  ${item.times.join('/') || '-'} ms  ${item.note}`);
  lines.push(`${result.target}: ${result.baseline_ms} ms -> ${result.best_ms} ms (${result.speedup}x of ${result.goal}x), audit ${result.audit}, next: ${result.next}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

const COMMANDS = { init, measure, audit, status };

if (isMainModule(import.meta.url)) {
  const [name, ...args] = process.argv.slice(2);
  if (!name || name === 'help' || name === '--help') {
    process.stdout.write(USAGE);
  } else {
    try {
      if (!Object.hasOwn(COMMANDS, name)) throw new UsageError(`unknown command: ${name}`);
      const { code, result } = COMMANDS[name](args);
      if (args.includes('--json')) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      else print(result);
      process.exitCode = code;
    } catch (error) {
      process.stderr.write(`xm extreme: ${error.message}\n${error instanceof UsageError ? `\n${USAGE}` : ''}`);
      process.exitCode = error instanceof UsageError ? 2 : 1;
    }
  }
}
