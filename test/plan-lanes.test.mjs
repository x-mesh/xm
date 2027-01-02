import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const CLI = join(import.meta.dirname, '..', 'x-build', 'lib', 'x-build-cli.mjs');
const RUN = 'run-1';
const TIMEOUT = 60_000;

// A stand-in for git-kit that implements the four subcommands lane mode uses with raw git and
// prints the agent envelope. FAKE_GK_PRECHECK makes merge report a conflict without starting,
// as the real git-kit precheck does. commit refuses a path that git status does not list as its
// own change, as the real one does with the old name of a rename. FAKE_GK_HOLD names a subcommand that, when its work is done,
// creates HOLD_DIR/held and waits for HOLD_DIR/go before it answers.
const FAKE_GK = `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const argv = process.argv.slice(2);
appendFileSync(process.env.FAKE_GK_LOG, JSON.stringify(argv) + '\\n');
const args = argv.filter((arg) => !['--json', '--yes', '--no-ai'].includes(arg));
const git = (...rest) => spawnSync('git', rest, { encoding: 'utf8' });
const emit = (value, code = 0) => {
  if (process.env.FAKE_GK_HOLD === args[0]) {
    writeFileSync(join(process.env.HOLD_DIR, 'held'), '');
    while (!existsSync(join(process.env.HOLD_DIR, 'go'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  process.stdout.write(JSON.stringify({ schema: 1, ok: value.state === 'ok', ...value }) + '\\n');
  process.exit(code);
};
const error = (code, message, exit = 1) => emit({ state: 'error', error: { code, message } }, exit);
const mergeHead = () => git('rev-parse', '-q', '--verify', 'MERGE_HEAD').status === 0;
if (args[0] === 'worktree' && args[1] === 'acquire') {
  const branch = args[2];
  const base = args[args.indexOf('--from') + 1];
  for (const block of git('worktree', 'list', '--porcelain').stdout.split('\\n\\n')) {
    const lines = block.split('\\n');
    if (lines.includes('branch refs/heads/' + branch)) emit({ state: 'ok', result: { path: lines[0].slice('worktree '.length), branch, reused: true } });
  }
  const path = join(process.env.FAKE_GK_WORKTREES, branch.replaceAll('/', '-'));
  const exists = git('rev-parse', '-q', '--verify', 'refs/heads/' + branch).status === 0;
  const added = exists ? git('worktree', 'add', path, branch) : git('worktree', 'add', '-b', branch, path, base);
  if (added.status !== 0) error('acquire', added.stderr);
  emit({ state: 'ok', result: { path, branch } });
}
if (args[0] === 'commit') {
  const message = args[args.indexOf('-m') + 1];
  const files = args.slice(args.indexOf('--') + 1);
  const changes = git('status', '--porcelain=v1', '-z', '--untracked-files=all').stdout.split('\\0').map((entry) => entry.slice(3));
  const missing = files.find((file) => !changes.includes(file));
  if (missing) error('commit', 'commit plan: file "' + missing + '" has no working-tree change');
  const present = files.filter((file) => existsSync(file));
  const added = present.length ? git('add', '--', ...present) : { status: 0 };
  if (added.status !== 0) error('commit', added.stderr);
  const made = git('commit', '-q', '-m', message, '--', ...files);
  if (made.status !== 0) error('commit', made.stderr + made.stdout);
  emit({ state: 'ok', result: { commits: [{ message, files }] } });
}
if (args[0] === 'merge') {
  const branch = args[1];
  if (process.env.FAKE_GK_PRECHECK && git('merge-tree', '--write-tree', 'HEAD', branch).status !== 0) error('conflict', 'merge not started, HEAD unchanged: precheck found a conflict merging ' + branch);
  const merged = git('merge', '--no-ff', '--no-commit', branch);
  if (merged.status !== 0) {
    if (mergeHead()) emit({ state: 'paused', error: { code: 'conflict', message: merged.stdout + merged.stderr } }, 3);
    error('merge_failed', merged.stderr);
  }
  emit({ state: 'ok', result: { merged: branch } });
}
if (args[0] === 'abort') {
  if (!mergeHead()) error('in-progress-op', 'no rebase/merge/cherry-pick in progress');
  const aborted = git('merge', '--abort');
  if (aborted.status !== 0) error('abort', aborted.stderr);
  // The real git-kit prints nothing when abort succeeds.
  process.exit(0);
}
error('unsupported', argv.join(' '), 2);
`;

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + result.stderr);
  return result.stdout.trim();
}

function envelope({ lanes = true, aVerify = ['test -f src/a.txt'] } = {}) {
  return {
    schema_version: 1, status: 'complete', executable: true, goal: 'Ship lanes',
    requirements: [{ id: 'R1', text: 'Lanes', priority: 'must' }], assumptions: [],
    decision: { selected: 'Lanes', alternatives: [] },
    tasks: [
      { id: 'P', title: 'Prepare', depends_on: [], requirement_refs: ['R1'], expected_files: ['src/p.txt'], done_criteria: ['P exists'], verify_commands: ['test -f src/p.txt'] },
      { id: 'A', title: 'Lane A', depends_on: ['P'], requirement_refs: ['R1'], expected_files: ['src/a.txt'], done_criteria: ['A exists'], verify_commands: aVerify },
      { id: 'B', title: 'Lane B', depends_on: ['P'], requirement_refs: ['R1'], expected_files: ['src/b.txt'], done_criteria: ['B exists'], verify_commands: ['test -f src/b.txt'] },
    ],
    steps: [['P'], ['A', 'B']], validation: { commands: ['true'], requirement_refs: ['R1'] },
    ...(lanes ? { execution: { lanes: true } } : {}),
    disagreements: [], unresolved_questions: [], provenance: {},
  };
}

function setup(plan = envelope()) {
  const aux = realpathSync(mkdtempSync(join(tmpdir(), 'xb-lanes-aux-')));
  const cwd = join(aux, 'repo');
  mkdirSync(join(cwd, 'src'), { recursive: true });
  git(cwd, 'init', '-q');
  git(cwd, 'config', 'user.email', 'l@example.com');
  git(cwd, 'config', 'user.name', 'l');
  writeFileSync(join(cwd, 'README.md'), '# fixture\n');
  git(cwd, 'add', 'README.md');
  git(cwd, 'commit', '-qm', 'fixture');
  const dir = join(cwd, '.xm', 'plan', RUN);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'envelope.json'), JSON.stringify(plan));
  writeFileSync(join(aux, 'fake-gk.mjs'), FAKE_GK);
  mkdirSync(join(aux, 'worktrees'));
  return { cwd, aux, env: { X_BUILD_GK_ARGV: JSON.stringify(['node', join(aux, 'fake-gk.mjs')]), FAKE_GK_WORKTREES: join(aux, 'worktrees'), FAKE_GK_LOG: join(aux, 'gk.log') } };
}

function cli(ctx, args, env = {}) {
  const result = spawnSync('node', [CLI, ...args], {
    cwd: ctx.cwd, encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, XM_ROOT: join(ctx.cwd, '.xm'), X_BUILD_ROOT: undefined, XKIT_SERVER: undefined, ...ctx.env, ...env },
  });
  return { code: result.status ?? 1, stdout: result.stdout || '', stderr: result.stderr || '' };
}
const progress = (ctx, sub, task, env) => cli(ctx, ['progress', sub, '--plan', RUN, ...(task ? ['--task', task] : []), '--json'], env);
// The same call without waiting for it, so that another command can run meanwhile.
function progressAsync(ctx, sub, task, env = {}) {
  const child = spawn('node', [CLI, 'progress', sub, '--plan', RUN, '--task', task, '--json'], {
    cwd: ctx.cwd, env: { ...process.env, XM_ROOT: join(ctx.cwd, '.xm'), X_BUILD_ROOT: undefined, XKIT_SERVER: undefined, ...ctx.env, HOLD_DIR: ctx.aux, ...env },
  });
  const result = { stdout: '', stderr: '' };
  child.stdout.on('data', (data) => { result.stdout += data; });
  child.stderr.on('data', (data) => { result.stderr += data; });
  return new Promise((done) => child.on('close', (code) => done({ code, ...result })));
}
async function held(ctx) {
  for (let i = 0; i < 1000; i++) {
    if (existsSync(join(ctx.aux, 'held'))) return;
    await sleep(20);
  }
  throw new Error('the command that had to wait never ran');
}
// Watches from before the starts run. A start that waits creates and removes its file in every
// round, so a file with three events belongs to a start that saw the merge and went on waiting.
function watchStarts(ctx) {
  const events = new Map();
  const watcher = watch(join(ctx.cwd, '.xm', 'plan', RUN), (type, name) => {
    if (type === 'rename' && /^start-\d+\.lock$/.test(name)) events.set(name, (events.get(name) ?? 0) + 1);
  });
  return async (count) => {
    const waiting = () => [...events.values()].filter((seen) => seen >= 3).length;
    for (let i = 0; i < 1000 && waiting() < count; i++) await sleep(10);
    watcher.close();
    expect(waiting()).toBe(count);
  };
}
const release = (ctx) => writeFileSync(join(ctx.aux, 'go'), '');
const json = (result) => JSON.parse(result.stdout);
const progressFile = (ctx) => JSON.parse(readFileSync(join(ctx.cwd, '.xm', 'plan', RUN, 'progress.json'), 'utf8'));
const statuses = (ctx) => Object.fromEntries(json(progress(ctx, 'show')).tasks.map((t) => [t.id, t.status]));
const gkCalls = (ctx) => (existsSync(ctx.env.FAKE_GK_LOG) ? readFileSync(ctx.env.FAKE_GK_LOG, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const hasMergeHead = (cwd) => spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd }).status === 0;
const cleanup = (ctx) => rmSync(ctx.aux, { recursive: true, force: true });

// Step 1 done and committed in the root, so lanes can branch from HEAD.
function finishP(ctx) {
  expect(progress(ctx, 'start', 'P').code).toBe(0);
  writeFileSync(join(ctx.cwd, 'src', 'p.txt'), 'p\n');
  const verified = progress(ctx, 'verify', 'P');
  expect(verified.code, verified.stderr + verified.stdout).toBe(0);
  git(ctx.cwd, 'add', 'src/p.txt');
  git(ctx.cwd, 'commit', '-qm', 'P');
}

function startLane(ctx, id) {
  const started = progress(ctx, 'start', id);
  expect(started.code, started.stderr + started.stdout).toBe(0);
  return json(started).lane_path;
}

function laneVerified(ctx, id, content = id + '\n') {
  const path = startLane(ctx, id);
  writeFileSync(join(path, 'src', id.toLowerCase() + '.txt'), content);
  const verified = progress(ctx, 'verify', id);
  expect(verified.code, verified.stderr + verified.stdout).toBe(0);
  expect(json(verified).status).toBe('lane_verified');
  return path;
}

describe('xm build progress lanes', () => {
  test('a lane branches from the root HEAD of its start and keeps that base', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const head = git(ctx.cwd, 'rev-parse', 'HEAD');
      const started = progress(ctx, 'start', 'A');
      expect(started.code, started.stderr).toBe(0);
      const a = json(started);
      expect(a).toMatchObject({ status: 'started', task: 'A', lane_branch: 'xm-lane/' + RUN + '/A', base: head });
      expect(existsSync(join(a.lane_path, 'src', 'p.txt'))).toBe(true);
      // The root moves on before B starts, as it does when another lane is merged.
      writeFileSync(join(ctx.cwd, 'NOTES.md'), 'n\n');
      git(ctx.cwd, 'add', 'NOTES.md');
      git(ctx.cwd, 'commit', '-qm', 'notes');
      const b = json(progress(ctx, 'start', 'B'));
      const moved = git(ctx.cwd, 'rev-parse', 'HEAD');
      expect(b.base).toBe(moved);
      expect(git(b.lane_path, 'rev-parse', 'HEAD')).toBe(moved);
      const data = progressFile(ctx);
      expect(data.tasks.A.lane).toEqual({ branch: 'xm-lane/' + RUN + '/A', path: a.lane_path, base: head });
      expect(data.tasks.A.baseline_head).toBe(head);
      // Starting again reuses the lane and keeps the first baseline.
      writeFileSync(join(a.lane_path, 'src', 'a.txt'), 'a\n');
      const again = json(progress(ctx, 'start', 'A'));
      expect(again.lane_path).toBe(a.lane_path);
      expect(again.base).toBe(head);
      expect(progressFile(ctx).tasks.A.baseline_files['src/a.txt']).toBeNull();
      expect(statuses(ctx)).toEqual({ P: 'verified', A: 'in_progress', B: 'in_progress' });
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('start refuses an unverified earlier step, a dirty root, and a tracked .xm', () => {
    const ctx = setup();
    try {
      const early = progress(ctx, 'start', 'A');
      expect(early.code).toBe(1);
      expect(early.stderr).toContain('P of an earlier step is not verified');
      finishP(ctx);
      writeFileSync(join(ctx.cwd, 'README.md'), 'changed\n');
      const dirty = progress(ctx, 'start', 'A');
      expect(dirty.code).toBe(1);
      expect(dirty.stderr).toContain('uncommitted changes to README.md');
      git(ctx.cwd, 'checkout', '--', 'README.md');
      git(ctx.cwd, 'add', '-f', '.xm/plan/' + RUN + '/envelope.json');
      git(ctx.cwd, 'commit', '-qm', 'track xm');
      const tracked = progress(ctx, 'start', 'A');
      expect(tracked.code).toBe(1);
      expect(tracked.stderr).toContain('.xm/ is tracked by git');
      expect(gkCalls(ctx)).toEqual([]);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('verify in the lane gives lane_verified and runs the command in the lane', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const path = startLane(ctx, 'A');
      // The root has no src/a.txt, so the command passes only when it runs in the lane.
      writeFileSync(join(path, 'src', 'a.txt'), 'a\n');
      const verified = progress(ctx, 'verify', 'A');
      expect(verified.code, verified.stderr).toBe(0);
      expect(json(verified)).toMatchObject({ status: 'lane_verified', lane_path: path });
      expect(statuses(ctx).A).toBe('lane_verified');
      expect(readFileSync(join(ctx.cwd, '.xm', 'plan', RUN, 'tasks.md'), 'utf8')).toContain('- [ ] A Lane A  [R1]  (lane_verified)');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('merging lane A then lane B verifies both and removes the lanes', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const pathA = laneVerified(ctx, 'A');
      const pathB = laneVerified(ctx, 'B');
      const mergedA = progress(ctx, 'merge', 'A');
      expect(mergedA.code, mergedA.stderr + mergedA.stdout).toBe(0);
      expect(json(mergedA)).toMatchObject({ status: 'verified', task: 'A', lane_merged: 'xm-lane/' + RUN + '/A' });
      const mergedB = progress(ctx, 'merge', 'B');
      expect(mergedB.code, mergedB.stderr + mergedB.stdout).toBe(0);
      expect(json(mergedB)).toMatchObject({ status: 'verified', task: 'B' });
      expect(statuses(ctx)).toEqual({ P: 'verified', A: 'verified', B: 'verified' });
      expect(readFileSync(join(ctx.cwd, 'src', 'a.txt'), 'utf8')).toBe('A\n');
      expect(readFileSync(join(ctx.cwd, 'src', 'b.txt'), 'utf8')).toBe('B\n');
      expect(existsSync(pathA) || existsSync(pathB)).toBe(false);
      expect(git(ctx.cwd, 'branch', '--list', 'xm-lane/*')).toBe('');
      expect(git(ctx.cwd, 'status', '--porcelain', '--untracked-files=no')).toBe('');
      expect(existsSync(join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock'))).toBe(false);
      const record = progressFile(ctx).tasks.A;
      expect(record.lane.merged_at).toBeString();
      expect(record.verified_files['src/a.txt']).toBeString();
      expect(gkCalls(ctx).find((call) => call[0] === 'commit')).toEqual(['commit', '-m', 'chore(lane): Lane A (A)', '--', 'src/a.txt']);
      // A merged lane task is a root task: starting it again acquires no lane.
      const acquires = gkCalls(ctx).filter((call) => call[0] === 'worktree').length;
      const restarted = progress(ctx, 'start', 'A');
      expect(restarted.code, restarted.stderr).toBe(0);
      expect(json(restarted).lane_path).toBeUndefined();
      expect(gkCalls(ctx).filter((call) => call[0] === 'worktree').length).toBe(acquires);
      expect(progressFile(ctx).tasks.A.lane.merged_at).toBe(record.lane.merged_at);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a lane that changes or commits a file outside its list is refused', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const path = laneVerified(ctx, 'A');
      writeFileSync(join(path, 'src', 'extra.txt'), 'x\n');
      const uncommitted = progress(ctx, 'merge', 'A');
      expect(uncommitted.code).toBe(1);
      expect(uncommitted.stderr).toContain('outside its expected_files: src/extra.txt');
      rmSync(join(path, 'src', 'extra.txt'));
      writeFileSync(join(path, 'README.md'), 'lane\n');
      git(path, 'commit', '-qam', 'stray');
      const committed = progress(ctx, 'merge', 'A');
      expect(committed.code).toBe(1);
      expect(committed.stderr).toContain('outside its expected_files: README.md');
      expect(statuses(ctx).A).toBe('lane_verified');
      expect(gkCalls(ctx).some((call) => call[0] === 'merge')).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a lane that commits a rename of a file outside its list is refused by its old name', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const path = startLane(ctx, 'A');
      git(path, 'mv', 'README.md', 'src/a.txt');
      git(path, 'commit', '-qm', 'move');
      const moved = progress(ctx, 'verify', 'A');
      expect(moved.code).toBe(1);
      expect(moved.stderr).toContain('outside its expected_files: README.md;');
      git(path, 'checkout', 'HEAD~1', '--', 'README.md');
      git(path, 'commit', '-qm', 'restore');
      expect(json(progress(ctx, 'verify', 'A')).status).toBe('lane_verified');
      expect(json(progress(ctx, 'merge', 'A')).status).toBe('verified');
      expect(existsSync(join(ctx.cwd, 'README.md'))).toBe(true);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  for (const [name, move] of [
    ['staged', (path) => git(path, 'mv', 'README.md', 'src/a.txt')],
    ['marked with git add -N', (path) => { renameSync(join(path, 'README.md'), join(path, 'src', 'a.txt')); git(path, 'add', '-N', 'src/a.txt'); }],
  ]) {
    test('a rename ' + name + ' merges when both names are in the list', () => {
      const plan = envelope();
      plan.tasks.find((task) => task.id === 'A').expected_files.push('README.md');
      const ctx = setup(plan);
      try {
        finishP(ctx);
        move(startLane(ctx, 'A'));
        const verified = progress(ctx, 'verify', 'A');
        expect(verified.code, verified.stderr).toBe(0);
        const merged = progress(ctx, 'merge', 'A');
        expect(merged.code, merged.stderr).toBe(0);
        expect(existsSync(join(ctx.cwd, 'README.md'))).toBe(false);
        expect(readFileSync(join(ctx.cwd, 'src', 'a.txt'), 'utf8')).toBe('# fixture\n');
      } finally { cleanup(ctx); }
    }, TIMEOUT);
  }

  test('a staged rename merges when git -c status.renames=true started the command', () => {
    const plan = envelope();
    plan.tasks.find((task) => task.id === 'A').expected_files.push('README.md');
    const ctx = setup(plan);
    try {
      finishP(ctx);
      git(startLane(ctx, 'A'), 'mv', 'README.md', 'src/a.txt');
      const inherited = { GIT_CONFIG_PARAMETERS: "'status.renames'='true'" };
      expect(progress(ctx, 'verify', 'A', inherited).code).toBe(0);
      const merged = progress(ctx, 'merge', 'A', inherited);
      expect(merged.code, merged.stderr).toBe(0);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a conflicting lane gives merge_conflict, restores the root, and recovers; the other lane still merges', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const pathA = laneVerified(ctx, 'A');
      laneVerified(ctx, 'B');
      writeFileSync(join(ctx.cwd, 'src', 'a.txt'), 'root\n');
      git(ctx.cwd, 'add', 'src/a.txt');
      git(ctx.cwd, 'commit', '-qm', 'root a');
      const head = git(ctx.cwd, 'rev-parse', 'HEAD');
      const conflict = progress(ctx, 'merge', 'A');
      expect(conflict.code).toBe(2);
      expect(json(conflict)).toMatchObject({ status: 'merge_conflict', task: 'A', lane_path: pathA });
      expect(hasMergeHead(ctx.cwd)).toBe(false);
      expect(git(ctx.cwd, 'rev-parse', 'HEAD')).toBe(head);
      expect(gkCalls(ctx).some((call) => call[0] === 'abort')).toBe(true);
      expect(statuses(ctx).A).toBe('merge_conflict');
      const mergedB = progress(ctx, 'merge', 'B');
      expect(mergedB.code, mergedB.stderr + mergedB.stdout).toBe(0);
      // Recovery as printed: merge the root branch in the lane, resolve, verify, merge.
      const branch = git(ctx.cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
      spawnSync('git', ['merge', branch], { cwd: pathA });
      writeFileSync(join(pathA, 'src', 'a.txt'), 'resolved\n');
      git(pathA, 'add', 'src/a.txt');
      git(pathA, 'commit', '-qm', 'resolve', '--no-edit');
      expect(json(progress(ctx, 'verify', 'A')).status).toBe('lane_verified');
      const mergedA = progress(ctx, 'merge', 'A');
      expect(mergedA.code, mergedA.stderr + mergedA.stdout).toBe(0);
      expect(statuses(ctx)).toEqual({ P: 'verified', A: 'verified', B: 'verified' });
      expect(readFileSync(join(ctx.cwd, 'src', 'a.txt'), 'utf8')).toBe('resolved\n');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a conflict found by the git-kit precheck gives merge_conflict without an abort', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      writeFileSync(join(ctx.cwd, 'src', 'a.txt'), 'root\n');
      git(ctx.cwd, 'add', 'src/a.txt');
      git(ctx.cwd, 'commit', '-qm', 'root a');
      const conflict = progress(ctx, 'merge', 'A', { FAKE_GK_PRECHECK: '1' });
      expect(conflict.code).toBe(2);
      expect(json(conflict).status).toBe('merge_conflict');
      expect(gkCalls(ctx).some((call) => call[0] === 'abort')).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a verify command that fails after the merge aborts it and keeps lane_verified', () => {
    const ctx = setup(envelope({ aVerify: ['test -f src/a.txt && test ! -f src/block'] }));
    try {
      finishP(ctx);
      const path = laneVerified(ctx, 'A');
      writeFileSync(join(ctx.cwd, 'src', 'block'), 'x\n');
      const head = git(ctx.cwd, 'rev-parse', 'HEAD');
      const failed = progress(ctx, 'merge', 'A');
      expect(failed.code).toBe(2);
      expect(json(failed)).toMatchObject({ status: 'failed', failed_command: 'test -f src/a.txt && test ! -f src/block', phase: 'merge', state: 'lane_verified' });
      expect(hasMergeHead(ctx.cwd)).toBe(false);
      expect(git(ctx.cwd, 'rev-parse', 'HEAD')).toBe(head);
      expect(existsSync(join(ctx.cwd, 'src', 'a.txt'))).toBe(false);
      expect(existsSync(path)).toBe(true);
      expect(statuses(ctx).A).toBe('lane_verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('the merge lock is held while the commands run again in the root', () => {
    const lock = '.xm/plan/' + RUN + '/merge.lock';
    const ctx = setup(envelope({ aVerify: ['test ! -d .xm || { sleep 0.3; test -f ' + lock + '; }'] }));
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      writeFileSync(join(ctx.cwd, 'note.txt'), 'n\n');
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(existsSync(join(ctx.cwd, lock))).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a merge in progress in the root is refused and not aborted', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      git(ctx.cwd, 'checkout', '-qb', 'side');
      writeFileSync(join(ctx.cwd, 'SIDE.md'), 's\n');
      git(ctx.cwd, 'add', 'SIDE.md');
      git(ctx.cwd, 'commit', '-qm', 'side');
      git(ctx.cwd, 'checkout', '-q', '-');
      git(ctx.cwd, 'merge', '--no-ff', '--no-commit', 'side');
      expect(hasMergeHead(ctx.cwd)).toBe(true);
      const refused = progress(ctx, 'merge', 'A');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('merge in progress (MERGE_HEAD)');
      expect(refused.stderr).toContain('git-kit abort');
      expect(hasMergeHead(ctx.cwd)).toBe(true);
      expect(gkCalls(ctx).some((call) => call[0] === 'abort' || call[0] === 'merge')).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a merge lock held by a live pid is refused, and one of a dead pid is taken over', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const lock = join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock');
      writeFileSync(lock, String(process.pid));
      const refused = progress(ctx, 'merge', 'A');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('pid ' + process.pid);
      expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
      const dead = spawnSync('true').pid;
      writeFileSync(lock, String(dead));
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(existsSync(lock)).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a refused merge releases the lock', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const path = laneVerified(ctx, 'A');
      writeFileSync(join(path, 'src', 'extra.txt'), 'x\n');
      expect(progress(ctx, 'merge', 'A').code).toBe(1);
      expect(existsSync(join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock'))).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('text output names the lane, the next command, and the recovery steps', () => {
    const plan = envelope();
    plan.tasks[1].title = 'A lane task whose title is far longer than a commit header can hold in git-kit';
    const ctx = setup(plan);
    const text = (sub, task) => cli(ctx, ['progress', sub, '--plan', RUN, '--task', task]);
    try {
      finishP(ctx);
      const started = text('start', 'A');
      expect(started.code, started.stderr).toBe(0);
      const path = progressFile(ctx).tasks.A.lane.path;
      expect(started.stdout).toContain('in lane ' + path);
      expect(started.stdout).toContain('xm build progress merge --plan ' + RUN + ' --task A');
      writeFileSync(join(path, 'src', 'a.txt'), 'a\n');
      const verified = text('verify', 'A');
      expect(verified.code, verified.stderr).toBe(0);
      expect(verified.stdout).toContain('Lane verified A');
      writeFileSync(join(ctx.cwd, 'src', 'a.txt'), 'root\n');
      git(ctx.cwd, 'add', 'src/a.txt');
      git(ctx.cwd, 'commit', '-qm', 'root a');
      const conflict = text('merge', 'A');
      expect(conflict.code).toBe(2);
      expect(conflict.stderr).toContain('conflicts');
      expect(conflict.stderr).toContain('1. git -C ' + path + ' merge ');
      expect(conflict.stderr).toContain('2. xm build progress verify --plan ' + RUN + ' --task A');
      const message = gkCalls(ctx).find((call) => call[0] === 'commit')[2];
      expect(message.length).toBeLessThanOrEqual(72);
      expect(message).toStartWith('chore(lane): A lane task');
      expect(message).toEndWith('... (A)');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a plan without lanes runs every task in the root as before', () => {
    const ctx = setup(envelope({ lanes: false }));
    try {
      finishP(ctx);
      const started = progress(ctx, 'start', 'A');
      expect(started.code).toBe(0);
      expect(json(started).lane_path).toBeUndefined();
      writeFileSync(join(ctx.cwd, 'src', 'a.txt'), 'a\n');
      expect(json(progress(ctx, 'verify', 'A')).status).toBe('verified');
      const merge = progress(ctx, 'merge', 'B');
      expect(merge.code).toBe(1);
      expect(merge.stderr).toContain('is not a lane task');
      expect(gkCalls(ctx)).toEqual([]);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  // The CLI runs in node, because Bun does not enforce maxBuffer.
  const MIB = 1024 * 1024;
  function addManyFiles(ctx) {
    const script = `
      import { mkdirSync, writeFileSync } from 'node:fs';
      for (const dir of ['data', 'd'.repeat(200), 'e'.repeat(200), 'f'.repeat(200)]) { mkdirSync(dir); process.chdir(dir); }
      for (let i = 0; i < 1300; i++) writeFileSync('s'.repeat(200) + i, '');`;
    const made = spawnSync('node', ['--input-type=module', '-e', script], { cwd: ctx.cwd, encoding: 'utf8' });
    expect(made.status, made.stderr).toBe(0);
    expect(git(ctx.cwd, 'ls-files', '-z', '--others', '--', 'data').length).toBeGreaterThan(MIB);
  }

  test('a lane starts and merges beside more than 1 MiB of untracked file names', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      addManyFiles(ctx);
      laneVerified(ctx, 'A');
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr).toBe(0);
      expect(json(merged).status).toBe('verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a root commit with more than 1 MiB of file names updates the lane without a conflict', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const path = startLane(ctx, 'A');
      addManyFiles(ctx);
      git(ctx.cwd, 'add', 'data');
      git(ctx.cwd, 'commit', '-qm', 'data');
      writeFileSync(join(path, 'src', 'a.txt'), 'a\n');
      const verified = progress(ctx, 'verify', 'A');
      expect(verified.code, verified.stderr).toBe(0);
      expect(json(verified).status).toBe('lane_verified');
      expect(hasMergeHead(path)).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a passing commit hook that prints more than 1 MiB does not abort the merge', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const path = laneVerified(ctx, 'A');
      git(path, 'add', 'src/a.txt');
      git(path, 'commit', '-qm', 'a');
      const hook = join(ctx.cwd, '.git', 'hooks', 'pre-commit');
      mkdirSync(join(ctx.cwd, '.git', 'hooks'), { recursive: true });
      writeFileSync(hook, '#!/bin/sh\nyes checked | head -c ' + (MIB + 200_000) + '\n');
      chmodSync(hook, 0o755);
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr.slice(0, 300)).toBe(0);
      expect(json(merged).status).toBe('verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);
});

describe('xm build progress lanes: review fixes', () => {
  test('a lane whose command fails in the lane exits 2, goes back to in_progress, and cannot merge', () => {
    const ctx = setup(envelope({ aVerify: ['test -f src/a.txt', 'grep -q ready src/a.txt'] }));
    try {
      finishP(ctx);
      const path = startLane(ctx, 'A');
      writeFileSync(join(path, 'src', 'a.txt'), 'draft\n');
      const failed = progress(ctx, 'verify', 'A');
      expect(failed.code).toBe(2);
      expect(json(failed)).toMatchObject({ status: 'failed', failed_command: 'grep -q ready src/a.txt', lane_path: path });
      expect(progressFile(ctx).tasks.A.state).toBe('in_progress');
      const refused = progress(ctx, 'merge', 'A');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('not lane_verified');
      writeFileSync(join(path, 'src', 'a.txt'), 'ready\n');
      expect(json(progress(ctx, 'verify', 'A')).status).toBe('lane_verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a merge committed by a run that stopped before recording it is recorded on the next merge', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const path = laneVerified(ctx, 'A');
      // What a run killed between the merge commit and the progress write leaves behind.
      git(path, 'add', 'src/a.txt');
      git(path, 'commit', '-qm', 'chore(lane): Lane A (A)');
      git(ctx.cwd, 'merge', '--no-ff', '--no-edit', 'xm-lane/' + RUN + '/A');
      const head = git(ctx.cwd, 'rev-parse', 'HEAD');
      expect(progressFile(ctx).tasks.A.state).toBe('lane_verified');
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(json(merged)).toMatchObject({ status: 'verified', task: 'A', recovered: true, merge_commit: head });
      expect(git(ctx.cwd, 'rev-parse', 'HEAD')).toBe(head);
      expect(existsSync(path)).toBe(false);
      expect(progressFile(ctx).tasks.A.lane.merged_at).toBeTruthy();
      expect(gkCalls(ctx).some((call) => call[0] === 'merge')).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  function ignoredLane(aVerify) {
    const plan = envelope({ aVerify });
    plan.tasks[1].expected_files = ['src/a.txt', 'src/gen.json'];
    const ctx = setup(plan);
    writeFileSync(join(ctx.cwd, '.gitignore'), '.xm/\nsrc/gen.json\n');
    git(ctx.cwd, 'add', '.gitignore');
    git(ctx.cwd, 'commit', '-qm', 'ignore');
    finishP(ctx);
    const path = startLane(ctx, 'A');
    writeFileSync(join(path, 'src', 'a.txt'), 'a\n');
    return { ctx, path, generated: join(path, 'src', 'gen.json') };
  }

  test('verify refuses a lane whose expected file is ignored by git, and the named command gets it merged', () => {
    const { ctx, path, generated } = ignoredLane(['test -f src/gen.json']);
    try {
      writeFileSync(generated, '{}\n');
      const refused = progress(ctx, 'verify', 'A');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('src/gen.json');
      expect(progressFile(ctx).tasks.A.state).toBe('in_progress');
      expect(refused.stderr).toContain("git -C '" + path + "' --literal-pathspecs add -f -- 'src/gen.json'");
      git(path, 'add', '-f', '--', 'src/gen.json');
      expect(progress(ctx, 'verify', 'A').code).toBe(0);
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(readFileSync(join(ctx.cwd, 'src', 'gen.json'), 'utf8')).toBe('{}\n');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('the named command adds only the listed file and runs nothing from its name', () => {
    const plan = envelope();
    const names = ["src/it's $(touch${IFS}PWNED) [ab].json", 'src/a.txt'];
    plan.tasks[1].expected_files = names;
    const ctx = setup(plan);
    try {
      writeFileSync(join(ctx.cwd, '.gitignore'), '.xm/\n*.json\n');
      git(ctx.cwd, 'add', '.gitignore');
      git(ctx.cwd, 'commit', '-qm', 'ignore');
      finishP(ctx);
      const path = startLane(ctx, 'A');
      for (const name of [...names, names[0].replace('[ab]', 'a')]) writeFileSync(join(path, name), 'a\n');
      const refused = progress(ctx, 'verify', 'A');
      expect(refused.code).toBe(1);
      const command = refused.stderr.match(/run `(git -C .*?)`;/s)[1];
      const ran = spawnSync('/bin/sh', ['-c', command], { cwd: ctx.aux, encoding: 'utf8' });
      expect(ran.status, ran.stderr).toBe(0);
      expect(existsSync(join(ctx.aux, 'PWNED'))).toBe(false);
      expect(git(path, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean)).toEqual([names[0]]);
      expect(progress(ctx, 'verify', 'A').code).toBe(0);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('merge keeps a lane whose verify command generated an ignored expected file', () => {
    const { ctx, generated } = ignoredLane(['echo {} > src/gen.json']);
    try {
      expect(progress(ctx, 'verify', 'A').code).toBe(0);
      const head = git(ctx.cwd, 'rev-parse', 'HEAD');
      const refused = progress(ctx, 'merge', 'A');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('src/gen.json');
      expect(existsSync(generated)).toBe(true);
      expect(git(ctx.cwd, 'rev-parse', 'HEAD')).toBe(head);
      expect(progressFile(ctx).tasks.A.state).toBe('lane_verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a merge that was committed but not recorded keeps a lane with an ignored expected file', () => {
    const { ctx, path, generated } = ignoredLane(['echo {} > src/gen.json']);
    try {
      expect(progress(ctx, 'verify', 'A').code).toBe(0);
      git(path, 'add', 'src/a.txt');
      git(path, 'commit', '-qm', 'chore(lane): Lane A (A)');
      git(ctx.cwd, 'merge', '--no-ff', '--no-edit', 'xm-lane/' + RUN + '/A');
      const refused = progress(ctx, 'merge', 'A');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('src/gen.json');
      expect(existsSync(generated)).toBe(true);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a task started in the root before the plan turned lanes on stays a root task', () => {
    const ctx = setup(envelope({ lanes: false }));
    try {
      finishP(ctx);
      expect(progress(ctx, 'start', 'A').code).toBe(0);
      writeFileSync(join(ctx.cwd, '.xm', 'plan', RUN, 'envelope.json'), JSON.stringify(envelope()));
      writeFileSync(join(ctx.cwd, 'src', 'a.txt'), 'a\n');
      const verified = progress(ctx, 'verify', 'A');
      expect(verified.code, verified.stderr + verified.stdout).toBe(0);
      expect(json(verified).status).toBe('verified');
      const refused = progress(ctx, 'merge', 'A');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toMatch(/lane of A was merged|started in the repository root/);
      expect(progressFile(ctx).tasks.A.lane).toBeUndefined();
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a lane start that fails to create the worktree stores no record', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const failed = progress(ctx, 'start', 'A', { X_BUILD_GK_ARGV: JSON.stringify(['node', '-e', 'process.exit(1)']) });
      expect(failed.code).toBe(1);
      expect(progressFile(ctx).tasks.A).toBeUndefined();
      writeFileSync(join(ctx.cwd, 'NOTES.md'), 'n\n');
      git(ctx.cwd, 'add', 'NOTES.md');
      git(ctx.cwd, 'commit', '-qm', 'notes');
      const head = git(ctx.cwd, 'rev-parse', 'HEAD');
      const started = json(progress(ctx, 'start', 'A'));
      expect(started.base).toBe(head);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a stale merge lock is not taken over while another merge holds the takeover file', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const lock = join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock');
      writeFileSync(lock, String(spawnSync('true').pid));
      writeFileSync(lock + '.takeover', String(process.pid));
      const refused = progress(ctx, 'merge', 'A');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('is replacing the stale lock');
      expect(existsSync(lock)).toBe(true);
      rmSync(lock + '.takeover');
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(existsSync(lock)).toBe(false);
      expect(existsSync(lock + '.takeover')).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);
});

// A and C list the same file without a dependency, D codes against the contract of B, E needs
// the output of B, and N has no check of its own.
function dispatchPlan() {
  const plan = envelope();
  const task = (id, files, extra = {}) => ({ id, title: id, depends_on: [], requirement_refs: ['R1'], expected_files: files, done_criteria: ['done'], verify_commands: ['true'], ...extra });
  plan.tasks = [
    task('A', ['src/a.txt']), task('B', ['src/b.txt']), task('C', ['src/a.txt', 'src/c.txt']),
    task('D', ['src/d.txt'], { depends_on: ['B'], contract_deps: ['B'], verify_commands: ['grep -q api src/b.txt'] }),
    task('E', ['src/e.txt'], { depends_on: ['B'] }), task('N', ['src/n.txt'], { depends_on: ['A'], verify_commands: undefined }),
  ];
  plan.steps = [['A', 'B'], ['C', 'D'], ['E'], ['N']];
  return plan;
}
const next = (ctx) => json(progress(ctx, 'next'));
function laneMerged(ctx, id, path, content) {
  writeFileSync(join(path, 'src', id.toLowerCase() + '.txt'), content);
  const verified = progress(ctx, 'verify', id);
  expect(verified.code, verified.stderr + verified.stdout).toBe(0);
  const merged = progress(ctx, 'merge', id);
  expect(merged.code, merged.stderr + merged.stdout).toBe(0);
}
function setupDispatch(plan) {
  const ctx = setup(plan);
  writeFileSync(join(ctx.cwd, 'src', 'keep.txt'), 'k\n');
  git(ctx.cwd, 'add', 'src/keep.txt');
  git(ctx.cwd, 'commit', '-qm', 'src');
  return ctx;
}

describe('xm build progress next', () => {
  test('releases a task when what it waits for is verified, not when a step ends', () => {
    const ctx = setupDispatch(dispatchPlan());
    try {
      expect(next(ctx)).toMatchObject({ start: ['A', 'B', 'D'], running: [], done: false });
      const paths = Object.fromEntries(['A', 'B', 'D'].map((id) => [id, startLane(ctx, id)]));
      expect(next(ctx)).toMatchObject({ start: [], running: ['A', 'B', 'D'] });
      const early = progress(ctx, 'start', 'C');
      expect(early.code).toBe(1);
      expect(early.stderr).toContain('A of an earlier step is not verified');
      // B is still running, and C starts from a root that holds the work of A.
      laneMerged(ctx, 'A', paths.A, 'a\n');
      expect(next(ctx).start).toEqual(['C']);
      const c = startLane(ctx, 'C');
      expect(readFileSync(join(c, 'src', 'a.txt'), 'utf8')).toBe('a\n');
      laneMerged(ctx, 'B', paths.B, 'api\n');
      expect(next(ctx).start).toEqual(['E']);
      laneMerged(ctx, 'D', paths.D, 'd\n');
      laneMerged(ctx, 'C', c, 'c\n');
      laneMerged(ctx, 'E', startLane(ctx, 'E'), 'e\n');
      // N has no check of its own, so it runs alone and in the root.
      expect(next(ctx).start).toEqual(['N']);
      expect(startLane(ctx, 'N')).toBeUndefined();
      writeFileSync(join(ctx.cwd, 'src', 'n.txt'), 'n\n');
      expect(json(progress(ctx, 'verify', 'N')).status).toBe('verified');
      expect(next(ctx)).toMatchObject({ start: [], running: [], done: true });
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a contract consumer is verified only with the merged work of its producer', () => {
    const ctx = setupDispatch(dispatchPlan());
    try {
      const b = startLane(ctx, 'B');
      const d = startLane(ctx, 'D');
      writeFileSync(join(d, 'src', 'd.txt'), 'd\n');
      const early = progress(ctx, 'verify', 'D');
      expect(early.code).toBe(1);
      expect(early.stderr).toContain('written against the contract of B, not verified yet');
      laneMerged(ctx, 'B', b, 'api\n');
      writeFileSync(join(d, 'src', 'stray.txt'), 'x\n');
      const stray = progress(ctx, 'verify', 'D');
      expect(stray.code).toBe(1);
      expect(stray.stderr).toContain('outside its expected_files: src/stray.txt');
      rmSync(join(d, 'src', 'stray.txt'));
      expect(json(progress(ctx, 'verify', 'D')).status).toBe('lane_verified');
      expect(readFileSync(join(d, 'src', 'b.txt'), 'utf8')).toBe('api\n');
      expect(json(progress(ctx, 'merge', 'D')).status).toBe('verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a producer change that conflicts with the consumer lane gives merge_conflict and a clean lane', () => {
    const ctx = setupDispatch(dispatchPlan());
    try {
      const b = startLane(ctx, 'B');
      const d = startLane(ctx, 'D');
      laneMerged(ctx, 'B', b, 'api\n');
      // Someone commits to the consumer's file in the root while its lane is open.
      writeFileSync(join(ctx.cwd, 'src', 'd.txt'), 'root\n');
      git(ctx.cwd, 'add', 'src/d.txt');
      git(ctx.cwd, 'commit', '-qm', 'root d');
      writeFileSync(join(d, 'src', 'd.txt'), 'lane\n');
      const conflict = progress(ctx, 'verify', 'D');
      expect(conflict.code).toBe(2);
      expect(json(conflict)).toMatchObject({ status: 'merge_conflict', task: 'D', lane_path: d });
      expect(hasMergeHead(d)).toBe(false);
      expect(readFileSync(join(d, 'src', 'd.txt'), 'utf8')).toBe('lane\n');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  // The root changes the last line of src/a.txt and the lane its first line, so the update merges
  // without a conflict.
  function laneBehindRoot(ctx) {
    const lines = Array.from({ length: 20 }, (_, i) => 'line ' + i);
    const write = (dir, content) => writeFileSync(join(dir, 'src', 'a.txt'), content.join('\n') + '\n');
    write(ctx.cwd, lines);
    writeFileSync(join(ctx.cwd, 'z.txt'), 'z0\n');
    git(ctx.cwd, 'add', 'src/a.txt', 'z.txt');
    git(ctx.cwd, 'commit', '-qm', 'base a');
    const lane = startLane(ctx, 'A');
    write(lane, ['lane', ...lines.slice(1)]);
    write(ctx.cwd, [...lines.slice(0, -1), 'root']);
    writeFileSync(join(ctx.cwd, 'z.txt'), 'z1\n');
    git(ctx.cwd, 'commit', '-qam', 'root moves');
    return lane;
  }

  function addHook(ctx, name, body) {
    const path = join(ctx.cwd, '.git', 'hooks', name);
    mkdirSync(join(ctx.cwd, '.git', 'hooks'), { recursive: true });
    writeFileSync(path, '#!/bin/sh\n' + body);
    chmodSync(path, 0o755);
    return path;
  }

  const inMerge = '[ -f "$(git rev-parse --git-path MERGE_HEAD)" ] || exit 0\n';
  for (const [name, hook, body] of [
    ['a pre-merge-commit hook', 'pre-merge-commit', ''],
    ['a commit-msg hook', 'commit-msg', inMerge],
  ]) {
    test(name + ' that rejects the update of a lane is no conflict, and verify works when it passes', () => {
      const ctx = setupDispatch(dispatchPlan());
      try {
        const lane = laneBehindRoot(ctx);
        const path = addHook(ctx, hook, body + 'echo "lint failed" >&2\nexit 1\n');
        const rejected = progress(ctx, 'verify', 'A');
        expect(rejected.code).toBe(1);
        expect(rejected.stdout).not.toContain('merge_conflict');
        expect(rejected.stderr).toContain('lint failed');
        expect(statuses(ctx).A).toBe('in_progress');
        expect(hasMergeHead(lane)).toBe(false);
        expect(git(lane, 'status', '--porcelain')).toBe('');
        rmSync(path);
        expect(json(progress(ctx, 'verify', 'A')).status).toBe('lane_verified');
        expect(progress(ctx, 'merge', 'A').code).toBe(0);
        expect(readFileSync(join(ctx.cwd, 'src', 'a.txt'), 'utf8')).toMatch(/^lane\n[\s\S]*\nroot\n$/);
      } finally { cleanup(ctx); }
    }, TIMEOUT);
  }

  for (const [name, body] of [['leaves unstaged', ''], ['stages', 'git add z.txt\n'], ['stages and then reverts in the working tree', 'git add z.txt\necho z1 > z.txt\n'], ['stages beside an unmerged entry of its own', 'git add z.txt\nh=$(git hash-object -w z.txt)\nprintf "0 $h\\tsrc/keep.txt\\n100644 $h 1\\tsrc/keep.txt\\n100644 $h 2\\tsrc/keep.txt\\n100644 $h 3\\tsrc/keep.txt\\n" | git update-index --index-info\n']]) {
    test('an edit that a rejecting hook ' + name + ' stays in the lane until the named command drops it', () => {
      const ctx = setupDispatch(dispatchPlan());
      try {
        const lane = laneBehindRoot(ctx);
        const path = addHook(ctx, 'pre-merge-commit', 'echo formatted >> z.txt\n' + body + 'echo "lint failed" >&2\nexit 1\n');
        const rejected = progress(ctx, 'verify', 'A');
        expect(rejected.code).toBe(1);
        expect(rejected.stderr).toContain('lint failed');
        expect(rejected.stderr).toMatch(/would be lost: .*z\.txt/);
        expect(hasMergeHead(lane)).toBe(true);
        expect(git(lane, 'diff', 'HEAD', '--', 'z.txt') + git(lane, 'diff', '--cached', '--', 'z.txt')).toContain('+formatted');
        rmSync(path);
        const again = progress(ctx, 'verify', 'A');
        expect(again.code).toBe(1);
        const command = "git -C '" + lane + "' reset --hard HEAD";
        for (const result of [rejected, again]) expect(result.stderr).toContain('`' + command + '`');
        expect(again.stderr).toContain('a merge is in progress');
        expect(spawnSync('/bin/sh', ['-c', command]).status).toBe(0);
        expect(json(progress(ctx, 'verify', 'A')).status).toBe('lane_verified');
      } finally { cleanup(ctx); }
    }, TIMEOUT);
  }

  test('a rejected update is undone when the lane branch sets its own merge strategy', () => {
    const ctx = setupDispatch(dispatchPlan());
    try {
      const lane = laneBehindRoot(ctx);
      git(lane, 'config', 'branch.' + git(lane, 'branch', '--show-current') + '.mergeOptions', '-s ours');
      addHook(ctx, 'pre-merge-commit', 'echo "lint failed" >&2\nexit 1\n');
      const rejected = progress(ctx, 'verify', 'A');
      expect(rejected.code).toBe(1);
      expect(rejected.stderr).toContain('The merge was undone');
      expect(hasMergeHead(lane)).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a conflict that rerere resolves in the index is still reported as merge_conflict', () => {
    const ctx = setupDispatch(dispatchPlan());
    try {
      const a = startLane(ctx, 'A');
      writeFileSync(join(ctx.cwd, 'src', 'a.txt'), 'root\n');
      git(ctx.cwd, 'add', 'src/a.txt');
      git(ctx.cwd, 'commit', '-qm', 'root a');
      writeFileSync(join(a, 'src', 'a.txt'), 'lane\n');
      git(a, 'add', 'src/a.txt');
      git(a, 'commit', '-qm', 'lane a');
      git(ctx.cwd, 'config', 'rerere.enabled', 'true');
      git(ctx.cwd, 'config', 'rerere.autoUpdate', 'true');
      const tip = git(a, 'rev-parse', 'HEAD');
      const branch = git(ctx.cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
      spawnSync('git', ['merge', branch], { cwd: a });
      writeFileSync(join(a, 'src', 'a.txt'), 'resolved\n');
      git(a, 'add', 'src/a.txt');
      git(a, 'commit', '-qm', 'resolve');
      git(a, 'reset', '-q', '--hard', tip);
      const conflict = progress(ctx, 'verify', 'A');
      expect(conflict.code).toBe(2);
      expect(json(conflict).status).toBe('merge_conflict');
      expect(git(a, 'status', '--porcelain')).toBe('');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('merge repeats the commands only when the root differs from what the lane was checked with', () => {
    const plan = dispatchPlan();
    const count = 'echo run >> "$RUNS"';
    for (const task of plan.tasks) if (['A', 'B'].includes(task.id)) task.verify_commands = [count];
    const ctx = setupDispatch(plan);
    const runs = join(ctx.aux, 'runs');
    ctx.env.RUNS = runs;
    const total = () => readFileSync(runs, 'utf8').trim().split('\n').length;
    try {
      const a = startLane(ctx, 'A');
      const b = startLane(ctx, 'B');
      writeFileSync(join(a, 'src', 'a.txt'), 'a\n');
      writeFileSync(join(b, 'src', 'b.txt'), 'api\n');
      expect(progress(ctx, 'verify', 'A').code).toBe(0);
      expect(progress(ctx, 'verify', 'B').code).toBe(0);
      expect(total()).toBe(2);
      expect(progress(ctx, 'merge', 'A').code).toBe(0);
      expect(total()).toBe(2);
      // The merge of A moved the root, so B was not checked with this tree.
      expect(progress(ctx, 'merge', 'B').code).toBe(0);
      expect(total()).toBe(3);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('verify refuses a lane with a file outside its list, so merge never skips a check of another tree', () => {
    const plan = dispatchPlan();
    plan.tasks.find((task) => task.id === 'A').verify_commands = ['test -f src/helper.txt'];
    const ctx = setupDispatch(plan);
    try {
      const a = startLane(ctx, 'A');
      writeFileSync(join(a, 'src', 'a.txt'), 'a\n');
      writeFileSync(join(a, 'src', 'helper.txt'), 'h\n');
      const stray = progress(ctx, 'verify', 'A');
      expect(stray.code).toBe(1);
      expect(stray.stderr).toContain('outside its expected_files: src/helper.txt');
      rmSync(join(a, 'src', 'helper.txt'));
      expect(progress(ctx, 'verify', 'A').code).toBe(2);
      expect(progress(ctx, 'merge', 'A').code).toBe(1);
      expect(statuses(ctx).A).toBe('in_progress');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('merge repeats the commands when only the mode of a checked file changed', () => {
    const plan = dispatchPlan();
    plan.tasks.find((task) => task.id === 'A').verify_commands = ['test -f src/a.txt && test ! -x src/a.txt'];
    const ctx = setupDispatch(plan);
    try {
      const a = startLane(ctx, 'A');
      writeFileSync(join(a, 'src', 'a.txt'), 'a\n');
      expect(progress(ctx, 'verify', 'A').code).toBe(0);
      chmodSync(join(a, 'src', 'a.txt'), 0o755);
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stdout).toBe(2);
      expect(existsSync(join(ctx.cwd, 'src', 'a.txt'))).toBe(false);
      expect(statuses(ctx).A).toBe('lane_verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a root task of a lanes plan cannot start before the tasks it waits for', () => {
    const plan = dispatchPlan();
    const n = plan.tasks.find((task) => task.id === 'N');
    n.depends_on = [];
    n.expected_files = ['src/a.txt'];
    const ctx = setupDispatch(plan);
    try {
      const early = progress(ctx, 'start', 'N');
      expect(early.code).toBe(1);
      expect(early.stderr).toContain('task N cannot start');
      expect(statuses(ctx).N).toBe('pending');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a lane does not start while a finished root task has a new file outside HEAD', () => {
    const ctx = setup();
    try {
      progress(ctx, 'start', 'P');
      writeFileSync(join(ctx.cwd, 'src', 'p.txt'), 'p\n');
      writeFileSync(join(ctx.cwd, 'notes.txt'), 'local\n');
      expect(progress(ctx, 'verify', 'P').code).toBe(0);
      const early = progress(ctx, 'start', 'A');
      expect(early.code).toBe(1);
      expect(early.stderr).toContain('src/p.txt');
      expect(early.stderr).not.toContain('notes.txt');
      git(ctx.cwd, 'add', 'src/p.txt');
      git(ctx.cwd, 'commit', '-qm', 'P');
      expect(existsSync(join(startLane(ctx, 'A'), 'src', 'p.txt'))).toBe(true);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('scheduling stays fast when every task names all earlier tasks as contract producers', () => {
    const script = `
      import { runsInLane, schedule } from ${JSON.stringify(join(import.meta.dirname, '..', 'x-build', 'lib', 'x-build', 'plan-schedule.mjs'))};
      const ids = Array.from({ length: 60 }, (_, i) => 'T' + i);
      const tasks = ids.map((id, i) => ({ id, depends_on: ids.slice(0, i), contract_deps: ids.slice(0, i), expected_files: [id], verify_commands: ['true'] }));
      const plan = { tasks, steps: [ids], execution: { lanes: true } };
      console.log(schedule(plan, {}, () => null).start.length, runsInLane(plan, 'T59'));`;
    const result = spawnSync('node', ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10_000 });
    expect(result.stdout.trim(), result.stderr).toBe('60 true');
  }, TIMEOUT);

  test('an untracked file that a finished task did not change does not stop a lane', () => {
    const plan = envelope();
    plan.tasks.find((task) => task.id === 'P').expected_files.push('scratch.json');
    const ctx = setup(plan);
    try {
      writeFileSync(join(ctx.cwd, 'scratch.json'), 'mine\n');
      finishP(ctx);
      expect(existsSync(startLane(ctx, 'A'))).toBe(true);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  for (const change of ['dependency', 'lanes off']) {
    test('a started lane still verifies and merges when the plan no longer runs it beside another task: ' + change, () => {
      const plan = dispatchPlan();
      plan.tasks = plan.tasks.filter((task) => ['A', 'B'].includes(task.id));
      plan.steps = [['A'], ['B']];
      const ctx = setupDispatch(plan);
      try {
        const a = startLane(ctx, 'A');
        if (change === 'dependency') plan.tasks.find((task) => task.id === 'B').depends_on = ['A'];
        else plan.execution = {};
        writeFileSync(join(ctx.cwd, '.xm', 'plan', RUN, 'envelope.json'), JSON.stringify(plan));
        laneMerged(ctx, 'A', a, 'a\n');
        expect(readFileSync(join(ctx.cwd, 'src', 'a.txt'), 'utf8')).toBe('a\n');
        expect(statuses(ctx).A).toBe('verified');
        expect(startLane(ctx, 'B')).toBeUndefined();
      } finally { cleanup(ctx); }
    }, TIMEOUT);
  }

  test('a deferred task does not stop the tasks after it', () => {
    const plan = dispatchPlan();
    plan.tasks = plan.tasks.filter((task) => ['A', 'B', 'E'].includes(task.id));
    plan.tasks.find((task) => task.id === 'A').verify_commands = undefined;
    plan.tasks.find((task) => task.id === 'B').depends_on = ['A'];
    plan.tasks.find((task) => task.id === 'E').depends_on = ['A'];
    plan.steps = [['A'], ['B', 'E']];
    plan.validation.commands = ['test -f src/e.txt'];
    const ctx = setupDispatch(plan);
    try {
      expect(startLane(ctx, 'A')).toBeUndefined();
      writeFileSync(join(ctx.cwd, 'src', 'a.txt'), 'a\n');
      expect(json(progress(ctx, 'verify', 'A')).status).toBe('deferred');
      git(ctx.cwd, 'add', 'src/a.txt');
      git(ctx.cwd, 'commit', '-qm', 'A');
      expect(next(ctx).start).toEqual(['B', 'E']);
      const paths = Object.fromEntries(['B', 'E'].map((id) => [id, startLane(ctx, id)]));
      laneMerged(ctx, 'B', paths.B, 'b\n');
      expect(statuses(ctx).B).toBe('deferred');
      laneMerged(ctx, 'E', paths.E, 'e\n');
      expect(next(ctx).done).toBe(true);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('without lanes a step waits for the whole step before it', () => {
    const plan = dispatchPlan();
    delete plan.execution;
    const ctx = setupDispatch(plan);
    try {
      expect(next(ctx).start).toEqual(['A', 'B']);
      expect(progress(ctx, 'start', 'A').code).toBe(0);
      writeFileSync(join(ctx.cwd, 'src', 'a.txt'), 'a\n');
      expect(progress(ctx, 'verify', 'A').code).toBe(0);
      expect(next(ctx).start).toEqual(['B']);
    } finally { cleanup(ctx); }
  }, TIMEOUT);
});

describe('xm build progress lanes: commands that overlap', () => {
  // Passes at once, except with GATE_EXIT: then it waits for the test and ends with that code.
  const GATE = '[ -z "$GATE_EXIT" ] || { touch "$HOLD_DIR/held"; while [ ! -f "$HOLD_DIR/go" ]; do sleep 0.02; done; exit "$GATE_EXIT"; }';
  const gated = () => setup(envelope({ aVerify: [GATE] }));

  for (const exit of ['0', '1']) {
    test('a verification that ends with ' + exit + ' after the merge leaves the task verified', async () => {
      const ctx = gated();
      try {
        finishP(ctx);
        laneVerified(ctx, 'A');
        const late = progressAsync(ctx, 'verify', 'A', { GATE_EXIT: exit });
        await held(ctx);
        const merged = progress(ctx, 'merge', 'A');
        expect(merged.code, merged.stderr + merged.stdout).toBe(0);
        const recorded = progressFile(ctx).tasks.A;
        release(ctx);
        const result = await late;
        expect(progressFile(ctx).tasks.A).toEqual(recorded);
        expect(statuses(ctx).A).toBe('verified');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('the lane of A was merged at ' + recorded.lane.merged_at + ' while this verification ran');
      } finally { cleanup(ctx); }
    }, TIMEOUT);
  }

  test('a verification that ends after its task was started again is not recorded', async () => {
    const ctx = gated();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const late = progressAsync(ctx, 'verify', 'A', { GATE_EXIT: '0' });
      await held(ctx);
      startLane(ctx, 'A');
      release(ctx);
      const result = await late;
      expect(progressFile(ctx).tasks.A.state).toBe('in_progress');
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('A was started again while this verification ran');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a start during a merge waits for it: another task starts, and the merged task keeps its record', async () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const merging = progressAsync(ctx, 'merge', 'A', { FAKE_GK_HOLD: 'merge' });
      await held(ctx);
      const startsWaiting = watchStarts(ctx);
      const starting = [progressAsync(ctx, 'start', 'B'), progressAsync(ctx, 'start', 'A')];
      await startsWaiting(2);
      release(ctx);
      const [merged, other, same] = await Promise.all([merging, ...starting]);
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(other.code, other.stderr).toBe(0);
      expect(json(other).base).toBe(git(ctx.cwd, 'rev-parse', 'HEAD'));
      const record = progressFile(ctx).tasks.A;
      expect(record.state).toBe('verified');
      expect(record.lane.merged_at).toBeString();
      expect(same.code).toBe(1);
      expect(same.stderr).toContain('the lane of A was merged at ' + record.lane.merged_at);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a start names the merge that keeps running, not the files of that merge', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const lock = join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock');
      writeFileSync(lock, String(process.pid));
      writeFileSync(join(ctx.cwd, 'src', 'p.txt'), 'half merged\n');
      const refused = progress(ctx, 'start', 'B');
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('merge` is running (pid ' + process.pid + ')');
      expect(refused.stderr).not.toContain('commit them first');
      expect(progressFile(ctx).tasks.B).toBeUndefined();
      expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
      // A task that runs in the root: the merge records its outcome after it records the merge.
      const before = progressFile(ctx).tasks.P;
      const root = progress(ctx, 'start', 'P');
      expect(root.code).toBe(1);
      expect(root.stderr).toContain('merge` is running (pid ' + process.pid + ')');
      expect(progressFile(ctx).tasks.P).toEqual(before);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a start that depends on the task being merged waits for it', async () => {
    const plan = envelope();
    plan.tasks.push({ ...plan.tasks[2], id: 'C', title: 'Lane C', depends_on: ['A'], expected_files: ['src/c.txt'], verify_commands: ['test -f src/c.txt'] });
    plan.steps.push(['C']);
    const ctx = setup(plan);
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const merging = progressAsync(ctx, 'merge', 'A', { FAKE_GK_HOLD: 'merge' });
      await held(ctx);
      const startsWaiting = watchStarts(ctx);
      const starting = progressAsync(ctx, 'start', 'C');
      await startsWaiting(1);
      release(ctx);
      const [merged, started] = await Promise.all([merging, starting]);
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(started.code, started.stderr).toBe(0);
      expect(json(started).base).toBe(git(ctx.cwd, 'rev-parse', 'HEAD'));
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a start checks the tasks it needs again after it waited', async () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const dir = join(ctx.cwd, '.xm', 'plan', RUN);
      writeFileSync(join(dir, 'merge.lock'), String(process.pid));
      const startsWaiting = watchStarts(ctx);
      const starting = progressAsync(ctx, 'start', 'B');
      await startsWaiting(1);
      const data = progressFile(ctx);
      data.tasks.P.state = 'in_progress';
      writeFileSync(join(dir, 'progress.json'), JSON.stringify(data));
      rmSync(join(dir, 'merge.lock'));
      const refused = await starting;
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('B cannot start: P of an earlier step is not verified');
      expect(progressFile(ctx).tasks.B).toBeUndefined();
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a file left by a killed start does not stop a merge when its pid belongs to another process', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const left = join(ctx.cwd, '.xm', 'plan', RUN, 'start-' + process.pid + '.lock');
      writeFileSync(left, '');
      const old = Date.now() / 1000 - 11 * 60;
      utimesSync(left, old, old);
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(existsSync(left)).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  // Killed while git-kit holds the merge, so the lock is the one that the command itself wrote.
  async function killMerge(ctx, id) {
    const child = spawn('node', [CLI, 'progress', 'merge', '--plan', RUN, '--task', id, '--json'], {
      cwd: ctx.cwd, stdio: 'ignore', env: { ...process.env, XM_ROOT: join(ctx.cwd, '.xm'), X_BUILD_ROOT: undefined, XKIT_SERVER: undefined, ...ctx.env, HOLD_DIR: ctx.aux, FAKE_GK_HOLD: 'merge' },
    });
    const closed = new Promise((done) => child.on('close', done));
    await held(ctx);
    child.kill('SIGKILL');
    await closed;
    release(ctx);
    git(ctx.cwd, 'merge', '--abort');
    return child.pid;
  }

  test('a merge lock left by a killed merge stops neither a start nor a merge when its pid belongs to another process', async () => {
    const ctx = setup();
    let other;
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const killed = await killMerge(ctx, 'A');
      // macOS tells the start of a process in whole seconds, and no pid is reused that soon.
      await sleep(1100);
      other = spawn('sleep', ['60'], { stdio: 'ignore' });
      const lock = join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock');
      const left = readFileSync(lock, 'utf8');
      expect(Number.parseInt(left, 10)).toBe(killed);
      writeFileSync(lock, left.replace(/^\d+/, String(other.pid)));
      const started = progress(ctx, 'start', 'B');
      expect(started.code, started.stderr).toBe(0);
      const merged = progress(ctx, 'merge', 'A');
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(existsSync(lock)).toBe(false);
    } finally { other?.kill('SIGKILL'); cleanup(ctx); }
  }, TIMEOUT);

  test('a merge that is still running keeps its lock, however old the lock is and whatever the locale and time zone are', async () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      laneVerified(ctx, 'B');
      const running = progressAsync(ctx, 'merge', 'A', { FAKE_GK_HOLD: 'merge', TZ: 'UTC', LC_ALL: 'C' });
      await held(ctx);
      const lock = join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock');
      const content = readFileSync(lock, 'utf8');
      utimesSync(lock, new Date(0), new Date(0));
      const second = progress(ctx, 'merge', 'B', { TZ: 'Asia/Seoul', LC_ALL: 'ko_KR.UTF-8' });
      expect(second.code).toBe(1);
      expect(second.stderr).toContain('pid ' + Number.parseInt(content, 10));
      expect(readFileSync(lock, 'utf8')).toBe(content);
      release(ctx);
      expect((await running).code).toBe(0);
    } finally { release(ctx); cleanup(ctx); }
  }, TIMEOUT);

  test('a merge that stops while it writes its lock does not run beside the merge that came after it', async () => {
    const ctx = setup();
    const reached = join(ctx.aux, 'reached');
    const go = join(ctx.aux, 'go-first');
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      laneVerified(ctx, 'B');
      const pause = join(ctx.aux, 'pause.cjs');
      writeFileSync(pause, `
        const fs = require('node:fs');
        const write = fs.writeFileSync;
        fs.writeFileSync = (file, data, options) => {
          if (!String(file).includes('merge.lock') || String(file).includes('takeover')) return write(file, data, options);
          const fd = fs.openSync(file, options?.flag || 'w');
          write(${JSON.stringify(reached)}, '');
          while (!fs.existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
          fs.writeSync(fd, String(data));
          fs.closeSync(fd);
        };
        require('node:module').syncBuiltinESMExports();
      `);
      const first = progressAsync(ctx, 'merge', 'A', { NODE_OPTIONS: '--require ' + JSON.stringify(pause) });
      for (let i = 0; i < 1000 && !existsSync(reached); i++) await sleep(20);
      expect(existsSync(reached)).toBe(true);
      const second = progressAsync(ctx, 'merge', 'B', { FAKE_GK_HOLD: 'commit' });
      await held(ctx);
      writeFileSync(go, '');
      const refused = await first;
      release(ctx);
      expect((await second).code).toBe(0);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('another `xm build progress merge` holds');
      expect(statuses(ctx)).toMatchObject({ A: 'lane_verified', B: 'verified' });
    } finally { writeFileSync(go, ''); release(ctx); cleanup(ctx); }
  }, TIMEOUT);

  for (const [name, body] of [
    ['on a file system without hard links', `fs.linkSync = () => { throw Object.assign(new Error('link'), { code: 'ENOTSUP' }); };`],
    ['after a merge with the same pid was killed while it published its lock', `
      const lock = process.env.TEST_LOCK;
      const own = lock + '.' + process.pid;
      fs.writeFileSync(own, '2147483646');
      fs.linkSync(own, lock);`],
  ]) {
    test('a merge runs ' + name, () => {
      const ctx = setup();
      try {
        finishP(ctx);
        laneVerified(ctx, 'A');
        const lock = join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock');
        const preload = join(ctx.aux, 'preload.cjs');
        writeFileSync(preload, "const fs = require('node:fs');\nif (process.argv[2] === 'progress') {" + body + "}\nrequire('node:module').syncBuiltinESMExports();");
        const merged = progress(ctx, 'merge', 'A', { NODE_OPTIONS: '--require ' + JSON.stringify(preload), TEST_LOCK: lock });
        expect(merged.code, merged.stderr + merged.stdout).toBe(0);
        expect(readdirSync(join(ctx.cwd, '.xm', 'plan', RUN)).filter((file) => file.startsWith('merge.lock'))).toEqual([]);
      } finally { cleanup(ctx); }
    }, TIMEOUT);
  }

  test('a merge waits for a start that is running', async () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const starting = progressAsync(ctx, 'start', 'B', { FAKE_GK_HOLD: 'worktree' });
      await held(ctx);
      const merging = progressAsync(ctx, 'merge', 'A');
      expect(await Promise.race([merging.then(() => 'ended'), sleep(800).then(() => 'waiting')])).toBe('waiting');
      release(ctx);
      const [started, merged] = await Promise.all([starting, merging]);
      expect(started.code, started.stderr).toBe(0);
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(existsSync(join(ctx.cwd, '.xm', 'plan', RUN, 'merge.lock'))).toBe(false);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  // The preload shortens any time limit on a git command that runs hooks, so that a hook of one
  // second stands for one that outlasts the limit.
  function slowHook(ctx, name) {
    const preload = join(ctx.aux, 'short-limit.cjs');
    writeFileSync(preload, `
const childProcess = require('node:child_process');
const { spawnSync } = childProcess;
childProcess.spawnSync = (command, args, options) => {
  const runsHooks = command === 'git' && (args[0] === 'commit' || (args[0] === 'merge' && args[1] !== '--abort'));
  return spawnSync(command, args, runsHooks && options?.timeout ? { ...options, timeout: 300 } : options);
};
require('node:module').syncBuiltinESMExports();
`);
    const hook = join(ctx.cwd, '.git', 'hooks', name);
    writeFileSync(hook, '#!/bin/sh\nsleep 1\npwd -P >> "' + join(ctx.aux, 'hook-ended') + '"\n');
    chmodSync(hook, 0o755);
    return { NODE_OPTIONS: '--require ' + preload };
  }

  const lastHook = (ctx) => readFileSync(join(ctx.aux, 'hook-ended'), 'utf8').trim().split('\n').at(-1);

  test('a merge waits for a slow commit hook in the root', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      laneVerified(ctx, 'A');
      const merged = progress(ctx, 'merge', 'A', slowHook(ctx, 'pre-commit'));
      expect(merged.code, merged.stderr + merged.stdout).toBe(0);
      expect(lastHook(ctx)).toBe(ctx.cwd);
      expect(statuses(ctx).A).toBe('verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a verify waits for a slow merge hook while it brings the lane up to the root', () => {
    const ctx = setup();
    try {
      finishP(ctx);
      const path = startLane(ctx, 'B');
      writeFileSync(join(path, 'src', 'b.txt'), 'B\n');
      laneVerified(ctx, 'A');
      expect(progress(ctx, 'merge', 'A').code).toBe(0);
      const verified = progress(ctx, 'verify', 'B', slowHook(ctx, 'pre-merge-commit'));
      expect(verified.code, verified.stderr + verified.stdout).toBe(0);
      expect(lastHook(ctx)).toBe(path);
      expect(existsSync(join(path, 'src', 'a.txt'))).toBe(true);
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('processes that write the same Markdown file at once do not take each other\'s temporary file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xb-writemd-'));
    try {
      const io = JSON.stringify(join(import.meta.dirname, '..', 'x-build', 'lib', 'x-build', 'cli-io.mjs'));
      const script = `import { writeMD } from ${io}; while (Date.now() < ${Date.now() + 1000}) {} for (let i = 0; i < 300; i++) writeMD(${JSON.stringify(join(dir, 'tasks.md'))}, 'text\\n');`;
      const ended = await Promise.all(Array.from({ length: 6 }, () => new Promise((done) => {
        const child = spawn('node', ['--input-type=module', '-e', script]);
        let stderr = '';
        child.stderr.on('data', (data) => { stderr += data; });
        child.on('close', (code) => done({ code, stderr }));
      })));
      expect(ended).toEqual(Array.from({ length: 6 }, () => ({ code: 0, stderr: '' })));
      expect(readdirSync(dir)).toEqual(['tasks.md']);
      expect(readFileSync(join(dir, 'tasks.md'), 'utf8')).toBe('text\n');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, TIMEOUT);
});

describe('xm build progress lanes: the root changes its branch', () => {
  // Another branch is checked out for the work that `during` does, then the first one again.
  const elsewhere = (ctx, during) => {
    const first = git(ctx.cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
    git(ctx.cwd, 'checkout', '-qb', 'other');
    during();
    git(ctx.cwd, 'checkout', '-q', first);
  };
  const refused = (result, id) => {
    expect(result.code, result.stdout).toBe(1);
    expect(result.stderr).toContain('the work of ' + id);
    expect(result.stderr).toContain('check out the branch that has it');
  };

  test('a lane does not start without the merged work of the lane it depends on', () => {
    const ctx = setupDispatch(dispatchPlan());
    try {
      elsewhere(ctx, () => laneMerged(ctx, 'A', startLane(ctx, 'A'), 'a\n'));
      refused(progress(ctx, 'start', 'C'), 'A');
      expect(progressFile(ctx).tasks.C).toBeUndefined();
      git(ctx.cwd, 'merge', '-q', '--squash', 'other');
      git(ctx.cwd, 'commit', '-qm', 'squashed');
      expect(readFileSync(join(startLane(ctx, 'C'), 'src', 'a.txt'), 'utf8')).toBe('a\n');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('next names the done tasks whose work is not in the branch, and still says that the plan is done', () => {
    const plan = dispatchPlan();
    plan.tasks = plan.tasks.filter((task) => ['A', 'B'].includes(task.id));
    plan.steps = [['A', 'B']];
    const ctx = setupDispatch(plan);
    try {
      laneMerged(ctx, 'B', startLane(ctx, 'B'), 'b\n');
      elsewhere(ctx, () => {
        laneMerged(ctx, 'A', startLane(ctx, 'A'), 'a\n');
        expect(next(ctx)).toEqual({ plan_id: RUN, start: [], running: [], done: true });
      });
      expect(next(ctx)).toEqual({ plan_id: RUN, start: [], running: [], done: true, missing_work: ['A'] });
      const text = cli(ctx, ['progress', 'next', '--plan', RUN]);
      expect(text.code).toBe(0);
      expect(text.stdout).toContain('Every task is verified.');
      expect(text.stderr).toContain('Warning: the work of A is recorded as done but is not in the repository root');
      git(ctx.cwd, 'merge', '-q', '--ff-only', 'other');
      expect(next(ctx).missing_work).toBeUndefined();
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a lane does not start without the committed work of the root task it depends on', () => {
    const ctx = setup();
    try {
      elsewhere(ctx, () => finishP(ctx));
      refused(progress(ctx, 'start', 'A'), 'P');
      git(ctx.cwd, 'checkout', '-q', 'other');
      startLane(ctx, 'A');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a root task of a lanes plan does not start without the merged work it depends on', () => {
    const plan = envelope();
    plan.tasks.push({ ...plan.tasks[2], id: 'Z', title: 'Join', depends_on: ['A', 'B'], expected_files: ['src/z.txt'], verify_commands: ['true'] });
    plan.steps.push(['Z']);
    const ctx = setup(plan);
    try {
      finishP(ctx);
      elsewhere(ctx, () => {
        for (const id of ['A', 'B']) {
          laneVerified(ctx, id);
          expect(progress(ctx, 'merge', id).code).toBe(0);
        }
      });
      refused(progress(ctx, 'start', 'Z'), 'A, B');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a contract consumer is not verified without the work of its producer', () => {
    const ctx = setupDispatch(dispatchPlan());
    try {
      const d = startLane(ctx, 'D');
      writeFileSync(join(d, 'src', 'd.txt'), 'd\n');
      elsewhere(ctx, () => laneMerged(ctx, 'B', startLane(ctx, 'B'), 'api\n'));
      refused(progress(ctx, 'verify', 'D'), 'B');
      expect(statuses(ctx).D).toBe('in_progress');
      git(ctx.cwd, 'merge', '-q', '--ff-only', 'other');
      expect(json(progress(ctx, 'verify', 'D')).status).toBe('lane_verified');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  for (const [name, later, starts] of [['starts when a later task of a squashed branch undid a lane on purpose', 'squashed', true], ['does not start when only the work before that lane is in the branch', 'missing', false]]) {
    test('a lane ' + name, () => {
      const plan = dispatchPlan();
      plan.tasks.push({ ...plan.tasks[0], id: 'F', title: 'F', depends_on: ['C'], expected_files: ['src/f.txt'] });
      plan.steps[2].push('F');
      const ctx = setupDispatch(plan);
      const mergeC = () => {
        const path = startLane(ctx, 'C');
        if (later === 'squashed') rmSync(join(path, 'src', 'a.txt'));
        laneMerged(ctx, 'C', path, 'c\n');
      };
      try {
        if (later === 'squashed') {
          elsewhere(ctx, () => { laneMerged(ctx, 'A', startLane(ctx, 'A'), 'a\n'); mergeC(); });
          git(ctx.cwd, 'merge', '-q', '--squash', 'other');
          git(ctx.cwd, 'commit', '-qm', 'squashed');
        } else {
          laneMerged(ctx, 'A', startLane(ctx, 'A'), 'a\n');
          elsewhere(ctx, mergeC);
        }
        if (starts) startLane(ctx, 'F');
        else refused(progress(ctx, 'start', 'F'), 'C');
      } finally { cleanup(ctx); }
    }, TIMEOUT);
  }

  test('a lane does not start when two root tasks that edit the same file are both missing', () => {
    const plan = envelope();
    plan.tasks.splice(1, 0, { ...plan.tasks[0], id: 'Q', title: 'Q', depends_on: ['P'] });
    for (const id of ['A', 'B']) plan.tasks.find((task) => task.id === id).depends_on = ['Q'];
    plan.steps = [['P'], ['Q'], ['A', 'B']];
    const ctx = setup(plan);
    try {
      elsewhere(ctx, () => {
        finishP(ctx);
        expect(progress(ctx, 'start', 'Q').code).toBe(0);
        writeFileSync(join(ctx.cwd, 'src', 'p.txt'), 'q\n');
        expect(progress(ctx, 'verify', 'Q').code).toBe(0);
        git(ctx.cwd, 'commit', '-qam', 'Q');
      });
      refused(progress(ctx, 'start', 'A'), 'P');
    } finally { cleanup(ctx); }
  }, TIMEOUT);

  test('a lane starts when a later task undid the files of a root task on purpose', () => {
    const plan = envelope();
    const task = (id, depends_on, file, verify) => ({ ...plan.tasks[0], id, title: id, depends_on, expected_files: file, verify_commands: [verify] });
    plan.tasks = [plan.tasks[0], task('Q', ['P'], ['src/p.txt', 'src/q.txt'], 'test ! -e src/p.txt'), task('A', ['Q'], ['src/a.txt'], 'true'), task('B', ['Q'], ['src/b.txt'], 'true')];
    plan.steps = [['P'], ['Q'], ['A', 'B']];
    const ctx = setup(plan);
    try {
      finishP(ctx);
      expect(progress(ctx, 'start', 'Q').code).toBe(0);
      rmSync(join(ctx.cwd, 'src', 'p.txt'));
      writeFileSync(join(ctx.cwd, 'src', 'q.txt'), 'q\n');
      expect(progress(ctx, 'verify', 'Q').code).toBe(0);
      git(ctx.cwd, 'add', '-A', 'src');
      git(ctx.cwd, 'commit', '-qm', 'Q');
      startLane(ctx, 'A');
    } finally { cleanup(ctx); }
  }, TIMEOUT);
});
