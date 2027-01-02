#!/usr/bin/env node
/**
 * x-extreme-cli.mjs — the yardstick behind /xm:what-if. It scores committed
 * attempts (faster, smaller) and tests claims (break, bugs, prove), so that a
 * result is a recorded measurement and not the model's own claim.
 */

import { createHash } from 'node:crypto';

import { isMainModule } from './is-main-module.mjs';
import { countTokens, tokensGainedOutside } from './x-extreme/count.mjs';
import { DEFAULT_TIMEOUT_MS, UsageError, changedSince, cleanHead, git, load, newId, parseArgs, positiveInteger, required, requireIgnoredStore, runShell, save, unwindOnSignals } from './x-extreme/core.mjs';
import { EVIDENCE_MODES, applyBroken, inCheckout, open, printEvidence, recheck, summarizeEvidence, tryClaim } from './x-extreme/evidence.mjs';
import { loopCommand, printLoop } from './x-extreme/loop.mjs';

export const STALL_LIMIT = 3;
const MIN_GAIN = 0.03;
const MIN_GAIN_SINGLE_RUN = 0.3;
const DEFAULT_RUNS = 3;
const ROUNDING_ERROR = 1e-9;
const MEASURED_MODES = ['faster', 'smaller'];

const USAGE = `Usage: xm what-if <command>

Measured modes: a score, committed attempts, keep or revert
  init --target TEXT --goal 100x --measure CMD --check CMD --protect PATH
       [--runs ${DEFAULT_RUNS}] [--timeout-ms N]     Freeze the yardstick and time the baseline
  init --mode smaller --target TEXT --goal 50% --scope PATH --check CMD --protect PATH
       [--exclude PATH] [--timeout-ms N]     Freeze the yardstick and count the code tokens
  measure --note TEXT [--id ID]        Score the committed attempt and decide keep or revert
  audit --cmd CMD [--broken PATCH] [--id ID]
                                       Run the held-out check against the best commit; with
                                       --broken it must also fail on that broken version

Evidence modes: a claim, commands that test it, a verdict
  open --mode break|bugs|prove --target TEXT [--case FIX_COMMIT ...]
  try  break: --claim TEXT --stress CMD --control CMD --expect TEXT [--runs 10]
       bugs:  --case FIX_COMMIT --tests PATH --cmd CMD --expect TEXT
       prove: --claim TEXT --domain N --cmd CMD --checker PATH --broken PATCH
       [--timeout-ms N] [--id ID]
  recheck [--claim TEXT] [--id ID]     break: run the reproduced claims again after a fix

  status [--id ID]                     Show the attempts or claims and their verdicts

Loop: a queue of challenges, one round and one worktree at a time
  loop start --topic TEXT --all|--rounds N [--check CMD] [--base REF] [--max-minutes 240]
       [--dry-limit 3] [--timeout-ms N]
  loop add --mode MODE --target TEXT --why TEXT [--goal GOAL]
                                       Queue a challenge; exit 3 when it is already known
  loop next [--searched]               Open the next round, ask for a search, or stop
  loop finish --round N --summary TEXT [--question TEXT] [--error TEXT]
                                       Read the verdicts of the round and close it
  loop stop --reason TEXT              End the loop before its limit
  loop status                          Show every round, branch, and open question
  All loop commands take --id LOOP.

--protect, --scope, --exclude, --case, --tests, --checker, --broken, and --question repeat. All commands
accept --json. Exit codes: 0 ok, keep, a claim settled by evidence, or every rechecked
claim fixed; 1 error; 2 usage; 3 revert, failed audit, a claim without enough evidence, a
rechecked claim that is not fixed, a known loop challenge, or a round whose check failed.
`;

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

/** Token counts have no noise, so any decrease that passes the check is a gain. */
export function judgeSize(best, candidate) {
  const gain = 1 - candidate / best;
  return candidate < best ? { keep: true, gain, reason: 'fewer code tokens than the current best' } : { keep: false, gain, reason: `the count did not go down (${best} to ${candidate})` };
}

export function parseReduction(raw) {
  const match = /^(\d+(?:\.\d+)?)%$/.exec(raw ?? '');
  const goal = match ? Number(match[1]) / 100 : NaN;
  if (!(goal > 0 && goal < 1)) throw new UsageError('--goal must be a reduction between 0% and 100%, such as 50%');
  return goal;
}

export function parseGoal(raw) {
  const match = /^(\d+(?:\.\d+)?)x$/i.exec(raw ?? '');
  const goal = match ? Number(match[1]) : NaN;
  if (!Number.isFinite(goal) || goal <= 1) throw new UsageError('--goal must be a multiplier above 1, such as 100x');
  return goal;
}

/** Git blob ids of the protected paths, so an attempt cannot edit the tests or the yardstick. */
function protectedDigest(paths) {
  const listing = git(['ls-tree', '-r', 'HEAD', '--', ...paths]);
  return createHash('sha256').update(listing).digest('hex');
}

/** Times the command and checks each run. The check is not part of the time. */
async function timeRuns(run, commit) {
  const times = [];
  for (let i = 0; i < run.runs; i++) {
    const measured = await runShell(run.measure, run.timeout_ms);
    if (!measured.ok) return { ok: false, times, error: `measure run ${i + 1} failed, ${measured.error}` };
    const checked = await runShell(run.check, run.timeout_ms);
    if (!checked.ok) return { ok: false, times, error: `check after run ${i + 1} failed, ${checked.error}` };
    const changed = changedSince(commit);
    if (changed) return { ok: false, times, error: `run ${i + 1} is not valid: ${changed}` };
    times.push(Math.round(measured.ms));
  }
  return { ok: true, times };
}

/** Code moved out of the scope still counts, and code removed outside the scope does not. */
async function scoreSize(run, commit, baseline = commit) {
  const score = countTokens(run.scope, run.exclude) + tokensGainedOutside(baseline, run.scope, run.exclude);
  const checked = await runShell(run.check, run.timeout_ms);
  if (!checked.ok) return { ok: false, times: [score], error: `check failed, ${checked.error}` };
  const changed = changedSince(commit);
  return changed ? { ok: false, times: [score], error: `the check is not valid: ${changed}` } : { ok: true, times: [score] };
}

const scoreRun = (run, commit) => (run.mode === 'smaller' ? scoreSize(run, commit, run.baseline?.commit) : timeRuns(run, commit));

export function summarize(run) {
  if (EVIDENCE_MODES.includes(run.mode)) return summarizeEvidence(run);
  const baseline = median(run.baseline.times);
  const best = median(run.best.times);
  const speedup = baseline / best;
  const lastKeep = run.attempts.findLastIndex((attempt) => attempt.verdict === 'keep');
  const stalled = run.attempts.length - 1 - lastKeep;
  const smaller = run.mode === 'smaller';
  const reduction = 1 - best / baseline;
  const goalMet = smaller ? reduction >= run.goal - ROUNDING_ERROR : speedup >= run.goal;
  const audited = run.audit?.commit === run.best.commit ? (run.audit.ok ? 'passed' : 'failed') : 'missing';
  let next = 'continue';
  if (goalMet || stalled >= STALL_LIMIT) next = audited === 'missing' ? 'audit' : 'stop';
  const score = smaller
    ? { reduction: Number(reduction.toFixed(4)), baseline_tokens: baseline, best_tokens: best }
    : { speedup: Number(speedup.toFixed(2)), baseline_ms: baseline, best_ms: best };
  return { id: run.id, mode: run.mode ?? 'faster', target: run.target, goal: run.goal, goal_met: goalMet, ...score, best_commit: run.best.commit, attempts: run.attempts.length, stalled, audit: audited, next };
}

async function init(args) {
  const flags = parseArgs(args, ['mode', 'target', 'goal', 'measure', 'check', 'protect', 'scope', 'exclude', 'runs', 'timeout-ms', 'json']);
  const mode = flags.mode ?? 'faster';
  if (!MEASURED_MODES.includes(mode)) throw new UsageError(`init --mode takes ${MEASURED_MODES.join(' or ')}; the evidence modes start with open`);
  const smaller = mode === 'smaller';
  required(flags, ['target', 'goal', 'check', smaller ? 'scope' : 'measure']);
  if (smaller ? flags.measure || flags.runs : flags.scope.length || flags.exclude.length) throw new UsageError(smaller ? 'smaller counts tokens itself; drop --measure and --runs' : '--scope and --exclude belong to --mode smaller');
  if (!flags.protect.length) throw new UsageError('--protect is required: name the tests and scripts that define a correct result');
  const run = {
    schema_version: 1,
    id: newId(),
    mode,
    target: flags.target,
    goal: smaller ? parseReduction(flags.goal) : parseGoal(flags.goal),
    ...(smaller ? { scope: flags.scope, exclude: flags.exclude } : { measure: flags.measure, runs: positiveInteger(flags.runs, DEFAULT_RUNS, 'runs') }),
    check: flags.check,
    protect: flags.protect,
    timeout_ms: positiveInteger(flags['timeout-ms'], DEFAULT_TIMEOUT_MS, 'timeout-ms'),
  };
  requireIgnoredStore();
  const commit = cleanHead();
  for (const path of run.protect) {
    if (!git(['ls-tree', 'HEAD', '--', path]).trim()) throw new Error(`--protect ${path} matches no committed file`);
  }
  run.protected_sha256 = protectedDigest(run.protect);
  if (smaller && !countTokens(run.scope, run.exclude)) throw new Error(`--scope ${run.scope.join(', ')} holds no counted code`);
  const scored = await scoreRun(run, commit);
  if (!scored.ok) throw new Error(`the baseline is not valid: ${scored.error}`);
  run.baseline = { commit, times: scored.times };
  run.best = run.baseline;
  run.attempts = [];
  save(run);
  return { code: 0, result: summarize(run) };
}

/** For each path to restore: stops when it, or a file in the place of one of its directories, is not tracked. */
const FIND_UNTRACKED = 'for f; do p=$f; while [ "$p" != . ]; do if [ "$p" = "$f" ] || [ ! -d "$p" ]; then if [ -n "$(git --literal-pathspecs ls-files --others -- "$p")" ]; then echo "move this first: $p" >&2; exit 1; fi; fi; p=$(dirname -- "$p"); done; done';

/**
 * Restoring the tree also undoes a merge commit, which `git revert` refuses
 * without a mainline. The command stops when it would overwrite uncommitted
 * work. `git read-tree` protects untracked files but not ignored ones, so the
 * files that the attempt deleted are checked first.
 */
function revertCommand(best) {
  const stop = (text) => `{ echo '${text}' >&2; false; }`;
  return [
    `{ git diff --quiet HEAD || ${stop('uncommitted changes: commit or discard them first')}; }`,
    `{ git diff --name-only --no-renames --diff-filter=D -z ${best} HEAD | (cd "$(git rev-parse --show-toplevel)" && xargs -0 sh -c '${FIND_UNTRACKED}' sh); }`,
    `git read-tree -m -u HEAD ${best}`,
    `git commit --allow-empty -m 'revert: restore ${best.slice(0, 8)}'`,
  ].join(' && ');
}

async function measure(args) {
  const flags = parseArgs(args, ['note', 'id', 'json']);
  required(flags, ['note']);
  const run = load(flags.id, MEASURED_MODES);
  const commit = cleanHead();
  if (commit === run.best.commit) throw new Error('HEAD is the current best commit; commit an attempt first');
  const attempt = { commit, note: flags.note, times: [] };
  if (protectedDigest(run.protect) !== run.protected_sha256) {
    Object.assign(attempt, { verdict: 'revert', reason: `a protected path changed: ${run.protect.join(', ')}` });
  } else {
    const scored = await scoreRun(run, commit);
    const decide = () => (run.mode === 'smaller' ? judgeSize(run.best.times[0], scored.times[0]) : judge(run.best.times, scored.times));
    const verdict = scored.ok ? decide() : { keep: false, reason: scored.error };
    Object.assign(attempt, { times: scored.times, verdict: verdict.keep ? 'keep' : 'revert', reason: verdict.reason });
  }
  const previousBest = run.best.commit;
  if (attempt.verdict === 'keep') run.best = { commit, times: attempt.times };
  run.attempts.push(attempt);
  save(run);
  const revert = attempt.verdict === 'revert' ? { revert_command: revertCommand(previousBest) } : {};
  return { code: attempt.verdict === 'keep' ? 0 : 3, result: { attempt, ...revert, ...summarize(run) } };
}

/** An audit that also passes on a broken version would not have seen that defect in the attempts. */
async function auditSensitivity(run, { cmd, broken }, head) {
  const inClean = await inCheckout(head, (dir) => runShell(cmd, run.timeout_ms, dir));
  if (!inClean.ok) return `the audit fails in a clean checkout, so its failure on a broken version would say nothing; use committed files or absolute paths: ${inClean.error}`;
  for (const patch of broken) {
    const missed = await inCheckout(head, async (dir) => {
      applyBroken(patch, dir, run.protect);
      return (await runShell(cmd, run.timeout_ms, dir)).ok;
    });
    if (missed) return `the audit passes on the broken version ${patch}, so it does not see that defect`;
  }
  return null;
}

async function audit(args) {
  const flags = parseArgs(args, ['cmd', 'broken', 'id', 'json']);
  required(flags, ['cmd']);
  const run = load(flags.id, MEASURED_MODES);
  if ([run.check, run.measure].some((used) => used?.trim() === flags.cmd.trim())) throw new UsageError('the audit needs a check that the attempts were not scored with');
  const head = cleanHead();
  // After a revert HEAD is a new commit with the best commit's tree, so compare trees, not ids.
  if (git(['rev-parse', 'HEAD^{tree}']) !== git(['rev-parse', `${run.best.commit}^{tree}`])) throw new Error(`HEAD does not match the best commit ${run.best.commit}; revert the rejected attempts first`);
  const checked = await runShell(flags.cmd, run.timeout_ms);
  const error = (checked.ok ? changedSince(head) : checked.error) ?? (flags.broken.length ? await auditSensitivity(run, flags, head) : null);
  run.audit = { commit: run.best.commit, cmd: flags.cmd, ...(flags.broken.length ? { broken: flags.broken } : {}), ok: !error, ...(error ? { error } : {}) };
  save(run);
  return { code: error ? 3 : 0, result: { audit_result: run.audit, ...summarize(run) } };
}

function status(args) {
  const run = load(parseArgs(args, ['id', 'json']).id);
  return { code: 0, result: { ...summarize(run), history: run.attempts ?? run.claims } };
}

function print(result) {
  if (EVIDENCE_MODES.includes(result.mode)) return printEvidence(result);
  const unit = result.mode === 'smaller' ? 'tokens' : 'ms';
  const lines = [];
  if (result.attempt) lines.push(`${result.attempt.verdict}: ${result.attempt.reason}`);
  if (result.revert_command) lines.push(`revert with: ${result.revert_command}`);
  if (result.audit_result?.error) lines.push(result.audit_result.error);
  for (const item of result.history ?? []) lines.push(`${item.verdict}  ${item.times.join('/') || '-'} ${unit}  ${item.note}`);
  const score = result.mode === 'smaller'
    ? `${result.baseline_tokens} -> ${result.best_tokens} tokens (${(result.reduction * 100).toFixed(1)}% of ${result.goal * 100}% removed)`
    : `${result.baseline_ms} ms -> ${result.best_ms} ms (${result.speedup}x of ${result.goal}x)`;
  lines.push(`${result.target}: ${score}, audit ${result.audit}, next: ${result.next}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

const COMMANDS = { init, measure, audit, open, try: tryClaim, recheck, status, loop: (args) => loopCommand(args, summarize) };

if (isMainModule(import.meta.url)) {
  const [name, ...args] = process.argv.slice(2);
  if (!name || name === 'help' || name === '--help') {
    process.stdout.write(USAGE);
  } else {
    unwindOnSignals();
    try {
      if (!Object.hasOwn(COMMANDS, name)) throw new UsageError(`unknown command: ${name}`);
      const { code, result } = await COMMANDS[name](args);
      if (args.includes('--json')) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      else if (name === 'loop') printLoop(result);
      else print(result);
      process.exitCode = code;
    } catch (error) {
      process.stderr.write(`xm what-if: ${error.message}\n${error instanceof UsageError ? `\n${USAGE}` : ''}`);
      process.exitCode = error.exitCode ?? (error instanceof UsageError ? 2 : 1);
    }
  }
}
