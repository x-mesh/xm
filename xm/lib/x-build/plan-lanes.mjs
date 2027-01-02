/** Lane mode of `xm build progress`: each task that can run beside another one runs in its own git worktree, and the root merges the lanes one at a time. */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exitFail, modifyJSON } from './cli-io.mjs';
import { sleepSync } from './json-file.mjs';
import {
  VERIFY_FAILED, fail, gitHead, hashFiles, loadSession, ownCommands, readProgress, recordVerification,
  requireExecutable, requireTask, runCommand, settledForPlan, taskHash, writeTasks,
} from './plan-progress.mjs';
import { runsInLane, startsAfter } from './plan-schedule.mjs';

const LANE_STATES = ['in_progress', 'lane_verified', 'merge_conflict'];
// A merge that runs commands in the root can take minutes, so a start gives up early and names
// it. A start only creates a worktree, so a merge waits long enough for a large checkout.
const NO_HARD_LINKS = ['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'];
const START_WAITS_MS = 5_000;
const MERGE_WAITS_MS = 30_000;
// A killed start leaves its file, and its pid can go to another process. No start runs this long.
const START_FILE_STALE_MS = 10 * 60_000;
const MAX_GIT_BUFFER = 32 * 1024 * 1024;

// A merged lane task is a root task from then on: start and verify run in the root. So is a
// task that was started in the root before the plan turned lanes on: execution is not part of
// the task hash, so its record stays valid and has no lane to verify in. A lane that is not
// merged yet stays a lane when the plan changes: the task's work is only there.
export function isLaneTask(plan, task, record) {
  if (record?.lane) return !record.lane.merged_at;
  return runsInLane(plan, task.id) && (!record || record.task_hash !== taskHash(task));
}

function laneBranch(session, task) {
  return 'xm-lane/' + session.runId + '/' + task.id;
}

function progressCommand(session, sub, task) {
  return 'xm build progress ' + sub + ' --plan ' + session.runId + ' --task ' + task.id;
}

function git(cwd, args, { timeout = 30000 } = {}) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: MAX_GIT_BUFFER, timeout });
}

// The project's commit and merge hooks can run a whole test suite. git-kit runs the same hooks
// without a limit, and stopping git halfway leaves a part of the merge behind.
function gitWithHooks(cwd, args) {
  return git(cwd, args, { timeout: 0 });
}

function gitOut(cwd, args) {
  const result = git(cwd, args);
  if (result.error || result.status !== 0) return fail('`git ' + args.join(' ') + '` failed in ' + cwd + ': ' + String(result.stderr || result.error?.message || '').trim());
  return result.stdout;
}

function parseEnvelope(result) {
  for (const raw of [result.stdout, result.stderr]) {
    const value = String(raw || '').trim();
    if (!value) continue;
    try { return JSON.parse(value); } catch {}
    const first = value.indexOf('{');
    const last = value.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try { return JSON.parse(value.slice(first, last + 1)); } catch {}
    }
  }
  return null;
}

// git-kit is resolved as batch.mjs does: X_BUILD_GK_ARGV (a JSON argv) or `git-kit`.
function gk(cwd, args, env = {}) {
  let command;
  try { command = process.env.X_BUILD_GK_ARGV ? JSON.parse(process.env.X_BUILD_GK_ARGV) : ['git-kit']; } catch (error) { return fail('X_BUILD_GK_ARGV is not valid JSON: ' + error.message); }
  if (!Array.isArray(command) || !command.length || !command.every((item) => typeof item === 'string')) fail('X_BUILD_GK_ARGV must be a non-empty JSON string array');
  const result = spawnSync(command[0], [...command.slice(1), ...args], { cwd, encoding: 'utf8', env: { ...process.env, GK_AGENT: '1', ...env } });
  const envelope = result.error ? null : parseEnvelope(result);
  const message = result.error?.message || envelope?.error?.message
    || (envelope ? 'state ' + envelope.state : 'no agent envelope: ' + String(result.stderr || result.stdout || '').trim().slice(-300));
  return { ok: envelope?.state === 'ok', envelope, message, status: result.status };
}

// Paths with uncommitted changes. -z keeps paths unquoted; --no-renames lists a rename as a
// deletion and a new file; --untracked-files=all names each new file instead of its directory.
function changedPaths(cwd, { untracked }) {
  const entries = gitOut(cwd, ['status', '--porcelain=v1', '-z', '--no-renames', untracked ? '--untracked-files=all' : '--untracked-files=no']).split('\0');
  return [...new Set(entries.filter(Boolean).map((entry) => entry.slice(3)))];
}

function rootTrackedChanges(root) {
  return changedPaths(root, { untracked: false }).filter((path) => path !== '.xm' && !path.startsWith('.xm/'));
}

function isAncestor(cwd, commit, of) {
  return git(cwd, ['merge-base', '--is-ancestor', commit, of]).status === 0;
}

// The settled tasks among `ids` whose work is not in the root: the record belongs to
// the plan, so it stays when another branch is checked out. A squashed or rebased merge loses
// its commit and keeps its files, so a task is missing only when every file is back at its
// baseline and no later task put them back. A root task has no commit to look for.
export function missingWork(session, records, ids) {
  const { root } = session;
  const settled = session.plan.tasks.filter((task) => settledForPlan(records, task));
  // A later task that lists the same files can have undone them. Its work is in the root when one
  // of its other files is not at its baseline.
  const undidFiles = (later, task) => {
    if (!later.expected_files.some((file) => task.expected_files.includes(file))) return false;
    const others = later.expected_files.filter((file) => !task.expected_files.includes(file));
    const now = hashFiles(root, others);
    return others.some((file) => now[file] !== records[later.id].baseline_files?.[file]);
  };
  return settled.filter((task) => {
    if (!ids.has(task.id)) return false;
    const { baseline_files: baseline, lane } = records[task.id];
    if (lane?.merge_commit && isAncestor(root, lane.merge_commit, 'HEAD')) return false;
    if (settled.some((later) => startsAfter(session.plan, later.id).has(task.id) && undidFiles(later, task))) return false;
    const current = hashFiles(root, task.expected_files);
    return task.expected_files.every((file) => current[file] === baseline?.[file]);
  }).map((task) => task.id);
}

// An open lane keeps the commit it was cut from, so starting it again does not read the root.
export function requireEarlierWork(session, task, records) {
  const lane = records[task.id]?.lane;
  if (lane && !lane.merged_at) return;
  const missing = missingWork(session, records, startsAfter(session.plan, task.id));
  if (missing.length) failMissing(session, task, 'cannot start', missing, progressCommand(session, 'start', task));
}

function failMissing(session, task, refusal, missing, again) {
  fail('task ' + task.id + ' ' + refusal + ': ' + describeMissing(session, missing) + ', then run `' + again + '` again');
}

export function describeMissing(session, missing) {
  return 'the work of ' + missing.join(', ') + ' is recorded as done but is not in the repository root, which is on ' + rootBranch(session.root) + '; check out the branch that has it, or merge that branch';
}

function hasMergeHead(root) {
  return git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0;
}

// git-kit commit lints the message: a Conventional Commits header of at most 72 characters.
// The task title is shortened to fit, and the task id is always kept.
const COMMIT_HEADER_MAX = 72;
function laneCommitMessage(task) {
  const prefix = 'chore(lane): ';
  const suffix = ' (' + task.id + ')';
  const room = COMMIT_HEADER_MAX - prefix.length - suffix.length;
  const title = task.title.length > room ? task.title.slice(0, Math.max(room - 3, 0)).trimEnd() + '...' : task.title;
  return prefix + title + suffix;
}

function rootBranch(root) {
  const name = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout?.trim();
  return name && name !== 'HEAD' ? name : gitHead(root);
}

function mergedMessage(task, lane) {
  return 'the lane of ' + task.id + ' was merged at ' + lane.merged_at;
}

// Changes the record of a lane task, unless the task was merged or started again since `seen`
// was read: the change then describes a lane that is gone, or work that was replaced.
function recordLane(session, task, seen, change) {
  let refusal = null;
  modifyJSON(session.progressPath, (data) => {
    const current = data.tasks[task.id];
    if (current.lane?.merged_at) refusal = mergedMessage(task, current.lane);
    else if (current.started_at !== seen.started_at) refusal = task.id + ' was started again';
    else data.tasks[task.id] = { ...current, ...change };
    return data;
  });
  if (refusal) fail(refusal + ' while this verification ran, so its result is not recorded; `xm build progress next --plan ' + session.runId + '` shows what is open');
}

// A merge changes the files, the index, and HEAD of the root, and a start reads all three. Each
// start leaves a file with its pid and then looks for a merge; a merge takes its lock and then
// looks for these files. So one of the two always sees the other, and starts still run together.
const START_FILE = /^start-(\d+)\.lock$/;
export function waitForMerge(session, task) {
  const path = join(session.dir, 'start-' + process.pid + '.lock');
  const leave = () => rmSync(path, { force: true });
  // The file stays until the process ends, so no merge runs while this start writes its record.
  process.once('exit', leave);
  const mergedAt = () => readProgress(session).tasks[task.id]?.lane?.merged_at;
  const before = mergedAt();
  const deadline = Date.now() + START_WAITS_MS;
  for (;;) {
    writeFileSync(path, '');
    const pid = runningMerge(session);
    if (!pid) break;
    leave();
    if (Date.now() >= deadline) fail('task ' + task.id + ' cannot start: `xm build progress merge` is running (pid ' + pid + ') and changes the repository root; run `' + progressCommand(session, 'start', task) + '` again when it ends. If that process is not a merge, remove ' + join(session.dir, 'merge.lock'));
    sleepSync(50);
  }
  // This start was sent for the lane, and that lane is gone.
  if (mergedAt() !== before) fail(mergedMessage(task, readProgress(session).tasks[task.id].lane) + ' while this start waited; run `' + progressCommand(session, 'start', task) + '` again only to work on it in the repository root');
}

function waitForStarts(session) {
  const deadline = Date.now() + MERGE_WAITS_MS;
  for (;;) {
    const running = [];
    for (const name of readdirSync(session.dir)) {
      const pid = Number(START_FILE.exec(name)?.[1]);
      if (!pid) continue;
      const path = join(session.dir, name);
      const written = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
      if (written === undefined) continue;
      if (pidAlive(pid) && Date.now() - written < START_FILE_STALE_MS) running.push({ pid, path });
      else rmSync(path, { force: true });
    }
    if (!running.length) return;
    if (Date.now() >= deadline) fail('`xm build progress start` is still running (pid ' + running.map(({ pid }) => pid).join(', ') + '); run merge again when it ends. If that process is not a start, remove ' + running.map(({ path }) => path).join(', '));
    sleepSync(50);
  }
}

export async function startLane(session, task, json) {
  const records = readProgress(session).tasks;
  if (gitOut(session.root, ['ls-files', '--', '.xm']).trim()) fail('lane task ' + task.id + ' cannot start: .xm/ is tracked by git in ' + session.root + '; lanes keep progress in the untracked .xm/ of the root. Untrack it (`git rm -r --cached .xm` and add .xm/ to .gitignore) first');
  // Only new files that a finished task changed since its start count: the user's own untracked
  // files stay out of it.
  const finished = new Set(session.plan.tasks.filter((other) => other.id !== task.id && settledForPlan(records, other)).flatMap((other) => {
    const now = hashFiles(session.root, other.expected_files);
    return other.expected_files.filter((file) => now[file] !== records[other.id].baseline_files?.[file]);
  }));
  const tracked = rootTrackedChanges(session.root);
  const dirty = [...tracked, ...changedPaths(session.root, { untracked: true }).filter((file) => finished.has(file) && !tracked.includes(file))];
  if (dirty.length) fail('lane task ' + task.id + ' cannot start: the repository root has uncommitted changes to ' + dirty.join(', ') + '; lanes branch from HEAD, so commit them first');

  // A lane branches from the root HEAD of now, which holds every task it waited for. Starting
  // again reuses the worktree, so the base stays the commit that worktree was cut from.
  const base = records[task.id]?.lane?.base || gitHead(session.root);
  const branch = laneBranch(session, task);
  const acquired = gk(session.root, ['worktree', 'acquire', branch, '--from', base, '--json']);
  const reported = acquired.envelope?.result?.path;
  if (!acquired.ok || !reported) fail('`git-kit worktree acquire ' + branch + '` failed: ' + (acquired.ok ? 'no worktree path in the result' : acquired.message));
  const path = existsSync(resolve(reported)) ? realpathSync(resolve(reported)) : resolve(reported);
  const hashedNow = hashFiles(path, task.expected_files);
  modifyJSON(session.progressPath, (stored) => {
    const data = stored && stored.tasks ? stored : { schema_version: 1, plan_id: session.runId, tasks: {} };
    const tracked = data.tasks[task.id]?.baseline_files || {};
    data.tasks[task.id] = {
      task_hash: taskHash(task), state: 'in_progress', started_at: new Date().toISOString(),
      baseline_head: base, baseline_files: Object.fromEntries(task.expected_files.map((file) => [file, file in tracked ? tracked[file] : hashedNow[file]])),
      lane: { branch, path, base },
    };
    return data;
  });
  writeTasks(session);
  const own = ownCommands(task);
  if (json) {
    console.log(JSON.stringify({ status: 'started', plan_id: session.runId, task: task.id, lane_path: path, lane_branch: branch, base, verify_commands: own }, null, 2));
    return;
  }
  console.log('Started ' + task.id + ' ' + task.title + ' in lane ' + path);
  console.log('  branch ' + branch + ' from ' + base.slice(0, 12) + '. Edit only files in the lane.');
  console.log('verify will run in the lane:');
  for (const command of own) console.log('  ' + command);
  console.log('then `' + progressCommand(session, 'merge', task) + '` merges it into the root.');
}

// Refuses a lane that changes a file outside its list, and returns its uncommitted files.
function ownChanges(session, task, lane, again) {
  const { root } = session;
  const { path } = lane;
  const uncommitted = changedPaths(path, { untracked: true });
  const laneTip = gitOut(path, ['rev-parse', 'HEAD']).trim();
  const mergeBase = gitOut(root, ['merge-base', gitHead(root), laneTip]).trim();
  const committed = gitOut(root, ['diff', '--name-only', '--no-renames', '-z', mergeBase, laneTip]).split('\0').filter(Boolean);
  const outside = [...new Set([...uncommitted, ...committed])].filter((file) => !task.expected_files.includes(file));
  if (outside.length) fail('the lane of ' + task.id + ' changes files outside its expected_files: ' + outside.join(', ') + '; restore them in ' + path + ' (a committed change needs a commit that reverts it), then run `' + again + '`');
  return uncommitted;
}

function shellQuote(text) {
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

// git status does not list ignored files, so the merge would leave them out and the removal of
// the lane would delete them.
function refuseIgnoredFiles(session, task, record, again) {
  const { path } = record.lane;
  const ignored = gitOut(path, ['--literal-pathspecs', 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ...task.expected_files]).split('\0').filter(Boolean);
  const now = hashFiles(path, ignored);
  const lost = ignored.filter((file) => now[file] !== record.baseline_files[file]);
  if (lost.length) fail('git ignores expected files of ' + task.id + ' that changed in its lane: ' + lost.join(', ') + '; the merge would leave them out. To merge them, run `git -C ' + shellQuote(path) + ' --literal-pathspecs add -f -- ' + lost.map(shellQuote).join(' ') + '`; to leave them out, move them out of the lane. Then run `' + again + '`');
}

// The git tree of the files in the lane, committed or not: names, content, modes, and links.
// It is built in a copy of the index, so the lane's own index stays as the executor left it.
function laneTree(path) {
  const own = resolve(path, gitOut(path, ['rev-parse', '--git-path', 'index']).trim());
  const copy = own + '.xm-tree-' + process.pid;
  copyFileSync(own, copy);
  try {
    const run = (args) => spawnSync('git', args, { cwd: path, encoding: 'utf8', maxBuffer: MAX_GIT_BUFFER, timeout: 30000, env: { ...process.env, GIT_INDEX_FILE: copy } });
    const added = run(['add', '-A']);
    const written = added.status === 0 ? run(['write-tree']) : added;
    if (written.error || written.status !== 0) throw new Error(String(written.stderr || written.error?.message || '').trim());
    return written.stdout.trim();
  } finally {
    rmSync(copy, { force: true });
  }
}

// git-kit commit refuses the old name of a rename that git status detects. This is the variable
// that `git -c` sets, and its last entry wins over every other git setting, inherited ones included.
function withoutRenames() {
  return { GIT_CONFIG_PARAMETERS: [process.env.GIT_CONFIG_PARAMETERS, "'status.renames=false'"].filter(Boolean).join(' ') };
}

function commitLane(session, task, lane, again) {
  const { path } = lane;
  const uncommitted = ownChanges(session, task, lane, again);
  if (!uncommitted.length) return;
  const made = gk(path, ['commit', '-m', laneCommitMessage(task), '--', ...uncommitted], withoutRenames());
  if (!made.ok) fail('`git-kit commit` in lane ' + path + ' failed: ' + made.message);
}

// Brings the lane up to the root before its commands run. A consumer that started beside its
// contract producer needs the producer's work for its commands. For every lane, commands that
// ran on the tree the merge will produce do not have to run again at the merge.
function updateLane(session, task, record, json) {
  const { lane } = record;
  const records = readProgress(session).tasks;
  const again = progressCommand(session, 'verify', task);
  const open = session.plan.tasks.filter((other) => task.contract_deps?.includes(other.id) && !settledForPlan(records, other)).map((other) => other.id);
  if (open.length) fail('task ' + task.id + ' was written against the contract of ' + open.join(', ') + ', not verified yet; merge ' + open.join(', ') + ' first, then run `' + again + '`');
  const missing = missingWork(session, records, new Set(task.contract_deps));
  if (missing.length) failMissing(session, task, 'cannot be verified', missing, again);
  if (hasMergeHead(lane.path)) fail('a merge is in progress in lane ' + lane.path + '; commit it there, or drop it and every uncommitted edit with `' + dropMergeCommand(lane) + '`, then run `' + again + '`');
  // Checked before the commands: they must not pass because of a file that the merge leaves out.
  ownChanges(session, task, lane, again);
  refuseIgnoredFiles(session, task, record, again);
  const head = gitHead(session.root);
  if (isAncestor(lane.path, head, 'HEAD')) return;
  commitLane(session, task, lane, again);
  // A merge without a commit runs no hook, so what it leaves is the conflict or the merge result
  // itself. rerere.autoUpdate would stage a remembered resolution and hide the conflict.
  const trial = git(lane.path, ['-c', 'rerere.autoUpdate=false', 'merge', '--no-ff', '--no-commit', head]);
  const conflict = Boolean(gitOut(lane.path, ['ls-files', '--unmerged']).trim());
  const expected = conflict ? null : gitOut(lane.path, ['write-tree']).trim();
  if (hasMergeHead(lane.path)) gitOut(lane.path, ['merge', '--abort']);
  if (conflict) return reportConflict(session, task, record, String(trial.stdout || trial.stderr).trim(), json);
  const failed = (result) => 'merging the root into lane ' + lane.path + ' failed: ' + String(result.stdout || result.stderr || result.error?.message || '').trim();
  if (trial.error || trial.status !== 0) fail(failed(trial));
  const merged = gitWithHooks(lane.path, ['merge', '--no-ff', '-m', 'chore(lane): update from the root (' + task.id + ')', head]);
  if (!merged.error && merged.status === 0) return;
  if (!hasMergeHead(lane.path)) fail(failed(merged));
  return rejectedUpdate(lane, merged, expected, again);
}

// Undoes a merge without a conflict that git did not commit. `git merge --abort` drops staged
// edits without a word and can refuse unstaged ones, so it runs only when the lane holds nothing
// but the merge result: a hook or another process can have edited files meanwhile.
function rejectedUpdate(lane, merged, expected, again) {
  const reason = [merged.stdout, merged.stderr, merged.error?.message].map((text) => String(text || '').trim()).filter(Boolean).join('\n');
  const failed = 'merging the root into lane ' + lane.path + ' has no conflict, but git did not commit it: ' + reason;
  const edited = [[], ['--cached']].flatMap((side) => gitOut(lane.path, ['diff', '--name-only', '--no-renames', '-z', ...side, expected]).split('\0').filter(Boolean));
  if (edited.length) fail(failed + '\nThe merge is still in progress in the lane, because edits made during it would be lost: ' + [...new Set(edited)].join(', ') + '. Fix the cause and save what you need, then drop the merge and these edits with `' + dropMergeCommand(lane) + '` and run `' + again + '`');
  gitOut(lane.path, ['merge', '--abort']);
  fail(failed + '\nThe merge was undone. Fix the cause, then run `' + again + '`');
}

function dropMergeCommand(lane) {
  return 'git -C ' + shellQuote(lane.path) + ' reset --hard HEAD';
}

export async function verifyLane(session, task, record, json) {
  if (!record || !LANE_STATES.includes(record.state) || !record.lane) fail('task ' + task.id + ' has no lane record; run `' + progressCommand(session, 'start', task) + '` first');
  if (record.task_hash !== taskHash(task)) fail('plan task ' + task.id + ' changed since start; run `xm build progress start` again');
  const path = record.lane.path;
  if (!existsSync(path)) fail('lane worktree of ' + task.id + ' not found at ' + path + '; run `' + progressCommand(session, 'start', task) + '` to acquire it again');
  const current = hashFiles(path, task.expected_files);
  if (!task.expected_files.some((file) => current[file] !== record.baseline_files[file])) fail('no expected file changed in lane ' + path + ' since start of ' + task.id);
  updateLane(session, task, record, json);
  const verifiedTree = laneTree(path);
  for (const command of ownCommands(task)) {
    const result = await runCommand(session, command, path);
    if (result.status === 0 && !result.error) continue;
    const exit = result.status ?? (result.error?.code || result.signal || 'unknown');
    // A lane that fails its commands is not ready to merge, whatever it passed before.
    recordLane(session, task, record, { state: 'in_progress' });
    writeTasks(session);
    if (json) console.log(JSON.stringify({ status: 'failed', plan_id: session.runId, task: task.id, failed_command: command, exit_code: exit, scope: 'task', lane_path: path }, null, 2));
    else console.error('verification failed for ' + task.id + ' in lane ' + path + ': `' + command + '` exited with ' + exit);
    return exitFail(VERIFY_FAILED, 'verification failed');
  }
  recordLane(session, task, record, { state: 'lane_verified', lane_verified_at: new Date().toISOString(), lane_verified_files: current, lane_verified_tree: verifiedTree });
  writeTasks(session);
  const next = progressCommand(session, 'merge', task);
  if (json) console.log(JSON.stringify({ status: 'lane_verified', plan_id: session.runId, task: task.id, lane_path: path, next }, null, 2));
  else {
    console.log('Lane verified ' + task.id + ' ' + task.title);
    console.log('  merge it into the root with `' + next + '`');
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// When the process started, in a form that stays the same while it runs, or null when the system
// does not tell. Linux derives the date that ps prints from the wall clock, so a clock change
// would alter it there; the boot id and the start tick do not change.
function processStart(pid) {
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync('/proc/' + pid + '/stat', 'utf8');
      const startTick = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      return startTick ? readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() + ' ' + startTick : null;
    } catch { return null; }
  }
  const shown = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } });
  return shown.status === 0 ? shown.stdout.trim() || null : null;
}

// The pid of the merge that holds the lock, or null. The pid of a killed merge can go to another
// process, which has another start. A start that is missing or cannot be read counts as held: a
// merge has no time limit, and a second one must never run beside it.
function runningMerge(session) {
  let content;
  try { content = readFileSync(join(session.dir, 'merge.lock'), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  const [first, recorded] = content.split('\n');
  const pid = Number.parseInt(first, 10);
  if (!pidAlive(pid)) return null;
  const actual = recorded ? processStart(pid) : null;
  return actual && actual !== recorded ? null : pid;
}

// Two merges at once would interleave in the root's index and working tree, so the root merges
// one lane at a time. The lock holds the pid and the start of its process: a lock whose process
// has ended is taken over.
// fail() ends the process, so the lock is also released from an exit handler.
function takeMergeLock(session) {
  const path = join(session.dir, 'merge.lock');
  const start = processStart(process.pid);
  const own = process.pid + (start ? '\n' + start : '');
  // The link makes the lock appear with its content. Another merge would take an empty lock for
  // one whose process has ended.
  const take = (file = path) => {
    const written = file + '.' + process.pid;
    // A killed merge with this pid can leave this name as a second link to the lock itself.
    rmSync(written, { force: true });
    writeFileSync(written, own);
    try {
      try { linkSync(written, file); } catch (error) {
        // exFAT and some network file systems have no hard links.
        if (!NO_HARD_LINKS.includes(error.code)) throw error;
        writeFileSync(file, own, { flag: 'wx' });
      }
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return false;
    } finally {
      rmSync(written, { force: true });
    }
  };
  const busy = (pid) => fail('another `xm build progress merge` holds ' + path + ' (pid ' + pid + '); wait for it to finish, then run merge again. If that process is not a merge, remove ' + path);
  if (!take()) {
    const running = runningMerge(session);
    if (running) busy(running);
    // Two merges can find the same dead lock. Only the one that holds the takeover file removes
    // it, after it reads the lock again: otherwise one of them could remove the lock the other
    // has just taken, and both would merge at once.
    const takeover = path + '.takeover';
    if (!take(takeover)) fail('another `xm build progress merge` is replacing the stale lock ' + path + '; run merge again. If no merge is running, remove ' + takeover);
    // fail() exits the process without running finally blocks, so the takeover file is removed
    // before any refusal.
    const live = runningMerge(session);
    let taken = false;
    if (!live) {
      try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      taken = take();
    }
    try { unlinkSync(takeover); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (live) busy(live);
    if (!taken) fail('another `xm build progress merge` took ' + path + ' while its stale lock was replaced; run merge again');
  }
  const release = () => {
    try {
      if (readFileSync(path, 'utf8') === own) unlinkSync(path);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('could not remove ' + path + ': ' + error.message);
    }
  };
  process.once('exit', release);
  return release;
}

export async function cmdMerge(args, json) {
  const session = await loadSession(args);
  requireExecutable(session);
  const task = requireTask(session, args);
  const release = takeMergeLock(session);
  try {
    waitForStarts(session);
    await mergeLane(session, task, mergeableRecord(session, task), json);
  } finally {
    release();
  }
}

// Read under the merge lock: another merge or a start can have changed the record until then.
function mergeableRecord(session, task) {
  const records = readProgress(session).tasks;
  const record = records[task.id];
  if (!record?.lane && !runsInLane(session.plan, task.id)) fail('task ' + task.id + ' is not a lane task: merge applies to a task that can run beside another one in a plan with execution.lanes');
  if (record?.lane?.merged_at) fail('the lane of ' + task.id + ' was merged at ' + record.lane.merged_at + '; verify it in the root with `' + progressCommand(session, 'verify', task) + '`');
  if (!isLaneTask(session.plan, task, record)) fail('task ' + task.id + ' was started in the repository root before the plan turned lanes on; verify it there with `' + progressCommand(session, 'verify', task) + '`');
  if (!record || record.task_hash !== taskHash(task)) fail('task ' + task.id + ' has no record for the plan as it is now; run `' + progressCommand(session, 'start', task) + '` first');
  if (record.state !== 'lane_verified') fail('task ' + task.id + ' is ' + record.state + ', not lane_verified; run `' + progressCommand(session, 'verify', task) + '` first');
  const open = session.plan.tasks.filter((dep) => task.depends_on.includes(dep.id) && !settledForPlan(records, dep)).map((dep) => dep.id);
  if (open.length) fail('task ' + task.id + ' depends on ' + open.join(', ') + ', not verified yet; merge and verify ' + open.join(', ') + ' first');
  return record;
}

// Ends a merge this command started. When the abort fails, the root keeps the merge, and the
// caller is told so instead of being told the root is restored.
function abortMerge(session, before) {
  const aborted = gk(session.root, ['abort', '--yes', '--json']);
  // git-kit 0.166 prints no envelope when abort succeeds, so its exit status and the root's
  // MERGE_HEAD and HEAD decide whether the root is restored.
  const exited = aborted.ok || (!aborted.envelope && aborted.status === 0);
  if (!exited || hasMergeHead(session.root) || gitHead(session.root) !== before) {
    fail('`git-kit abort` did not restore the repository root (' + (exited ? 'MERGE_HEAD or HEAD still differs' : aborted.message) + '); the merge is still in progress there. Run `git-kit abort` in ' + session.root + ' and check `git status`');
  }
}

function reportConflict(session, task, record, message, json) {
  const { branch, path } = record.lane;
  recordLane(session, task, record, { state: 'merge_conflict', merge_conflict_at: new Date().toISOString() });
  writeTasks(session);
  const target = rootBranch(session.root);
  const recover = ['git -C ' + path + ' merge ' + target + '  # resolve the conflicts and commit', progressCommand(session, 'verify', task), progressCommand(session, 'merge', task)];
  if (json) console.log(JSON.stringify({ status: 'merge_conflict', plan_id: session.runId, task: task.id, lane_branch: branch, lane_path: path, root_branch: target, message, recover }, null, 2));
  else {
    console.error('merge of lane ' + branch + ' into ' + target + ' conflicts (' + message + '); the root is unchanged.');
    console.error('Recover in the lane:');
    recover.forEach((command, index) => console.error('  ' + (index + 1) + '. ' + command));
  }
  return exitFail(VERIFY_FAILED, 'merge conflict');
}

async function mergeLane(session, task, record, json) {
  const { root } = session;
  const { branch, path } = record.lane;
  const again = progressCommand(session, 'merge', task);
  if (hasMergeHead(root)) fail('the repository root has a merge in progress (MERGE_HEAD); finish it with `git commit` or cancel it with `git-kit abort`, then run `' + again + '`');
  const dirty = rootTrackedChanges(root);
  if (dirty.length) fail('the repository root has uncommitted changes to ' + dirty.join(', ') + '; commit or stash them, then run `' + again + '`');
  if (!existsSync(path)) fail('lane worktree of ' + task.id + ' not found at ' + path);

  // Checked again: the commands of the lane can write such a file after verify looked.
  refuseIgnoredFiles(session, task, record, again);
  const before = gitHead(root);
  const uncommitted = changedPaths(path, { untracked: true });
  const laneTip = gitOut(path, ['rev-parse', 'HEAD']).trim();
  // A run that committed the merge and stopped before recording it leaves the lane tip inside the
  // root and the record at lane_verified. Merging again would find nothing to merge.
  if (!uncommitted.length && laneTip !== record.lane.base && git(root, ['merge-base', '--is-ancestor', laneTip, before]).status === 0) {
    return concludeMerge(session, task, record.lane, before, json, { recovered: true });
  }
  commitLane(session, task, record.lane, again);
  const untracked = changedPaths(root, { untracked: true }).some((file) => !file.startsWith('.xm/'));

  const merged = gk(root, ['merge', branch, '--no-ai', '--no-ff', '--no-commit', '--json']);
  if (!merged.ok) {
    const started = hasMergeHead(root);
    if (started) abortMerge(session, before);
    // git-kit's precheck reports a conflict without starting the merge; a conflict found by git
    // itself leaves MERGE_HEAD, and that merge was aborted above.
    if (!started && merged.envelope?.error?.code !== 'conflict' && merged.envelope?.state !== 'paused') {
      fail('`git-kit merge ' + branch + '` failed in ' + root + ': ' + merged.message);
    }
    return reportConflict(session, task, record, merged.message, json);
  }
  if (!hasMergeHead(root)) fail('`git-kit merge ' + branch + '` reported ok but left no merge to commit in ' + root + '; check `git status` there');

  // The commands passed in the lane on exactly the tree this merge commits. An untracked file in
  // the root is not part of that tree and can change the result, so then they run again. Ignored
  // files are not compared: the plan-wide commands run in the root with the last task.
  const checked = !untracked && gitOut(root, ['write-tree']).trim() === record.lane_verified_tree;
  for (const command of checked ? [] : ownCommands(task)) {
    const result = await runCommand(session, command);
    if (result.status === 0 && !result.error) continue;
    const exit = result.status ?? (result.error?.code || result.signal || 'unknown');
    abortMerge(session, before);
    writeTasks(session);
    if (json) console.log(JSON.stringify({ status: 'failed', plan_id: session.runId, task: task.id, failed_command: command, exit_code: exit, scope: 'task', phase: 'merge', state: 'lane_verified' }, null, 2));
    else console.error('merge of lane ' + branch + ' aborted: `' + command + '` exited with ' + exit + ' in the repository root after the merge. ' + task.id + ' stays lane_verified; fix it in the lane, then verify and merge again');
    return exitFail(VERIFY_FAILED, 'verification failed');
  }
  const concluded = gitWithHooks(root, ['commit', '--no-edit']);
  if (concluded.error || concluded.status !== 0) {
    const detail = String(concluded.stderr || concluded.stdout || concluded.error?.message || '').trim();
    abortMerge(session, before);
    fail('committing the merge of lane ' + branch + ' failed, and the merge was aborted: ' + detail);
  }
  return concludeMerge(session, task, record.lane, gitHead(root), json);
}

// Records a committed merge, removes the lane, and decides the task as a root task. With
// `recovered`, the merge was committed by an earlier run that stopped before recording it, so
// the task's commands run again in the root first: the root can have moved since.
async function concludeMerge(session, task, lane, mergeCommit, json, { recovered = false } = {}) {
  const { root } = session;
  const { branch, path } = lane;
  if (recovered) {
    for (const command of ownCommands(task)) {
      const result = await runCommand(session, command);
      if (result.status === 0 && !result.error) continue;
      const exit = result.status ?? (result.error?.code || result.signal || 'unknown');
      markMerged(session, task, mergeCommit);
      writeTasks(session);
      if (json) console.log(JSON.stringify({ status: 'failed', plan_id: session.runId, task: task.id, failed_command: command, exit_code: exit, scope: 'task', phase: 'merge', lane_merged: branch, recovered: true }, null, 2));
      else console.error('lane ' + branch + ' was already merged into the root, and `' + command + '` exits with ' + exit + ' there. ' + task.id + ' is a root task now: fix it in the root, then run `' + progressCommand(session, 'verify', task) + '`');
      return exitFail(VERIFY_FAILED, 'verification failed');
    }
  }
  // Recorded before the outcome: the merge is committed now, so if the plan-wide commands
  // fail below, the task is fixed and verified again in the root, not merged again.
  markMerged(session, task, mergeCommit);
  return removeLaneAndRecord(session, task, lane, mergeCommit, json, recovered);
}

function markMerged(session, task, mergeCommit) {
  modifyJSON(session.progressPath, (data) => {
    const current = data.tasks[task.id];
    data.tasks[task.id] = { ...current, state: 'in_progress', lane: { ...current.lane, merged_at: new Date().toISOString(), merge_commit: mergeCommit } };
    return data;
  });
}

function removeLaneAndRecord(session, task, lane, mergeCommit, json, recovered) {
  const { root } = session;
  const { branch, path } = lane;
  const cleanup = [];
  const removed = git(root, ['worktree', 'remove', '--force', path]);
  if (removed.error || removed.status !== 0) cleanup.push({ command: 'git worktree remove --force ' + path, error: String(removed.stderr || removed.error?.message || '').trim() });
  const deleted = git(root, ['branch', '-D', branch]);
  if (deleted.error || deleted.status !== 0) cleanup.push({ command: 'git branch -D ' + branch, error: String(deleted.stderr || deleted.error?.message || '').trim() });
  if (!json) {
    console.log((recovered ? 'Recorded the earlier merge of lane ' : 'Merged lane ') + branch + ' into ' + rootBranch(root) + ' (' + mergeCommit.slice(0, 12) + ')');
    for (const item of cleanup) console.error('could not remove the lane: `' + item.command + '` failed: ' + item.error + '. Run it in ' + root);
  }
  return recordVerification(session, task, hashFiles(root, task.expected_files), json, {
    ownPassed: true,
    extra: { lane_merged: branch, merge_commit: mergeCommit, ...(recovered ? { recovered: true } : {}), ...(cleanup.length ? { lane_cleanup_failed: cleanup } : {}) },
  });
}
