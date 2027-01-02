/**
 * The evidence modes of `xm what-if`: break, bugs, and prove. Each claim is
 * tested together with a run that must come out the other way, because a
 * broken harness and a real finding both look like a failing command.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { DEFAULT_TIMEOUT_MS, UsageError, changedSince, cleanHead, git, load, newId, parseArgs, positiveInteger, recordClaim, recordRecheck, required, requireIgnoredStore, runShell, save, topLevel } from './core.mjs';

export const EVIDENCE_MODES = ['break', 'bugs', 'prove'];
const DEFAULT_BREAK_RUNS = 10;
/** scripts/sim-extreme-verdict.mjs: with 3 hits, a failure unrelated to the stress passes the rule in under 5% of cases at any run count. */
export const MIN_HITS = 3;
const SETTLED = new Set(['reproduced', 'caught', 'proved', 'counterexample']);

export function judgeBreak({ hits, controlFailures }) {
  if (controlFailures) return { verdict: 'unconfirmed', reason: 'the control run failed, so the failure does not depend on the stress' };
  if (hits < MIN_HITS) return { verdict: 'unconfirmed', reason: `the expected failure appeared ${hits} times; ${MIN_HITS} are needed` };
  return { verdict: 'reproduced', reason: 'the expected failure appears under stress and never in the control run' };
}

/** Runs `use` in a throwaway checkout of `commit`, so the user's working tree never changes. */
export async function inCheckout(commit, use) {
  const top = topLevel();
  const parent = mkdtempSync(join(tmpdir(), 'xm-extreme-'));
  const dir = join(parent, 'checkout');
  try {
    git(['worktree', 'add', '--detach', '--quiet', dir, commit], top);
    const modules = join(top, 'node_modules');
    if (existsSync(modules) && !existsSync(join(dir, 'node_modules'))) symlinkSync(modules, join(dir, 'node_modules'));
    return await use(dir);
  } finally {
    rmSync(parent, { recursive: true, force: true });
    git(['worktree', 'prune'], top);
  }
}

/**
 * Applies a patch that breaks the implementation. A patch that breaks the check
 * itself would prove nothing. The check paths are matched against a patched
 * index from the caller's own directory, so a file that the patch adds counts
 * and each path means what it means to the caller. Needs HEAD at the commit of `dir`.
 */
export function applyBroken(patch, dir, checkPaths) {
  const path = resolve(patch);
  const index = { GIT_INDEX_FILE: join(dir, '..', 'index') };
  git(['read-tree', 'HEAD'], undefined, index);
  git(['apply', '--cached', path], topLevel(), index);
  const [edited] = git(['diff', '--cached', '--name-only', '--no-renames', '--no-relative', '-z', 'HEAD', '--', ...checkPaths], undefined, index).split('\0');
  if (edited) throw new Error(`${patch} edits the checker ${edited}; break the implementation instead`);
  git(['apply', path], dir);
}

const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

/**
 * Whether the command printed `expect`. A runtime that crashes also prints the
 * source line it stopped at, so whole lines of the command, of `files`, and of
 * the files named in the command or the output do not count.
 */
function printed(expect, { output }, command, cwd, files = []) {
  const plain = (line) => line.replace(/^\s*(?:>\s*)?\d+\s*\|/, '').trim();
  const source = new Set(command.split('\n').map(plain));
  const words = (text) => text.match(/[^\s:()'"`=;,]+/g) ?? [];
  const named = [...words(command), ...words(output).filter((word) => /[./]/.test(word))];
  for (const name of new Set([...files, ...named])) {
    const file = statSync(resolve(cwd, name), { throwIfNoEntry: false });
    if (!file?.isFile() || file.size > MAX_SOURCE_BYTES) continue;
    for (const line of readFileSync(resolve(cwd, name), 'utf8').split('\n')) source.add(plain(line));
  }
  return output.split('\n').filter((line) => !source.has(plain(line))).join('\n').includes(expect);
}

async function tryBreak(run, flags, { timeout }) {
  required(flags, ['claim', 'stress', 'control', 'expect']);
  const runs = positiveInteger(flags.runs, DEFAULT_BREAK_RUNS, 'runs');
  if (runs < MIN_HITS) throw new UsageError(`--runs must be at least ${MIN_HITS}`);
  const evidence = await runPairs({ stress: flags.stress, control: flags.control, expect: flags.expect, runs }, timeout);
  return { claim: flags.claim, ...judgeBreak({ hits: evidence.hits, controlFailures: evidence.control_failures }), evidence };
}

async function runPairs({ stress, control: controlCommand, expect, runs }, timeout, { stopAtHit = false } = {}) {
  let completed = 0;
  let hits = 0;
  let otherFailures = 0;
  let controlFailures = 0;
  let sample;
  const top = topLevel();
  for (let i = 0; i < runs && !(stopAtHit && hits); i++) {
    const control = await runShell(controlCommand, timeout, top);
    if (!control.ok) {
      controlFailures++;
      sample = control.error;
      break;
    }
    const stressed = await runShell(stress, timeout, top);
    completed++;
    if (stressed.ok) continue;
    if (!stressed.stopped && printed(expect, stressed, stress, top)) {
      hits++;
      sample ??= stressed.error;
    } else {
      otherFailures++;
    }
  }
  return { stress, control: controlCommand, expect, runs, completed, hits, other_failures: otherFailures, control_failures: controlFailures, timeout_ms: timeout, sample };
}

function judgeRecheck({ hits, runs, other_failures: otherFailures, control_failures: controlFailures }) {
  if (controlFailures) return { verdict: 'inconclusive', reason: 'the control run failed, so the commands no longer test the claim' };
  if (hits) return { verdict: 'still_failing', reason: 'the expected failure appeared again' };
  if (otherFailures) return { verdict: 'inconclusive', reason: `the stress run failed ${otherFailures} times without the expected text` };
  return { verdict: 'fixed', reason: `the expected failure did not appear in ${runs} runs` };
}

/**
 * scripts/sim-extreme-verdict.mjs: with this many runs, an unchanged defect stays
 * hidden in about 5% of cases or fewer. A few hits can overstate the real rate,
 * so a claim with few hits needs more runs than it was recorded with.
 */
export const recheckRuns = ({ runs, hits }) => Math.max(runs, Math.ceil((5.2 * runs) / hits));

/** Runs the recorded commands of each reproduced claim on the current commit. */
export async function recheck(args) {
  const flags = parseArgs(args, ['id', 'claim', 'json']);
  const run = load(flags.id, ['break']);
  const head = cleanHead();
  // The same text can stand for different commands, and each of them showed a defect.
  const latest = new Map();
  for (const [index, claim] of run.claims.entries()) {
    if (claim.verdict !== 'reproduced' || (flags.claim && claim.claim !== flags.claim)) continue;
    const { stress, control, expect } = claim.evidence;
    latest.set(JSON.stringify([claim.claim, stress, control, expect]), { claim, index });
  }
  if (!latest.size) throw new Error(`no reproduced claim ${flags.claim ? `"${flags.claim}" ` : ''}in this run`);
  if ([...latest.values()].some(({ claim }) => claim.commit === head)) throw new Error('HEAD is the commit that the claim was reproduced on; commit the fix first');
  const rechecked = [];
  let stored = run;
  for (const { claim, index } of latest.values()) {
    const { completed: runs, hits, other_failures, control_failures, sample } = await runPairs({ ...claim.evidence, runs: recheckRuns(claim.evidence) }, claim.evidence.timeout_ms ?? DEFAULT_TIMEOUT_MS, { stopAtHit: true });
    const changed = changedSince(head);
    if (changed) throw new Error(`the result is not valid: ${changed}`);
    const result = { commit: head, ...judgeRecheck({ hits, runs, other_failures, control_failures }), runs, hits, other_failures, control_failures, sample };
    stored = recordRecheck(run.id, index, result);
    rechecked.push({ claim: claim.claim, ...result });
  }
  return { code: rechecked.every(({ verdict }) => verdict === 'fixed') ? 0 : 3, result: { rechecked, ...summarizeEvidence(stored) } };
}

async function tryBug(run, flags, { head, timeout }) {
  required(flags, ['case', 'tests', 'cmd', 'expect']);
  if (flags.case.length !== 1) throw new UsageError('try takes one --case');
  const fix = resolveCommit(flags.case[0]);
  if (!run.cases.includes(fix)) throw new UsageError(`${flags.case[0]} is not a case of this run`);
  const testFiles = git(['ls-files', '-z', '--full-name', '--', ...flags.tests]).split('\0').filter(Boolean);
  const at = (commit) => inCheckout(commit, async (dir) => {
    git(['checkout', head, '--', ...testFiles], dir);
    const tested = await runShell(flags.cmd, timeout, dir);
    return { ...tested, symptom: !tested.stopped && printed(flags.expect, tested, flags.cmd, dir, testFiles) };
  });
  const evidence = { cmd: flags.cmd, tests: flags.tests, test_files: testFiles, expect: flags.expect, head };
  const result = (verdict, reason, sample) => ({ claim: git(['log', '-1', '--format=%s', fix]).trim(), case: fix, verdict, reason, evidence: { ...evidence, sample } });
  const before = await at(`${fix}^`);
  if (before.ok) return result('missed', 'the test passes on the code before the fix');
  if (!before.symptom) return result('missed', 'the test fails before the fix without the expected text, so it can fail for another reason', before.error);
  const fixed = await at(fix);
  if (!fixed.ok) return result('missed', 'the test also fails on the fix commit', fixed.error);
  const now = await runShell(flags.cmd, timeout, topLevel());
  if (!now.ok) return result('missed', 'the test fails on the current code', now.error);
  return result('caught', 'the test fails before the fix, and passes on the fix and on the current code', before.error);
}

const sortKeys = (_, value) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value);

/**
 * Reads the checker's JSON lines: {"case": INPUT} for each input it ran, and a
 * last {"counterexample": ...}. The CLI counts the different inputs itself,
 * because a loop that repeats an input also reaches the expected number.
 */
export function parseReport(output) {
  const cases = new Set();
  let counterexample;
  for (const line of output.split('\n')) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch { continue; /* an ordinary log line */ }
    if (entry?.case !== undefined) cases.add(JSON.stringify(entry.case, sortKeys));
    else if (entry?.counterexample !== undefined) counterexample = entry.counterexample;
  }
  return counterexample === undefined ? null : { checked: cases.size, counterexample };
}

async function tryProof(run, flags, { head, timeout }) {
  required(flags, ['claim', 'domain', 'cmd', 'checker', 'broken']);
  const domain = positiveInteger(flags.domain, undefined, 'domain');
  const evidence = { cmd: flags.cmd, checker: flags.checker, domain, broken: flags.broken };
  const result = (verdict, reason, extra) => ({ claim: flags.claim, verdict, reason, evidence: { ...evidence, ...extra } });
  const top = topLevel();
  if (!git(['ls-files', '--', ...flags.checker]).trim()) throw new Error('--checker matches no committed file');

  const first = await runShell(flags.cmd, timeout, top);
  const report = parseReport(first.output);
  if (!report) return result('unproven', 'the checker printed no {"counterexample": ...} line', { sample: first.error });
  if (report.counterexample !== null) {
    const again = parseReport((await runShell(flags.cmd, timeout, top)).output);
    const same = JSON.stringify(again?.counterexample) === JSON.stringify(report.counterexample);
    return same
      ? result('counterexample', 'the checker found the same counterexample twice', { counterexample: report.counterexample })
      : result('unproven', 'the counterexample did not repeat', { counterexample: report.counterexample });
  }
  if (!first.ok) return result('unproven', 'the checker failed without a counterexample', { sample: first.error });
  if (report.checked !== domain) return result('unproven', `the checker covered ${report.checked} different cases, and the domain has ${domain}`);

  for (const patch of flags.broken) {
    const caught = await inCheckout(head, async (dir) => {
      applyBroken(patch, dir, flags.checker);
      const broken = parseReport((await runShell(flags.cmd, timeout, dir)).output);
      return broken !== null && broken.counterexample !== null;
    });
    if (!caught) return result('unproven', `the checker finds no counterexample in the broken version ${patch}, so its pass proves nothing`);
  }
  return result('proved', `all ${domain} cases hold, and every broken version gives a counterexample`);
}

const resolveCommit = (name) => git(['rev-parse', '--verify', '--end-of-options', `${name}^{commit}`]).trim();

export function open(args) {
  const flags = parseArgs(args, ['mode', 'target', 'case', 'json']);
  required(flags, ['mode', 'target']);
  if (!EVIDENCE_MODES.includes(flags.mode)) throw new UsageError(`open --mode takes ${EVIDENCE_MODES.join(', ')}`);
  if ((flags.mode === 'bugs') !== flags.case.length > 0) throw new UsageError('--case names a fix commit; the bugs mode needs at least one, and the other modes take none');
  requireIgnoredStore();
  const run = { schema_version: 1, id: newId(), mode: flags.mode, target: flags.target, claims: [] };
  if (flags.mode === 'bugs') {
    run.cases = [...new Set(flags.case.map(resolveCommit))];
    for (const fix of run.cases) resolveCommit(`${fix}^`);
  }
  save(run);
  return { code: 0, result: summarizeEvidence(run) };
}

export async function tryClaim(args) {
  const flags = parseArgs(args, ['id', 'claim', 'stress', 'control', 'expect', 'runs', 'case', 'tests', 'cmd', 'domain', 'checker', 'broken', 'timeout-ms', 'json']);
  const run = load(flags.id, EVIDENCE_MODES);
  const head = cleanHead();
  const timeout = positiveInteger(flags['timeout-ms'], DEFAULT_TIMEOUT_MS, 'timeout-ms');
  const claim = await { break: tryBreak, bugs: tryBug, prove: tryProof }[run.mode](run, flags, { head, timeout });
  const changed = changedSince(head);
  if (changed) throw new Error(`the result is not valid: ${changed}`);
  claim.commit = head;
  return { code: SETTLED.has(claim.verdict) ? 0 : 3, result: { claim, ...summarizeEvidence(recordClaim(run.id, claim)) } };
}

export function summarizeEvidence(run) {
  const verdicts = {};
  const rechecks = {};
  const head = run.claims.some((claim) => claim.recheck) ? git(['rev-parse', 'HEAD']).trim() : null;
  for (const claim of run.claims) {
    verdicts[claim.verdict] = (verdicts[claim.verdict] ?? 0) + 1;
    if (!claim.recheck) continue;
    const state = claim.recheck.commit === head ? claim.recheck.verdict : 'outdated';
    rechecks[state] = (rechecks[state] ?? 0) + 1;
  }
  const summary = { id: run.id, mode: run.mode, target: run.target, claims: run.claims.length, verdicts, ...(Object.keys(rechecks).length ? { rechecks } : {}) };
  if (run.mode !== 'bugs') return summary;
  const caught = new Set(run.claims.filter((claim) => claim.verdict === 'caught').map((claim) => claim.case));
  return { ...summary, cases: run.cases.length, caught: caught.size, open_cases: run.cases.filter((fix) => !caught.has(fix)) };
}

export function printEvidence(result) {
  const lines = [];
  for (const claim of result.claim ? [result.claim] : result.history ?? []) {
    const rate = claim.evidence.runs ? ` (${claim.evidence.hits}/${claim.evidence.runs} runs)` : '';
    lines.push(`${claim.verdict}${rate}: ${claim.claim}`, `  ${claim.reason}`);
    if (claim.evidence.counterexample !== undefined) lines.push(`  counterexample: ${JSON.stringify(claim.evidence.counterexample)}`);
    if (claim.recheck) lines.push(`  ${claim.recheck.verdict} at ${claim.recheck.commit.slice(0, 8)}: ${claim.recheck.reason}`);
    if (result.claim && claim.evidence.sample) lines.push(claim.evidence.sample);
  }
  for (const item of result.rechecked ?? []) lines.push(`${item.verdict}: ${item.claim}`, `  ${item.reason}`, ...(item.sample ? [item.sample] : []));
  const list = (verdicts = {}) => Object.entries(verdicts).map(([verdict, count]) => `${count} ${verdict}`).join(', ');
  const counts = (list(result.verdicts) || 'no claims yet') + (result.rechecks ? `; rechecked: ${list(result.rechecks)}` : '');
  lines.push(`${result.target} [${result.mode}]: ${result.cases ? `${result.caught} of ${result.cases} bugs caught, ` : ''}${counts}`);
  if (result.open_cases?.length) lines.push(`open cases: ${result.open_cases.map((fix) => fix.slice(0, 8)).join(', ')}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}
