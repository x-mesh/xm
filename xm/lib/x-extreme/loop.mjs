/**
 * `xm what-if loop`: the queue, the round count, and the stop rules behind
 * /xm:what-if-loop. Each round runs in its own worktree, and its outcome is read
 * from the run records there, so a round cannot end on the agent's own claim.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { modifyJSON } from '../x-build/core.mjs';
import { DEFAULT_TIMEOUT_MS, UsageError, git, newId, parseArgs, positiveInteger, required, runShell } from './core.mjs';

const MODES = ['faster', 'smaller', 'break', 'bugs', 'prove'];
const DEFAULT_MINUTES = 240;
const DEFAULT_DRY_LIMIT = 3;
const ERROR_LIMIT = 2;
/** Strongest first: a round with several runs takes the first outcome that one of them reached. */
const OUTCOMES = ['found', 'fixed', 'improved', 'caught', 'proved', 'no_finding', 'no_gain', 'unsettled'];
const PRODUCTIVE = new Set(['found', 'fixed', 'improved', 'caught']);

/** The main checkout, because records in a round's worktree are deleted with it. */
const mainCheckout = () => /^worktree (.+)$/m.exec(git(['worktree', 'list', '--porcelain']))[1];
const loopsDir = (main) => join(main, '.xm', 'what-if-loop');
const loopDir = (loop) => join(loopsDir(loop.main), loop.id);
const loopFile = (loop) => join(loopDir(loop), 'loop.json');
const treeOf = (commit, cwd) => git(['rev-parse', `${commit}^{tree}`], cwd).trim();

function readLoop(main, id) {
  const dir = loopsDir(main);
  const name = id ?? (existsSync(dir) ? readdirSync(dir).filter((entry) => existsSync(join(dir, entry, 'loop.json'))).sort().at(-1) : undefined);
  return name && existsSync(join(dir, name, 'loop.json')) ? JSON.parse(readFileSync(join(dir, name, 'loop.json'), 'utf8')) : null;
}

function loadLoop(id) {
  if (id && !/^[\w-]+$/.test(id)) throw new UsageError('--id has an invalid format');
  const loop = readLoop(mainCheckout(), id);
  if (!loop) throw new Error('no loop found; start one with `xm what-if loop start`');
  return loop;
}

const running = (loop) => loop.rounds.find((round) => !round.finished_at);
const roundMinutes = (round) => ((round.worked_ms ?? 0) + Date.parse(round.finished_at) - Date.parse(round.started_at)) / 60_000;
const queued = (loop) => loop.candidates.filter((candidate) => !loop.rounds.some((round) => round.candidate === candidate.id));

/** Removes a worktree also when an interrupted git command left only a part of it. */
function removeWorktree(main, worktree) {
  rmSync(worktree, { recursive: true, force: true });
  // Twice --force: git locks a worktree while it creates it. A worktree that git does not know fails here, which is fine.
  const removed = spawnSync('git', ['worktree', 'remove', '--force', '--force', worktree], { cwd: main, encoding: 'utf8' });
  git(['worktree', 'prune'], main);
  if (git(['worktree', 'list', '--porcelain'], main).split('\n').includes(`worktree ${worktree}`)) throw new Error(`could not remove the worktree ${worktree}: ${removed.stderr.trim()}`);
}

/**
 * The round is stored before its worktree exists, and closed before its worktree
 * is removed. So after a crash the stored loop is ahead of git, and these two
 * steps repeat what is missing.
 */
function prepareRound(loop) {
  const round = running(loop);
  if (!round || round.ready) return;
  removeWorktree(loop.main, round.worktree);
  git(['worktree', 'add', '--quiet', '-B', round.branch, round.worktree, round.base_commit], loop.main);
  round.ready = true;
}

function cleanUpRounds(loop) {
  for (const round of loop.rounds) {
    if (!round.cleanup) continue;
    removeWorktree(loop.main, round.cleanup.worktree);
    const { drop_branch: branch } = round.cleanup;
    if (branch && git(['branch', '--list', branch], loop.main).trim()) git(['branch', '-D', branch], loop.main);
    delete round.cleanup;
  }
}

/** When the round last left a trace in its worktree, because nothing records when its agent stopped. */
function lastActivity(round) {
  if (!round.ready || !existsSync(round.worktree)) return Date.parse(round.started_at);
  const records = join(round.worktree, '.xm', 'extreme');
  const files = git(['ls-files', '-z', '--modified', '--others', '--exclude-standard'], round.worktree).split('\0').filter(Boolean).map((name) => join(round.worktree, name));
  if (existsSync(records)) files.push(...readdirSync(records).map((name) => join(records, name)));
  const times = files.map((file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  times.push(Number(git(['log', '-1', '--format=%ct'], round.worktree)) * 1000);
  // A time from a clock that runs ahead says nothing about the work here.
  return Math.max(Date.parse(round.started_at), ...times.map(Math.floor).filter((time) => time <= Date.now()));
}

/** How many of the last rounds match. */
function streak(rounds, matches) {
  const last = rounds.findLastIndex((round) => !matches(round));
  return rounds.length - 1 - last;
}

/** Why no further round may start, or null. The queue is not part of it. */
export function limitReached(loop) {
  const minutes = loop.rounds.filter((round) => round.finished_at).reduce((sum, round) => sum + roundMinutes(round), 0);
  if (loop.limit && loop.rounds.length >= loop.limit) return `all ${loop.limit} rounds are done`;
  if (streak(loop.rounds, (round) => round.outcome === 'error') >= ERROR_LIMIT) return `${ERROR_LIMIT} rounds in a row ended with an error`;
  if (streak(loop.rounds, (round) => !PRODUCTIVE.has(round.outcome)) >= loop.dry_limit) return `${loop.dry_limit} rounds in a row found no defect and no improvement`;
  if (minutes >= loop.max_minutes) return `the rounds used the time limit of ${loop.max_minutes} minutes`;
  return null;
}

export function summarizeLoop(loop) {
  const outcomes = {};
  for (const round of loop.rounds) if (round.outcome) outcomes[round.outcome] = (outcomes[round.outcome] ?? 0) + 1;
  const describe = ({ mode, target, goal }) => ({ mode, target, ...(goal ? { goal } : {}) });
  return {
    loop: loop.id,
    topic: loop.topic,
    state: loop.stopped ? 'stopped' : 'active',
    ...(loop.stopped ? { stop_reason: loop.stopped.reason } : {}),
    limit: loop.limit ?? 'all',
    minutes: Math.round(loop.rounds.filter((round) => round.finished_at).reduce((sum, round) => sum + roundMinutes(round), 0)),
    outcomes,
    rounds: loop.rounds.map(({ candidate, ready, cleanup, worked_ms, ...round }) => ({ ...describe(loop.candidates.find(({ id }) => id === candidate)), ...round, ...(round.finished_at ? { minutes: Math.round(roundMinutes(round)) } : {}) })),
    questions: loop.rounds.flatMap((round) => (round.questions ?? []).map((question) => ({ round: round.round, question }))),
    not_run: queued(loop).map(describe),
    records: loopDir(loop),
  };
}

function start(args) {
  const flags = parseArgs(args, ['topic', 'all', 'rounds', 'max-minutes', 'dry-limit', 'base', 'check', 'timeout-ms', 'json']);
  required(flags, ['topic']);
  if (Boolean(flags.all) === (flags.rounds !== undefined)) throw new UsageError('pass either --all or --rounds N');
  const main = mainCheckout();
  const loop = {
    schema_version: 1,
    id: newId(),
    main,
    topic: flags.topic,
    limit: flags.all ? null : positiveInteger(flags.rounds, undefined, 'rounds'),
    max_minutes: positiveInteger(flags['max-minutes'], DEFAULT_MINUTES, 'max-minutes'),
    dry_limit: positiveInteger(flags['dry-limit'], DEFAULT_DRY_LIMIT, 'dry-limit'),
    // Resolved once and in the calling checkout, so that all branches share the base that the user approved.
    base_commit: git(['rev-parse', '--verify', '--end-of-options', `${flags.base ?? 'HEAD'}^{commit}`]).trim(),
    ...(flags.check ? { check: flags.check } : {}),
    timeout_ms: positiveInteger(flags['timeout-ms'], DEFAULT_TIMEOUT_MS, 'timeout-ms'),
    candidates: [],
    rounds: [],
  };
  if (spawnSync('git', ['check-ignore', '-q', loopFile(loop)], { cwd: main }).status !== 0) throw new Error('add .xm/ to .gitignore first; loop records must stay out of the commits');
  const open = readLoop(main);
  if (open && !open.stopped) throw new Error(`loop ${open.id} (${open.topic}) is still active; continue it with \`loop next\` or end it with \`loop stop\``);
  mkdirSync(loopDir(loop), { recursive: true });
  writeFileSync(loopFile(loop), `${JSON.stringify(loop, null, 2)}\n`);
  return { code: 0, result: summarizeLoop(loop) };
}

const requireActive = (loop) => {
  if (loop.stopped) throw new Error(`loop ${loop.id} has stopped: ${loop.stopped.reason}`);
};
const keyOf = ({ mode, target }) => `${mode} ${target.trim().replace(/\s+/g, ' ').toLowerCase()}`;

function add(args) {
  const flags = parseArgs(args, ['id', 'mode', 'target', 'goal', 'why', 'json']);
  required(flags, ['mode', 'target', 'why']);
  if (!MODES.includes(flags.mode)) throw new UsageError(`--mode takes ${MODES.join(', ')}`);
  const candidate = { mode: flags.mode, target: flags.target, ...(flags.goal ? { goal: flags.goal } : {}), why: flags.why };
  let duplicate = false;
  const loop = modifyJSON(loopFile(loadLoop(flags.id)), (stored) => {
    requireActive(stored);
    // Otherwise follow-up candidates could keep an --all loop going without end.
    if (!stored.limit && stored.rounds.length) throw new Error('an --all loop takes no new candidates after its first round');
    duplicate = stored.candidates.some((known) => keyOf(known) === keyOf(candidate));
    if (!duplicate) stored.candidates.push({ id: stored.candidates.length + 1, ...candidate });
    return stored;
  });
  return { code: duplicate ? 3 : 0, result: { added: !duplicate, ...(duplicate ? { reason: 'this mode and target are already in the loop' } : {}), queued: queued(loop).length, loop: loop.id } };
}

function next(args) {
  const flags = parseArgs(args, ['id', 'searched', 'json']);
  const describe = (loop, round) => {
    const { id, ...candidate } = loop.candidates.find((entry) => entry.id === round.candidate);
    return { action: 'run', loop: loop.id, round: round.round, of: loop.limit ?? loop.candidates.length, ...candidate, worktree: round.worktree, branch: round.branch, base_commit: round.base_commit };
  };
  let result;
  const file = loopFile(loadLoop(flags.id));
  modifyJSON(file, (stored) => {
    cleanUpRounds(stored);
    return stored;
  });
  const decided = modifyJSON(file, (stored) => {
    const unfinished = running(stored);
    if (stored.stopped) return stored;
    if (unfinished) {
      result = { ...describe(stored, unfinished), resumed: true };
      // The time limit counts the work before an interruption, and not the pause after it.
      unfinished.worked_ms = (unfinished.worked_ms ?? 0) + lastActivity(unfinished) - Date.parse(unfinished.started_at);
      unfinished.started_at = new Date().toISOString();
      return stored;
    }
    const [candidate] = queued(stored);
    const searchAgain = !candidate && !flags.searched && (stored.limit || !stored.candidates.length);
    const reason = limitReached(stored) ?? (candidate || searchAgain ? null : stored.candidates.length ? 'every candidate is done' : 'the search found no candidate');
    if (reason) {
      stored.stopped = { at: new Date().toISOString(), reason };
    } else if (searchAgain) {
      result = { action: 'search', loop: stored.id, topic: stored.topic, rounds_left: stored.limit ? stored.limit - stored.rounds.length : 'all', known: stored.candidates.map(({ mode, target }) => `${mode} ${target}`) };
    } else {
      const number = stored.rounds.length + 1;
      const parent = join(homedir(), '.xm', 'what-if-loop', stored.id);
      mkdirSync(parent, { recursive: true });
      const round = {
        round: number,
        candidate: candidate.id,
        started_at: new Date().toISOString(),
        base_commit: stored.base_commit,
        branch: `what-if-loop/${stored.id.slice(0, 14)}-${stored.id.slice(-4)}/${number}`,
        worktree: join(realpathSync(parent), String(number)), // the form that `git worktree list` prints
      };
      stored.rounds.push(round);
      result = describe(stored, round);
    }
    return stored;
  });
  if (result?.action !== 'run') return { code: 0, result: result ?? { action: 'stop', ...summarizeLoop(decided) } };
  modifyJSON(file, (stored) => {
    prepareRound(stored);
    return stored;
  });
  return { code: 0, result: { ...result, worktree_exists: existsSync(result.worktree) } };
}

/** `isCurrent` tells whether a commit holds the final content of the branch, and `isAdded` whether the branch added or changed one of the files. */
export function judgeEvidence(run, { isCurrent, isAdded }) {
  const verdicts = (verdict) => run.claims.filter((claim) => claim.verdict === verdict);
  if (!run.claims.length) return { outcome: 'unsettled', detail: 'no claim was tested' };
  if (run.mode === 'bugs') {
    const current = verdicts('caught').filter((claim) => isCurrent(claim.commit));
    const added = new Set(current.filter((claim) => isAdded(claim.evidence?.test_files)).map((claim) => claim.case)).size;
    if (current.length && !added) return { outcome: 'no_finding', detail: 'the existing tests already catch the past bugs' };
    return { outcome: added ? 'caught' : 'unsettled', detail: `new tests catch ${added} of ${run.cases.length} past bugs on the final commit` };
  }
  if (run.mode === 'break') {
    const reproduced = verdicts('reproduced');
    if (!reproduced.length) return { outcome: 'no_finding', detail: `${run.claims.length} claims tested, none reproduced` };
    const open = reproduced.filter(({ recheck }) => recheck?.verdict !== 'fixed' || !isCurrent(recheck.commit));
    return { outcome: open.length ? 'found' : 'fixed', detail: `${reproduced.length} of ${run.claims.length} claims reproduced, ${reproduced.length - open.length} fixed on the final commit` };
  }
  const latest = [...new Map(run.claims.map((claim) => [claim.claim, claim])).values()];
  const broken = new Set(verdicts('counterexample').map(({ claim }) => claim));
  const proved = latest.filter((claim) => claim.verdict === 'proved' && isCurrent(claim.commit));
  const open = latest.filter((claim) => broken.has(claim.claim) && !proved.includes(claim));
  const detail = `${proved.length} of ${latest.length} invariants proved on the final commit, ${broken.size} had a counterexample`;
  if (open.length) return { outcome: 'found', detail };
  if (broken.size) return { outcome: 'fixed', detail };
  return { outcome: proved.length === latest.length ? 'proved' : 'unsettled', detail };
}

function judgeMeasured(run, head, cwd, summarize) {
  const score = summarize(run);
  const detail = run.mode === 'smaller' ? `${score.baseline_tokens} -> ${score.best_tokens} tokens` : `${score.baseline_ms} ms -> ${score.best_ms} ms (${score.speedup}x)`;
  if (!run.attempts.length) return { outcome: 'unsettled', detail: 'no attempt was measured' };
  if (treeOf(head, cwd) !== treeOf(run.best.commit, cwd)) return { outcome: 'unsettled', detail: 'the branch does not hold the best measured commit' };
  if (run.best.commit === run.baseline.commit) return { outcome: 'no_gain', detail: `${run.attempts.length} attempts, none kept` };
  return score.audit === 'passed' ? { outcome: 'improved', detail } : { outcome: 'unsettled', detail: `${detail}, audit ${score.audit}` };
}

/** Reads the verdicts that `xm what-if` recorded in the round's worktree. */
function judgeRound(worktree, head, base, summarize) {
  const changedFiles = git(['diff', '--name-only', '-z', '-M100%', '--diff-filter=AM', base, head], worktree).split('\0');
  const branch = {
    isCurrent: (commit) => treeOf(commit, worktree) === treeOf(head, worktree),
    isAdded: (files) => files.some((file) => changedFiles.includes(file)),
  };
  const dir = join(worktree, '.xm', 'extreme');
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => /^\d{17}-[\w-]+\.json$/.test(name)).sort() : [];
  const runs = files.map((name) => {
    const run = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    return { id: run.id, mode: run.mode, ...(run.claims ? judgeEvidence(run, branch) : judgeMeasured(run, head, worktree, summarize)) };
  });
  const outcome = OUTCOMES.find((name) => runs.some((run) => run.outcome === name)) ?? 'unsettled';
  return { outcome, runs };
}

async function finish(args, summarize) {
  const flags = parseArgs(args, ['id', 'round', 'summary', 'question', 'error', 'json']);
  required(flags, ['round', 'summary']);
  const loop = loadLoop(flags.id);
  const number = positiveInteger(flags.round, undefined, 'round');
  const round = running(loop);
  if (round?.round !== number) throw new Error(round ? `round ${round.round} is the open one` : 'no round is open');
  const { worktree, branch, base_commit: base } = round;
  const result = { finished_at: new Date().toISOString(), summary: flags.summary, ...(flags.question.length ? { questions: flags.question } : {}), ...(flags.error ? { error: flags.error } : {}) };
  const exists = Boolean(round.ready) && existsSync(worktree);
  if (!exists && !flags.error) throw new Error(`the worktree ${worktree} is gone or was never ready, so its records cannot be read; finish with --error`);

  if (exists) {
    const dirty = git(['status', '--porcelain'], worktree).trim();
    const current = git(['branch', '--show-current'], worktree).trim();
    if (!flags.error && dirty) throw new Error(`commit or discard the changes in ${worktree} first:\n${dirty}`);
    if (!flags.error && current !== branch) throw new Error(`${worktree} is on ${current || 'a detached HEAD'}, not on ${branch}`);
    const head = git(['rev-parse', 'HEAD'], worktree).trim();
    const changed = treeOf(head, worktree) !== treeOf(base, worktree);
    Object.assign(result, judgeRound(worktree, head, base, summarize));
    if (flags.error) result.outcome = 'error';
    else if (changed && loop.check) {
      const checked = await runShell(loop.check, loop.timeout_ms, worktree);
      if (!checked.ok) return { code: 3, result: { finished: false, round: number, worktree, reason: `the loop check failed, so the round stays open: ${checked.error}` } };
      const edited = git(['status', '--porcelain', '--untracked-files=no'], worktree).trim();
      if (edited || git(['rev-parse', 'HEAD'], worktree).trim() !== head) return { code: 3, result: { finished: false, round: number, worktree, reason: `the loop check changed ${edited ? 'tracked files' : 'HEAD'}, so its pass does not describe the commit and the round stays open${edited ? `:\n${edited}` : ''}` } };
      result.check = 'passed';
    }
    result.finished_at = new Date().toISOString();
    result.commits = git(['log', '--format=%h %s', `${base}..${head}`], worktree).trim().split('\n').filter(Boolean);
    const records = join(worktree, '.xm', 'extreme');
    if (existsSync(records)) cpSync(records, join(loopDir(loop), 'rounds', String(number)), { recursive: true });
    const keepWorktree = Boolean(flags.error && (dirty || current !== branch));
    // The check may have left files in the worktree; the work itself was clean above.
    if (!keepWorktree) result.cleanup = { worktree, ...(changed ? {} : { drop_branch: branch }) };
    Object.assign(result, { branch: changed || keepWorktree ? branch : null, worktree: keepWorktree ? worktree : null });
  } else {
    result.cleanup = { worktree, ...(round.ready ? {} : { drop_branch: branch }) };
    Object.assign(result, { outcome: 'error', branch: round.ready ? branch : null, worktree: null });
  }

  const stored = modifyJSON(loopFile(loop), (latest) => {
    const open = running(latest);
    if (open?.round !== number) throw new Error(`round ${number} was finished by another process`);
    Object.assign(open, result);
    return latest;
  });
  modifyJSON(loopFile(loop), (latest) => {
    cleanUpRounds(latest);
    return latest;
  });
  const { ready, cleanup, worked_ms, ...closed } = stored.rounds.at(-1);
  return { code: 0, result: { finished: true, loop: loop.id, ...closed, stops_next: limitReached(stored) } };
}

function stop(args) {
  const flags = parseArgs(args, ['id', 'reason', 'json']);
  required(flags, ['reason']);
  const file = loopFile(loadLoop(flags.id));
  modifyJSON(file, (stored) => {
    requireActive(stored);
    const open = running(stored);
    if (open) throw new Error(`round ${open.round} is open; finish it first, with --error if its agent did not complete`);
    stored.stopped = { at: new Date().toISOString(), reason: flags.reason };
    return stored;
  });
  // Stored first, so a worktree that git refuses to remove cannot keep the loop active.
  const loop = modifyJSON(file, (stored) => {
    cleanUpRounds(stored);
    return stored;
  });
  return { code: 0, result: { action: 'stop', ...summarizeLoop(loop) } };
}

const status = (args) => ({ code: 0, result: summarizeLoop(loadLoop(parseArgs(args, ['id', 'json']).id)) });

const COMMANDS = { start, add, next, finish, stop, status };

export async function loopCommand([name, ...args], summarize) {
  if (!Object.hasOwn(COMMANDS, name ?? '')) throw new UsageError(`loop takes ${Object.keys(COMMANDS).join(', ')}`);
  return COMMANDS[name](args, summarize);
}

export function printLoop(result) {
  const lines = [];
  if (result.action === 'run') lines.push(`round ${result.round} of ${result.of}${result.resumed ? ' (resumed)' : ''}: ${result.mode} ${result.target}`, `  why: ${result.why}`, `  worktree: ${result.worktree}`, `  branch: ${result.branch}`);
  else if (result.action === 'search') lines.push(`search for candidates: ${result.topic}`, ...result.known.map((known) => `  known: ${known}`));
  else if (result.added !== undefined) lines.push(result.added ? `added, ${result.queued} queued` : `not added: ${result.reason}`);
  else if (result.finished !== undefined) lines.push(result.finished ? `round ${result.round}: ${result.outcome}` : result.reason, ...(result.stops_next ? [`the loop stops next: ${result.stops_next}`] : []));
  else {
    lines.push(`${result.topic}: ${result.state}${result.stop_reason ? `, ${result.stop_reason}` : ''}`);
    for (const round of result.rounds) {
      lines.push(`${round.round}. ${round.outcome ?? 'running'}  ${round.mode} ${round.target}`);
      if (round.summary) lines.push(`   ${round.summary}`);
      for (const run of round.runs ?? []) lines.push(`   ${run.mode}: ${run.detail}`);
      if (round.error) lines.push(`   error: ${round.error}`);
      if (round.branch) lines.push(`   branch: ${round.branch}`);
    }
    for (const { round, question } of result.questions) lines.push(`question (round ${round}): ${question}`);
    for (const { mode, target } of result.not_run) lines.push(`not run: ${mode} ${target}`);
    lines.push(`records: ${result.records}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}
