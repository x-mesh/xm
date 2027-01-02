/** Per-plan progress state and a generated tasks.md checklist for an x-plan PlanEnvelope. */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modifyJSON, readJSON, writeMD, exitFail } from './cli-io.mjs';
import { cmdMerge, describeMissing, isLaneTask, missingWork, requireEarlierWork, startLane, verifyLane, waitForMerge } from './plan-lanes.mjs';
import { schedule, unmet } from './plan-schedule.mjs';
import { killProcessGroup, processGroupRuns } from './process-group.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_COMMAND_TIMEOUT_MS = 120000;
// After the time limit a command gets SIGTERM and this long to clean up before SIGKILL.
const COMMAND_STOP_GRACE_MS = 1000;
const GROUP_POLL_MS = 20;
const INTERRUPT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
export const VERIFY_FAILED = 2;

async function loadPlanNormalizer() {
  const candidates = [join(HERE, '..', 'x-plan', 'normalize.mjs'), join(HERE, '..', '..', '..', 'x-plan', 'lib', 'x-plan', 'normalize.mjs')];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try { return await import(path); } catch {}
  }
  return null;
}

export function fail(message, code = 1) {
  console.error(message);
  exitFail(code, message);
}

function flag(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

// Mirrors x-plan artifact.mjs repositoryRoot so both resolve the same .xm/plan.
function planRepoRoot(cwd) {
  if (existsSync(join(cwd, '.xm'))) return cwd;
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
    if (top) return top;
  } catch {}
  return cwd;
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function fileHash(root, file) {
  const abs = resolve(root, file);
  const rel = relative(root, abs);
  if (isAbsolute(file) || rel.startsWith('..') || isAbsolute(rel)) fail('expected file escapes the repository: ' + file);
  return existsSync(abs) ? sha256(readFileSync(abs)) : null;
}

export function hashFiles(root, files) {
  return Object.fromEntries(files.map((file) => [file, fileHash(root, file)]));
}

export function gitHead(root) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  } catch {
    const problem = missingBaselineCommit(root);
    return fail(problem
      ? 'progress records HEAD as the baseline, and ' + problem + '. Create the first commit, then run this command again. An agent asks the user before it creates a repository or a commit.'
      : 'progress requires a git repository with at least one commit');
  }
}

// Why root has no commit to record as a baseline, or null when git gives another failure.
// Each call has the limit of the rev-parse in gitHead: this runs after that call failed, and
// a git that hangs must still end in an error instead of a command that never returns.
function missingBaselineCommit(root) {
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000 });
  const head = git('rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  if (head.error || head.status === 0) return null;
  const inside = git('rev-parse', '--is-inside-work-tree');
  if (inside.error) return null;
  return inside.status === 0 ? 'this repository has no commit yet' : root + ' is not in a git repository';
}

export function taskHash(task) {
  return sha256(JSON.stringify(task));
}

export async function loadSession(args) {
  const runId = flag(args, '--plan');
  if (!runId || !RUN_ID.test(runId) || runId.includes('..')) fail('invalid or missing --plan run id');
  const root = planRepoRoot(process.cwd());
  const dir = join(root, '.xm', 'plan', runId);
  const envelopePath = join(dir, 'envelope.json');
  if (!existsSync(envelopePath)) fail('plan session or envelope.json not found: ' + runId);
  const core = await loadPlanNormalizer();
  if (!core) fail('x-plan normalizer not found');
  let raw;
  try { raw = JSON.parse(readFileSync(envelopePath, 'utf8')); } catch (error) { return fail('envelope.json is not valid JSON: ' + error.message); }
  return { runId, root, dir, plan: core.normalizePlanEnvelope(raw), progressPath: join(dir, 'progress.json') };
}

export function readProgress(session) {
  const data = readJSON(session.progressPath);
  return data && typeof data === 'object' && data.tasks ? data : { schema_version: 1, plan_id: session.runId, tasks: {} };
}

function deriveStatus(session, task, record) {
  if (!record) return 'pending';
  if (record.task_hash !== taskHash(task)) return 'reset';
  if (record.state === 'deferred') return 'deferred';
  if (record.state === 'lane_verified' || record.state === 'merge_conflict') return record.state;
  if (record.state !== 'verified') return 'in_progress';
  const current = hashFiles(session.root, Object.keys(record.verified_files || {}));
  return Object.entries(record.verified_files || {}).some(([file, hash]) => current[file] !== hash) ? 'changed_after_verification' : 'verified';
}

function summarize(session) {
  const progress = readProgress(session);
  const tasks = session.plan.tasks.map((task) => ({ task, status: deriveStatus(session, task, progress.tasks[task.id]) }));
  return { progress, tasks, verified: tasks.filter((item) => item.status === 'verified').length };
}

function renderTasks(session, summary) {
  const byId = new Map(summary.tasks.map((item) => [item.task.id, item]));
  const ordered = [];
  for (const step of session.plan.steps) for (const id of step) if (byId.has(id) && !ordered.includes(byId.get(id))) ordered.push(byId.get(id));
  for (const item of summary.tasks) if (!ordered.includes(item)) ordered.push(item);
  const lines = [
    '<!-- Generated by `xm build progress`. Do not edit; changes are overwritten. -->',
    '',
    '# Tasks: ' + session.plan.goal,
    '',
    summary.verified + '/' + summary.tasks.length + ' verified',
    '',
  ];
  if (session.plan.execution?.notes) lines.push('Execution: ' + session.plan.execution.notes, '');
  for (const { task, status } of ordered) {
    const suffix = status === 'pending' || status === 'verified' ? '' : '  (' + status + ')';
    lines.push('- [' + (status === 'verified' ? 'x' : ' ') + '] ' + task.id + ' ' + task.title + '  [' + task.requirement_refs.join(', ') + ']' + suffix);
    if (task.depends_on.length) lines.push('  - Depends on: ' + task.depends_on.join(', '));
    if (task.contract_deps?.length) lines.push('  - Contract only: ' + task.contract_deps.join(', '));
    if (task.expected_files.length) lines.push('  - Files: ' + task.expected_files.join(', '));
    lines.push('  - Done when: ' + task.done_criteria.join('; '));
    if (task.verify_commands?.length) lines.push('  - Verify: ' + task.verify_commands.join('; '));
  }
  return lines.join('\n') + '\n';
}

export function writeTasks(session) {
  const summary = summarize(session);
  const text = renderTasks(session, summary);
  writeMD(join(session.dir, 'tasks.md'), text);
  return { summary, text };
}

export function requireTask(session, args) {
  const id = flag(args, '--task');
  if (!id) fail('missing --task');
  const task = session.plan.tasks.find((item) => item.id === id);
  if (!task) fail('unknown task id: ' + id);
  return task;
}

export function requireExecutable(session) {
  if (session.plan.executable !== true) fail('plan is not executable: ' + session.runId);
  if (!session.plan.validation.commands.length) fail('plan has no validation.commands to verify against');
}

// A task with verify_commands is decided by them. The plan-wide commands then run only when
// no other task is open: they can need a later task's output, and running them for every
// task made the first task of such a plan impossible to verify. A task with no command of
// its own is decided by the plan-wide commands at its own position. When they fail there
// and another task is still open, it is recorded as deferred instead of failed.
export function ownCommands(task) {
  return task.verify_commands || [];
}

// The state of the record for the task as the plan defines it now, or null.
export function stateForPlan(records, task) {
  const record = records[task.id];
  return record && record.task_hash === taskHash(task) ? record.state : null;
}

// A deferred task is not checked off, but its work is recorded: it waits for the plan-wide
// commands, so it no longer counts as open and a consumer can go on.
export function settledForPlan(records, task) {
  return ['verified', 'deferred'].includes(stateForPlan(records, task));
}

function cmdStart(args, json) {
  return loadSession(args).then((session) => {
    requireExecutable(session);
    const task = requireTask(session, args);
    const lanes = session.plan.execution?.lanes === true;
    if (lanes) waitForMerge(session, task);
    // Read after the wait: the merge can have finished a task that this one needs.
    const records = readProgress(session).tasks;
    const open = lanes ? unmet(session.plan, records, task.id, stateForPlan) : [];
    if (open.length) fail('task ' + task.id + ' cannot start: ' + open.join(', ') + ' of an earlier step ' + (open.length > 1 ? 'are' : 'is') + ' not verified; it needs their work or edits the same files, so verify them first');
    if (lanes) requireEarlierWork(session, task, records);
    if (isLaneTask(session.plan, task, records[task.id])) return startLane(session, task, json);
    const baselineHead = gitHead(session.root);
    const hashedNow = hashFiles(session.root, task.expected_files);
    modifyJSON(session.progressPath, (data) => {
      const next = data && data.tasks ? data : { schema_version: 1, plan_id: session.runId, tasks: {} };
      // A file the task already tracked keeps its first baseline. Without this, a task that
      // was revised after its work is done could never be verified again: start would take
      // the finished file as the baseline, and verify would find no change. A file that is
      // new to the task is hashed now, so a revision that names other files still needs work.
      const tracked = next.tasks[task.id]?.baseline_files || {};
      const baselineFiles = Object.fromEntries(task.expected_files.map((file) => [file, file in tracked ? tracked[file] : hashedNow[file]]));
      // A merged lane keeps its lane record, so the task stays a root task when it starts again.
      const lane = next.tasks[task.id]?.lane;
      next.tasks[task.id] = {
        task_hash: taskHash(task), state: 'in_progress', started_at: new Date().toISOString(),
        baseline_head: baselineHead, baseline_files: baselineFiles, ...(lane ? { lane } : {}),
      };
      return next;
    });
    writeTasks(session);
    // Start names only what verify is certain to run. Whether the plan-wide commands follow
    // the task's own depends on which tasks are verified by then.
    const own = ownCommands(task);
    const planCommands = session.plan.validation.commands;
    if (json) {
      console.log(JSON.stringify({
        status: 'started', plan_id: session.runId, task: task.id, verify_commands: own.length ? own : planCommands,
        ...(own.length ? { plan_commands_when_last: planCommands } : {}),
      }, null, 2));
    } else {
      console.log('Started ' + task.id + ' ' + task.title);
      console.log('verify will run:');
      for (const command of (own.length ? own : planCommands)) console.log('  ' + command);
      if (own.length) {
        console.log('and, when ' + task.id + ' is the last task left to verify, the plan-wide commands:');
        for (const command of planCommands) console.log('  ' + command);
      }
    }
  });
}

function commandTimeoutMs(plan) {
  const seconds = plan.execution?.command_timeout_seconds;
  return seconds ? seconds * 1000 : DEFAULT_COMMAND_TIMEOUT_MS;
}

// The command gets its own process group, so the time limit also stops the processes it started.
// That group is not the terminal's foreground group: Ctrl-C reaches only this process, which
// passes the signal on and then ends by it.
export function runCommand(session, command, cwd = session.root) {
  return new Promise((done) => {
    let child = null, error = null, timer = null, graceEnds = 0;
    const release = () => {
      clearTimeout(timer);
      for (const signal of INTERRUPT_SIGNALS) process.removeListener(signal, interrupt);
    };
    const interrupt = (signal) => {
      release();
      killProcessGroup(child, error ? 'SIGKILL' : signal);
      process.kill(process.pid, signal);
    };
    const expire = () => {
      error = Object.assign(new Error('the command reached its time limit'), { code: 'ETIMEDOUT' });
      graceEnds = Date.now() + COMMAND_STOP_GRACE_MS;
      killProcessGroup(child, 'SIGTERM');
      timer = setTimeout(() => killProcessGroup(child), COMMAND_STOP_GRACE_MS);
    };
    for (const signal of INTERRUPT_SIGNALS) process.on(signal, interrupt);
    child = spawn(process.env.SHELL || '/bin/sh', ['-lc', command], { cwd, stdio: 'ignore', detached: true });
    timer = setTimeout(expire, commandTimeoutMs(session.plan));
    child.once('error', (spawnError) => { release(); done({ status: null, signal: null, error: spawnError }); });
    child.once('exit', (status, signal) => {
      clearTimeout(timer);
      // The shell can end before the processes it started, which still have the rest of the grace period.
      const settle = () => {
        if (error && Date.now() < graceEnds && processGroupRuns(child)) { timer = setTimeout(settle, GROUP_POLL_MS); return; }
        release();
        if (error) killProcessGroup(child);
        done({ status, signal, error });
      };
      settle();
    });
  });
}

async function cmdVerify(args, json) {
  const session = await loadSession(args);
  requireExecutable(session);
  const task = requireTask(session, args);
  const records = readProgress(session).tasks;
  const record = records[task.id];
  if (isLaneTask(session.plan, task, record)) return verifyLane(session, task, record, json);
  if (!record || !['in_progress', 'deferred'].includes(record.state)) fail('task ' + task.id + ' has no in_progress record; run `xm build progress start` first');
  if (record.task_hash !== taskHash(task)) fail('plan task ' + task.id + ' changed since start; run `xm build progress start` again');
  // A task can start beside a dependency (contract_deps), so the order is enforced here. The
  // record must be for the producer as the plan defines it now: for a contract pair the
  // producer's done criteria are the interface, so a producer revised after its verification
  // has to be started and verified again first; cmdStart keeps that possible. A deferred
  // producer lets the consumer go on, but the consumer is then deferred too (see `decide`).
  const dependencies = session.plan.tasks.filter((dep) => task.depends_on.includes(dep.id));
  const open = dependencies.filter((dep) => !settledForPlan(records, dep)).map((dep) => dep.id);
  if (open.length) fail('task ' + task.id + ' depends on ' + open.join(', ') + ', not verified yet; verify ' + open.join(', ') + ' first');
  const current = hashFiles(session.root, task.expected_files);
  if (!task.expected_files.some((file) => current[file] !== record.baseline_files[file])) fail('no expected file changed since start of ' + task.id);
  return recordVerification(session, task, current, json);
}

// Runs the task's own commands unless `ownPassed`, then records the outcome by the rules
// below and prints it. A lane merge calls this after the task's commands passed in the root;
// `extra` adds its fields to the JSON output.
export async function recordVerification(session, task, current, json, { ownPassed = false, extra = {} } = {}) {
  const own = ownCommands(task);
  const planCommands = session.plan.validation.commands;
  const firstFailure = async (commands) => {
    for (const command of commands) {
      const result = await runCommand(session, command);
      if (result.status === 0 && !result.error) continue;
      return { command, exit: result.status ?? (result.error?.code || result.signal || 'unknown') };
    }
    return null;
  };
  // `scope` tells a command of this task from a plan-wide one, because the fix differs: the
  // task's own work, or another task or the plan.
  const failed = (failure, scope, detail = '') => {
    if (json) console.log(JSON.stringify({ status: 'failed', plan_id: session.runId, task: task.id, failed_command: failure.command, exit_code: failure.exit, scope, ...extra }, null, 2));
    else console.error('verification failed for ' + task.id + ': ' + (scope === 'plan' ? 'plan-wide command ' : '') + '`' + failure.command + '` exited with ' + failure.exit + (detail ? '. ' + detail : ''));
    writeTasks(session);
    exitFail(VERIFY_FAILED, 'verification failed');
  };

  // A deferred task passed its own commands some time ago. Before it is checked off with this
  // task, they run again: its files can have changed since. Commands cannot run under the
  // lock, so the results are collected here and `decide` checks off only a task that has one.
  const recheck = new Map();
  const recheckDeferred = async () => {
    const snapshot = readProgress(session).tasks;
    for (const other of session.plan.tasks) {
      if (other.id !== task.id && stateForPlan(snapshot, other) === 'deferred') recheck.set(other.id, await firstFailure(ownCommands(other)));
    }
  };
  let planFailure = null;
  let planRan = false;
  const runPlanCommands = async () => {
    planFailure = await firstFailure(planCommands);
    planRan = true;
    if (!planFailure) await recheckDeferred();
  };
  if (own.length) {
    const failure = ownPassed ? null : await firstFailure(own);
    if (failure) return failed(failure, 'task');
  } else await runPlanCommands();
  const verifiedHead = gitHead(session.root);
  const now = () => new Date().toISOString();
  const verifiedRecord = (previous, files, commands, extra = {}) => ({
    ...previous, state: 'verified', verified_at: now(), verified_head: verifiedHead, verified_files: files,
    commands, commands_hash: sha256(JSON.stringify(commands)), deferred_at: undefined, deferred_reason: undefined, ...extra,
  });
  // Decided under the lock of progress.json, on the records as they are then. Two verifications
  // that run at the same time each see the other task as open; deciding before the lock would
  // let both skip the plan-wide commands and complete the plan with those commands never run.
  const decide = () => {
    let outcome = null;
    modifyJSON(session.progressPath, (data) => {
      const others = session.plan.tasks.filter((other) => other.id !== task.id);
      const workRemains = others.some((other) => !settledForPlan(data.tasks, other));
      const notVerified = (candidate) => session.plan.tasks
        .filter((dep) => candidate.depends_on.includes(dep.id) && stateForPlan(data.tasks, dep) !== 'verified').map((dep) => dep.id);
      if (planRan && !planFailure) {
        // The plan-wide commands passed with every recorded task in the tree, so this task
        // and the tasks that waited for them can be checked off. Each one still needs its own
        // dependencies checked off first: a dependency can have been started again or revised
        // since, and a consumer is not checked off before its producer. Repeated until nothing
        // changes, because checking off one task can free the tasks that depend on it.
        const waiting = new Set([task, ...others.filter((other) => stateForPlan(data.tasks, other) === 'deferred')]);
        const promoted = [];
        const files = new Map();
        // Why a deferred task cannot be checked off now, or null. Its own conditions are
        // checked again: an expected file still differs from the baseline, and its own
        // commands passed in this run.
        const blocked = (candidate) => {
          if (!recheck.has(candidate.id)) return { reason: 'not_rechecked' };
          const failure = recheck.get(candidate.id);
          if (failure) return { reason: 'own_command_failed', failed_command: failure.command, exit_code: failure.exit };
          if (!files.has(candidate.id)) files.set(candidate.id, hashFiles(session.root, candidate.expected_files));
          const baseline = data.tasks[candidate.id].baseline_files || {};
          if (!candidate.expected_files.some((file) => files.get(candidate.id)[file] !== baseline[file])) return { reason: 'no_file_change' };
          return null;
        };
        for (let progressed = true; progressed;) {
          progressed = false;
          for (const candidate of [...waiting]) {
            if (notVerified(candidate).length || (candidate !== task && blocked(candidate))) continue;
            data.tasks[candidate.id] = candidate === task
              ? verifiedRecord(data.tasks[task.id], current, [...own, ...planCommands])
              : verifiedRecord(data.tasks[candidate.id], files.get(candidate.id), [...ownCommands(candidate), ...planCommands], { verified_with: task.id });
            if (candidate !== task) promoted.push(candidate.id);
            waiting.delete(candidate);
            progressed = true;
          }
        }
        const stillDeferred = [...waiting].filter((candidate) => candidate !== task).map((candidate) => {
          const open = notVerified(candidate);
          return { task: candidate.id, ...(blocked(candidate) || { reason: 'dependency_not_verified', waiting_for: open }) };
        });
        if (waiting.has(task)) {
          data.tasks[task.id] = { ...data.tasks[task.id], state: 'deferred', deferred_at: now(), deferred_reason: 'dependency_not_verified' };
          outcome = { state: 'deferred', reason: 'dependency_not_verified', waiting_for: notVerified(task), promoted, stillDeferred };
        } else outcome = { state: 'verified', promoted, stillDeferred };
      } else if (planRan) {
        // No task is left that could make the plan-wide commands pass, so this is a failure.
        if (!workRemains) outcome = { state: 'failed' };
        else {
          data.tasks[task.id] = { ...data.tasks[task.id], state: 'deferred', deferred_at: now(), deferred_reason: 'plan_command_failed' };
          outcome = { state: 'deferred', reason: 'plan_command_failed', promoted: [] };
        }
      } else if (!workRemains) {
        outcome = { state: 'needs_plan_commands' };
      } else {
        // The task's own commands passed. It is checked off unless a task it depends on is
        // not checked off: a consumer is not checked off before its producer.
        const waiting = notVerified(task);
        if (waiting.length) {
          data.tasks[task.id] = { ...data.tasks[task.id], state: 'deferred', deferred_at: now(), deferred_reason: 'dependency_not_verified' };
          outcome = { state: 'deferred', reason: 'dependency_not_verified', waiting_for: waiting, promoted: [] };
        } else {
          data.tasks[task.id] = verifiedRecord(data.tasks[task.id], current, [...own]);
          outcome = { state: 'verified', promoted: [] };
        }
      }
      return data;
    });
    return outcome;
  };
  let outcome = decide();
  if (outcome.state === 'needs_plan_commands') {
    await runPlanCommands();
    outcome = decide();
  }
  if (outcome.state === 'failed') {
    return failed(planFailure, 'plan', 'No other task is open, so nothing later can make it pass.');
  }
  writeTasks(session);
  if (outcome.state === 'deferred') {
    const byPlan = outcome.reason === 'plan_command_failed';
    if (json) {
      console.log(JSON.stringify({
        status: 'deferred', plan_id: session.runId, task: task.id, reason: outcome.reason,
        ...(byPlan ? { failed_command: planFailure.command, exit_code: planFailure.exit } : { waiting_for: outcome.waiting_for }),
        ...(outcome.promoted.length ? { promoted: outcome.promoted } : {}),
        ...(outcome.stillDeferred?.length ? { still_deferred: outcome.stillDeferred } : {}), ...extra,
      }, null, 2));
    } else if (byPlan) {
      console.log('Deferred ' + task.id + ' ' + task.title);
      console.log('  plan-wide command `' + planFailure.command + '` exited with ' + planFailure.exit + ', and other tasks are still open.');
      console.log('  ' + task.id + (own.length ? '' : ' has no verify_commands of its own, so it') + ' is checked off when the plan-wide commands pass.');
      console.log('  If the work of ' + task.id + ' causes this failure, fix it before the next task.');
    } else {
      console.log('Deferred ' + task.id + ' ' + task.title);
      console.log('  its commands pass, but it depends on ' + outcome.waiting_for.join(', ') + ', not checked off yet. It is checked off after that, when the plan-wide commands pass.');
      if (outcome.promoted.length) console.log('Checked off, deferred until the plan-wide commands passed: ' + outcome.promoted.join(', '));
      printStillDeferred(outcome.stillDeferred);
    }
    return;
  }
  if (json) {
    console.log(JSON.stringify({
      status: 'verified', plan_id: session.runId, task: task.id,
      ...(outcome.promoted.length ? { promoted: outcome.promoted } : {}),
      ...(outcome.stillDeferred?.length ? { still_deferred: outcome.stillDeferred } : {}), ...extra,
    }, null, 2));
  } else {
    console.log('Verified ' + task.id + ' ' + task.title);
    if (outcome.promoted.length) console.log('Also checked off, deferred until the plan-wide commands passed: ' + outcome.promoted.join(', '));
    printStillDeferred(outcome.stillDeferred);
  }
}

// A deferred task that the plan-wide commands could not release, with the reason, so the
// caller knows which task to fix and verify again.
function printStillDeferred(entries = []) {
  const why = {
    own_command_failed: (entry) => 'its command `' + entry.failed_command + '` exited with ' + entry.exit_code,
    no_file_change: () => 'none of its expected files differs from the start',
    dependency_not_verified: (entry) => 'it depends on ' + entry.waiting_for.join(', ') + ', not checked off',
    not_rechecked: () => 'it was deferred while this verification ran',
  };
  for (const entry of entries) console.log('Still deferred: ' + entry.task + ' (' + why[entry.reason](entry) + '). Fix it and verify it again.');
}

async function cmdShow(args, json) {
  const session = await loadSession(args);
  const { summary, text } = writeTasks(session);
  if (json) {
    console.log(JSON.stringify({
      plan_id: session.runId, goal: session.plan.goal, verified: summary.verified, total: summary.tasks.length,
      tasks: summary.tasks.map(({ task, status }) => ({ id: task.id, title: task.title, status })),
    }, null, 2));
  } else process.stdout.write(text);
}

async function cmdNext(args, json) {
  const session = await loadSession(args);
  requireExecutable(session);
  const records = readProgress(session).tasks;
  const next = schedule(session.plan, records, stateForPlan);
  const missing = session.plan.execution?.lanes === true ? missingWork(session, records, new Set(session.plan.tasks.map((task) => task.id))) : [];
  if (json) {
    console.log(JSON.stringify({ plan_id: session.runId, ...next, ...(missing.length ? { missing_work: missing } : {}) }, null, 2));
    return;
  }
  if (missing.length) console.error('Warning: ' + describeMissing(session, missing));
  if (next.done) console.log('Every task is verified.');
  else {
    console.log('Start now: ' + (next.start.join(', ') || 'none'));
    console.log('Running: ' + (next.running.join(', ') || 'none'));
  }
}

export async function cmdProgress(args = []) {
  const [sub, ...rest] = args;
  const json = rest.includes('--json');
  if (sub === 'start') return cmdStart(rest, json);
  if (sub === 'verify') return cmdVerify(rest, json);
  if (sub === 'next') return cmdNext(rest, json);
  if (sub === 'show') return cmdShow(rest, json);
  if (sub === 'merge') return cmdMerge(rest, json);
  return fail('Usage: xm build progress <next|start|verify|show|merge> --plan <run-id> [--task <id>] [--json]');
}
