import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { judgeEvidence, limitReached } from '../xm/lib/x-extreme/loop.mjs';

const CLI = join(import.meta.dir, '..', 'xm', 'lib', 'x-extreme-cli.mjs');
const roots = [];
let root;
let repo;

const git = (cwd, ...args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
};
const cliWith = (env, cwd, ...args) => {
  const result = spawnSync('node', [CLI, ...args, '--json'], { cwd, encoding: 'utf8', env: { ...process.env, HOME: root, ...env } });
  return { code: result.status, stderr: result.stderr, json: result.stdout ? JSON.parse(result.stdout) : null };
};
const cli = (...args) => cliWith({}, ...args);
const loop = (...args) => cli(repo, 'loop', ...args);
const commit = (cwd, files, message) => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', message);
};
const add = (target, mode = 'break') => loop('add', '--mode', mode, '--target', target, '--why', 'app.js:1');
const finish = (round, ...extra) => loop('finish', '--round', String(round), '--summary', 'done', ...extra);
const open = (target = 'app', mode = 'break') => {
  expect(add(target, mode).code).toBe(0);
  return loop('next').json;
};
const reproduce = (cwd) => {
  expect(cli(cwd, 'open', '--mode', 'break', '--target', 'app').code).toBe(0);
  return cli(cwd, 'try', '--claim', 'app loses the value', '--stress', 'node app.js stress', '--control', 'node app.js', '--expect', 'LOST value', '--runs', '3');
};

/** Runs a loop command with a git that kills it just before or after the named git command. */
const crash = (when, at, ...args) => {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$1 $2" = "${at}" ]; then ${when === 'after' ? `${real} "$@"; ` : ''}kill -9 $PPID; exit 1; fi\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  const result = spawnSync('node', [CLI, 'loop', ...args], { cwd: repo, env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}` } });
  expect(result.signal).toBe('SIGKILL');
};
const editState = (change) => {
  const file = join(loop('status').json.records, 'loop.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  change(state);
  writeFileSync(file, JSON.stringify(state));
};

const BROKEN_APP = "const mark = 'LOST';\nif (process.argv[2]) { console.log(mark + ' value'); process.exit(1); }\n";

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'xm-loop-')));
  roots.push(root);
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'test');
  commit(repo, { '.gitignore': '.xm/\n', 'app.js': BROKEN_APP, 'check.js': "process.exit(require('fs').existsSync('bad') ? 1 : 0);\n" }, 'base');
});
afterAll(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe('rounds', () => {
  test('a reproduced and fixed defect ends as fixed, and keeps its branch and records', () => {
    loop('start', '--topic', 'app', '--rounds', '2', '--check', 'node check.js');
    const round = open();
    expect(round).toMatchObject({ action: 'run', round: 1, of: 2, mode: 'break', target: 'app' });
    expect(reproduce(round.worktree).json.claim.verdict).toBe('reproduced');
    writeFileSync(join(round.worktree, '.xm', 'extreme', 'harness.mjs'), 'harness');
    commit(round.worktree, { 'app.js': '' }, 'fix the app');
    expect(cli(round.worktree, 'recheck').code).toBe(0);

    const done = finish(1, '--question', 'Refuse the save?');
    expect(done.json).toMatchObject({ finished: true, outcome: 'fixed', check: 'passed', branch: round.branch, worktree: null });
    expect(done.json.commits).toHaveLength(1);
    expect(existsSync(round.worktree)).toBe(false);
    expect(git(repo, 'show', `${round.branch}:app.js`)).toBe('');
    const status = loop('status').json;
    expect(readFileSync(join(status.records, 'rounds', '1', 'harness.mjs'), 'utf8')).toBe('harness');
    expect(status.questions).toEqual([{ round: 1, question: 'Refuse the save?' }]);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  test('a defect without a recheck on the final commit stays found', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open();
    reproduce(worktree);
    commit(worktree, { 'app.js': '' }, 'fix');
    cli(worktree, 'recheck');
    commit(worktree, { 'app.js': BROKEN_APP }, 'undo the fix');
    expect(finish(1).json).toMatchObject({ outcome: 'found', branch: null });
  });

  test('a round without a recorded verdict is unsettled whatever its summary says, and leaves no branch', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { branch } = open();
    expect(loop('finish', '--round', '1', '--summary', 'fixed a severe defect').json).toMatchObject({ outcome: 'unsettled', branch: null });
    expect(git(repo, 'branch', '--list', branch)).toBe('');
  });

  test('a failed check keeps the round open until it is finished as an error', () => {
    loop('start', '--topic', 'app', '--rounds', '2', '--check', 'node check.js');
    const { worktree, branch } = open();
    commit(worktree, { bad: '' }, 'break the check');
    const refused = finish(1);
    expect(refused.code).toBe(3);
    expect(refused.json).toMatchObject({ finished: false, worktree });
    expect(loop('next').json).toMatchObject({ action: 'run', round: 1, resumed: true, worktree_exists: true });
    expect(finish(1, '--error', 'the check fails').json).toMatchObject({ outcome: 'error', branch, worktree: null });
  });

  test('uncommitted work is refused, and survives an error', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open();
    writeFileSync(join(worktree, 'draft.js'), 'draft');
    expect(finish(1).stderr).toContain('draft.js');
    expect(finish(1, '--error', 'the agent stopped').json).toMatchObject({ outcome: 'error', worktree });
    expect(readFileSync(join(worktree, 'draft.js'), 'utf8')).toBe('draft');
  });

  test('a lost worktree can only end as an error', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open();
    rmSync(worktree, { recursive: true });
    expect(loop('next').json).toMatchObject({ round: 1, worktree_exists: false });
    expect(finish(1).stderr).toContain('--error');
    expect(finish(1, '--error', 'gone').json.outcome).toBe('error');
  });

  test.each(['before', 'after'])('a crash %s the worktree is created does not block the round', (when) => {
    loop('start', '--topic', 'app', '--rounds', '2');
    add('app');
    crash(when, 'worktree add', 'next');
    const round = loop('next').json;
    expect(round).toMatchObject({ action: 'run', round: 1, worktree_exists: true });
    expect(git(round.worktree, 'branch', '--show-current')).toBe(round.branch);
    expect(git(round.worktree, 'status', '--porcelain')).toBe('');
    expect(finish(1).json.finished).toBe(true);
  });

  test.each([['before', 'worktree remove'], ['after', 'worktree remove'], ['before', 'branch -D']])('a crash %s `git %s` keeps the verdict of the round', (when, at) => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree, branch } = open();
    reproduce(worktree);
    crash(when, at, 'finish', '--round', '1', '--summary', 'done');
    expect(loop('next').json.action).toBe('search');
    expect(loop('status').json.rounds[0]).toMatchObject({ outcome: 'found', summary: 'done', branch: null });
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', branch)).toBe('');
  });

  test('a locked worktree is removed at the end of its round', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree, branch } = open();
    git(repo, 'worktree', 'lock', worktree);
    expect(finish(1).json.finished).toBe(true);
    expect(git(repo, 'worktree', 'list')).not.toContain(branch);
    expect(git(repo, 'branch', '--list', branch)).toBe('');
  });

  test('a locked entry that an interrupted `git worktree add` left does not block the round', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open();
    git(repo, 'worktree', 'lock', worktree);
    for (const name of ['.git', 'app.js']) rmSync(join(worktree, name), { force: true });
    editState((state) => { delete state.rounds[0].ready; });
    expect(loop('next').json).toMatchObject({ round: 1, worktree_exists: true });
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  test('a worktree that git left locked half-way does not block the round', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    add('app');
    crash('after', 'worktree add', 'next');
    const { worktree } = loop('status').json.rounds[0];
    git(repo, 'worktree', 'lock', '--reason', 'initializing', worktree);
    expect(loop('next').json).toMatchObject({ action: 'run', round: 1, worktree_exists: true });
  });

  test('stop removes the worktree that an interrupted finish left', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree, branch } = open();
    crash('before', 'worktree remove', 'finish', '--round', '1', '--summary', 'done');
    expect(loop('stop', '--reason', 'enough').json.state).toBe('stopped');
    expect(git(repo, 'worktree', 'list')).not.toContain(worktree);
    expect(git(repo, 'branch', '--list', branch)).toBe('');
  });

  test('a round whose worktree was never ready can only end as an error, and leaves nothing', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    add('app');
    crash('after', 'worktree add', 'next');
    expect(finish(1).stderr).toContain('--error');
    expect(finish(1, '--error', 'no worktree').json).toMatchObject({ outcome: 'error', branch: null, worktree: null });
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(git(repo, 'branch', '--list', 'what-if-loop/*')).toBe('');
  });

  test('bugs: a directory of tests counts only when the branch added or changed a test that ran', () => {
    mkdirSync(join(repo, 'tests'));
    const check = "if (require('fs').readFileSync('app.js', 'utf8').includes('LOST')) { console.log('BUG ' + 1); process.exit(1); }\n";
    commit(repo, { 'app.js': 'process.exit(0);\n', 'tests/old.js': check, 'tests/unused.js': '' }, 'fix the app');
    const fix = git(repo, 'rev-parse', 'HEAD');
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open('one', 'bugs');
    git(worktree, 'rm', '-q', 'tests/unused.js');
    git(worktree, 'commit', '-qm', 'delete a test');
    cli(worktree, 'open', '--mode', 'bugs', '--target', 'app', '--case', fix);
    expect(cli(worktree, 'try', '--case', fix, '--tests', 'tests', '--cmd', 'node tests/old.js', '--expect', 'BUG 1').json.claim.verdict).toBe('caught');
    expect(finish(1).json.outcome).toBe('no_finding');
  });

  test('bugs: --tests means the same files when the agent ran in a subdirectory', () => {
    mkdirSync(join(repo, 'sub'));
    commit(repo, { 'app.js': 'process.exit(0);\n', 'sub/keep': '' }, 'fix the app');
    const fix = git(repo, 'rev-parse', 'HEAD');
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open('one', 'bugs');
    commit(worktree, { 'sub/new.js': "if (require('fs').readFileSync('app.js', 'utf8').includes('LOST')) { console.log('BUG ' + 1); process.exit(1); }\n" }, 'add a test');
    const sub = join(worktree, 'sub');
    cli(sub, 'open', '--mode', 'bugs', '--target', 'app', '--case', fix);
    expect(cli(sub, 'try', '--case', fix, '--tests', 'new.js', '--cmd', 'node sub/new.js', '--expect', 'BUG 1').json.claim.verdict).toBe('caught');
    expect(finish(1).json.outcome).toBe('caught');
  });

  test('a worktree that git refuses to remove is reported, and the next command removes it', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree, branch } = open();
    reproduce(worktree);
    git(repo, 'worktree', 'lock', worktree);
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$1 $2" = "worktree remove" ]; then echo 'no permission' >&2; exit 1; fi\nexec ${real} "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    const refused = cliWith({ PATH: `${bin}:${process.env.PATH}` }, repo, 'loop', 'finish', '--round', '1', '--summary', 'done');
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`could not remove the worktree ${worktree}: no permission`);
    expect(loop('status').json.rounds[0].outcome).toBe('found');
    expect(loop('next').json.action).toBe('search');
    expect(git(repo, 'worktree', 'list')).not.toContain(worktree);
    expect(git(repo, 'branch', '--list', branch)).toBe('');
  });

  test('stop ends the loop even when git refuses to remove a worktree', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open();
    crash('before', 'worktree remove', 'finish', '--round', '1', '--summary', 'done');
    git(repo, 'worktree', 'lock', worktree);
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(root, 'bin', 'git'), `#!/bin/sh\nif [ "$1 $2" = "worktree remove" ]; then echo 'no permission' >&2; exit 1; fi\nexec ${real} "$@"\n`);
    const refused = cliWith({ PATH: `${join(root, 'bin')}:${process.env.PATH}` }, repo, 'loop', 'stop', '--reason', 'enough');
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`could not remove the worktree ${worktree}: no permission`);
    const { loop: id, ...status } = loop('status').json;
    expect(status).toMatchObject({ state: 'stopped', stop_reason: 'enough' });
    expect(loop('start', '--topic', 'other', '--rounds', '2').code).toBe(0);
    expect(loop('next', '--id', id).json).toMatchObject({ action: 'stop', stop_reason: 'enough' });
    expect(git(repo, 'worktree', 'list')).not.toContain(worktree);
  });

  test.each([
    ['edits a tracked file', "require('fs').writeFileSync('app.js', 'formatted');"],
    ['commits', "require('fs').writeFileSync('app.js', 'formatted'); require('child_process').execSync('git commit -qam formatted');"],
  ])('a check that %s does not pass for the commit it started from', (_, script) => {
    commit(repo, { 'check.js': `${script}\n` }, 'check');
    loop('start', '--topic', 'app', '--rounds', '2', '--check', 'node check.js');
    const { worktree } = open();
    commit(worktree, { 'new.js': '' }, 'work');
    const refused = finish(1);
    expect(refused.code).toBe(3);
    expect(refused.json).toMatchObject({ finished: false, worktree });
    expect(refused.json.reason).toContain('the loop check changed');
    expect(readFileSync(join(worktree, 'app.js'), 'utf8')).toBe('formatted');
  });

  test('a check may leave untracked files', () => {
    commit(repo, { 'check.js': "require('fs').writeFileSync('coverage.txt', '');\n" }, 'check');
    loop('start', '--topic', 'app', '--rounds', '2', '--check', 'node check.js');
    commit(open().worktree, { 'new.js': '' }, 'work');
    expect(finish(1).json).toMatchObject({ finished: true, check: 'passed', worktree: null });
  });

  test('evidence still counts after a commit that leaves the content the same', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open();
    reproduce(worktree);
    commit(worktree, { 'app.js': '' }, 'fix');
    expect(cli(worktree, 'recheck').code).toBe(0);
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'empty');
    expect(finish(1).json.outcome).toBe('fixed');
  });

  test('a measured gain that a later commit replaced is unsettled, and rejected attempts are no gain', () => {
    loop('start', '--topic', 'app', '--rounds', '3');
    const measured = (target) => {
      const { worktree } = open(target, 'smaller');
      cli(worktree, 'init', '--mode', 'smaller', '--target', 'app', '--goal', '50%', '--scope', 'app.js', '--check', 'true', '--protect', 'check.js');
      return worktree;
    };
    let cwd = measured('one');
    commit(cwd, { 'app.js': 'const mark = 1;\n' }, 'shrink');
    cli(cwd, 'measure', '--note', 'shrink');
    cli(cwd, 'audit', '--cmd', 'node app.js');
    commit(cwd, { 'app.js': 'const mark = 2;\n' }, 'later change');
    expect(finish(1).json.outcome).toBe('unsettled');
    cwd = measured('two');
    commit(cwd, { 'app.js': `${BROKEN_APP}const more = 1;\n` }, 'grow');
    expect(cli(cwd, 'measure', '--note', 'grow').code).toBe(3);
    commit(cwd, { 'app.js': BROKEN_APP }, 'revert');
    expect(finish(2).json).toMatchObject({ outcome: 'no_gain', branch: null });
  });

  test('bugs: only a test that the branch added, and that still holds at its end, counts as caught', () => {
    commit(repo, { 'app.js': 'process.exit(0);\n', 'old.js': "if (require('fs').readFileSync('app.js', 'utf8').includes('LOST')) { console.log('BUG ' + 1); process.exit(1); }\n" }, 'fix the app');
    const fix = git(repo, 'rev-parse', 'HEAD');
    loop('start', '--topic', 'app', '--rounds', '5');
    const caught = (cwd, file) => {
      cli(cwd, 'open', '--mode', 'bugs', '--target', 'app', '--case', fix);
      expect(cli(cwd, 'try', '--case', fix, '--tests', file, '--cmd', `node ${file}`, '--expect', 'BUG 1').json.claim.verdict).toBe('caught');
    };
    const added = { 'new.js': readFileSync(join(repo, 'old.js'), 'utf8') };
    caught(open('one', 'bugs').worktree, 'old.js');
    expect(finish(1).json.outcome).toBe('no_finding');
    let cwd = open('two', 'bugs').worktree;
    commit(cwd, added, 'add a test');
    caught(cwd, 'new.js');
    expect(finish(2).json.outcome).toBe('caught');
    cwd = open('three', 'bugs').worktree;
    commit(cwd, added, 'add a test');
    caught(cwd, 'new.js');
    commit(cwd, { 'new.js': '' }, 'empty the test');
    expect(finish(3).json.outcome).toBe('unsettled');
  });

  test.each([['passed', 'improved', true], ['missing', 'unsettled', false]])('a measured gain with audit %s is %s', (_, outcome, audited) => {
    loop('start', '--topic', 'app', '--rounds', '2');
    const { worktree } = open('app', 'smaller');
    cli(worktree, 'init', '--mode', 'smaller', '--target', 'app', '--goal', '50%', '--scope', 'app.js', '--check', 'true', '--protect', 'check.js');
    commit(worktree, { 'app.js': 'const mark = 1;\n' }, 'shrink');
    expect(cli(worktree, 'measure', '--note', 'shrink').code).toBe(0);
    if (audited) expect(cli(worktree, 'audit', '--cmd', 'node app.js').code).toBe(0);
    expect(finish(1).json.outcome).toBe(outcome);
  });
});

describe('the queue and the stop rules', () => {
  test('every round starts from the commit that the calling checkout had at the start', () => {
    const linked = join(root, 'linked');
    git(repo, 'worktree', 'add', '-q', '-b', 'work', linked);
    commit(linked, { 'linked.js': '' }, 'work');
    const base = git(linked, 'rev-parse', 'HEAD');
    cli(linked, 'loop', 'start', '--topic', 'app', '--rounds', '2');
    add('one');
    add('two');
    expect(loop('next').json.base_commit).toBe(base);
    finish(1);
    commit(linked, { 'linked.js': 'moved' }, 'more work');
    expect(cli(linked, 'loop', 'next').json.base_commit).toBe(base);
  });

  test('a file dated in the future adds no time to a resumed round', () => {
    loop('start', '--topic', 'app', '--rounds', '5', '--max-minutes', '60');
    const { worktree } = open();
    const future = new Date(Date.now() + 600 * 60_000);
    writeFileSync(join(worktree, 'draft.js'), '');
    utimesSync(join(worktree, 'draft.js'), future, future);
    loop('next');
    rmSync(join(worktree, 'draft.js'));
    finish(1);
    expect(loop('status').json.minutes).toBeLessThan(5);
  });

  test('a resumed round keeps the time it worked before, without the pause', () => {
    loop('start', '--topic', 'app', '--rounds', '5', '--max-minutes', '60');
    const { worktree } = open();
    const ago = (minutes) => new Date(Date.now() - minutes * 60_000);
    writeFileSync(join(worktree, 'draft.js'), '');
    utimesSync(join(worktree, 'draft.js'), ago(600), ago(600));
    git(worktree, 'commit', '--amend', '-q', '--no-edit', '--date', ago(700).toISOString());
    spawnSync('git', ['commit', '--amend', '-q', '--no-edit'], { cwd: worktree, env: { ...process.env, GIT_COMMITTER_DATE: ago(700).toISOString() } });
    editState((state) => { state.rounds[0].started_at = ago(690).toISOString(); });
    expect(loop('next').json.resumed).toBe(true);
    loop('next');
    rmSync(join(worktree, 'draft.js'));
    expect(finish(1).json.stops_next).toContain('time limit');
    expect(loop('status').json.minutes).toBe(90);
  });

  test('a file or commit from a clock that runs ahead does not use the time limit', () => {
    loop('start', '--topic', 'app', '--rounds', '5', '--max-minutes', '60');
    const { worktree } = open();
    const ahead = new Date(Date.now() + 600 * 60_000);
    writeFileSync(join(worktree, 'draft.js'), '');
    utimesSync(join(worktree, 'draft.js'), ahead, ahead);
    spawnSync('git', ['commit', '--amend', '-q', '--no-edit'], { cwd: worktree, env: { ...process.env, GIT_COMMITTER_DATE: ahead.toISOString() } });
    expect(loop('next').json.resumed).toBe(true);
    rmSync(join(worktree, 'draft.js'));
    expect(finish(1).json.stops_next).toBeNull();
    expect(loop('status').json.minutes).toBe(0);
  });

  test('start needs one limit, an ignored store, and no other active loop', () => {
    expect(loop('start', '--topic', 'app').code).toBe(2);
    expect(loop('start', '--topic', 'app', '--all', '--rounds', '2').code).toBe(2);
    expect(loop('start', '--topic', 'app', '--all').code).toBe(0);
    expect(loop('start', '--topic', 'other', '--all').stderr).toContain('still active');
    expect(loop('stop', '--reason', 'enough').json.stop_reason).toBe('enough');
    commit(repo, { '.gitignore': '' }, 'track everything');
    expect(loop('start', '--topic', 'app', '--all').stderr).toContain('.gitignore');
  });

  test('a known challenge is not queued again', () => {
    loop('start', '--topic', 'app', '--rounds', '5');
    expect(add('Config  saves').code).toBe(0);
    expect(add('config saves').code).toBe(3);
    expect(add('config saves', 'prove').json).toMatchObject({ added: true, queued: 2 });
  });

  test('--all searches once, runs the queue, and takes no challenge after that', () => {
    loop('start', '--topic', 'app', '--all');
    expect(loop('next').json).toMatchObject({ action: 'search', known: [] });
    add('one');
    add('two');
    expect(loop('next').json).toMatchObject({ round: 1, of: 2, target: 'one' });
    expect(add('three').stderr).toContain('no new candidates');
    finish(1);
    expect(loop('next').json.target).toBe('two');
    finish(2);
    expect(loop('next').json).toMatchObject({ action: 'stop', state: 'stopped', stop_reason: 'every candidate is done', outcomes: { unsettled: 2 } });
    expect(loop('next').json.action).toBe('stop');
  });

  test('--rounds searches again when the queue is empty, and stops when that finds nothing', () => {
    loop('start', '--topic', 'app', '--rounds', '5');
    open('one');
    finish(1);
    expect(loop('next').json).toMatchObject({ action: 'search', rounds_left: 4, known: ['break one'] });
    expect(loop('next', '--searched').json).toMatchObject({ action: 'stop', stop_reason: 'every candidate is done' });
  });

  test('the round limit leaves the rest of the queue in the report', () => {
    loop('start', '--topic', 'app', '--rounds', '1');
    add('one');
    add('two');
    loop('next');
    expect(finish(1).json.stops_next).toContain('all 1 rounds');
    expect(loop('next').json).toMatchObject({ action: 'stop', not_run: [{ mode: 'break', target: 'two' }] });
  });

  test('a loop with an open round cannot be stopped', () => {
    loop('start', '--topic', 'app', '--rounds', '2');
    open();
    expect(loop('stop', '--reason', 'enough').stderr).toContain('round 1 is open');
  });

  const at = (minute) => new Date(Date.UTC(2027, 0, 1, 0, minute)).toISOString();
  const state = (outcomes, extra) => ({ limit: 10, dry_limit: 3, max_minutes: 240, rounds: outcomes.map((outcome, i) => ({ outcome, started_at: at(i * 10), finished_at: at(i * 10 + 10) })), ...extra });
  test.each([
    [['found', 'no_gain', 'proved'], {}, null],
    [['found', 'no_gain', 'proved', 'unsettled'], {}, 'found no defect'],
    [['no_gain', 'no_finding', 'caught'], {}, null],
    [['error', 'found', 'error'], {}, null],
    [['found', 'error', 'error'], {}, 'ended with an error'],
    [['found', 'found'], { limit: 2 }, 'all 2 rounds'],
    [['found', 'found'], { limit: null }, null],
    [['found', 'found'], { max_minutes: 20 }, 'time limit'],
  ])('after %j with %j the limit is %p', (outcomes, extra, reason) => {
    const reached = limitReached(state(outcomes, extra));
    if (reason) expect(reached).toContain(reason);
    else expect(reached).toBeNull();
  });
});

describe('judgeEvidence', () => {
  const claim = (verdict, commit = 'head', name = 'rule') => ({ claim: name, verdict, commit, case: name });
  const branch = { isCurrent: (commit) => commit === 'head', isAdded: () => true };
  test.each([
    ['prove', [claim('proved')], 'proved'],
    ['prove', [claim('proved', 'old')], 'unsettled'],
    ['prove', [claim('proved'), claim('unproven', 'head', 'other')], 'unsettled'],
    ['prove', [claim('counterexample', 'old')], 'found'],
    ['prove', [claim('counterexample', 'old'), claim('proved')], 'fixed'],
    ['prove', [claim('counterexample', 'old'), claim('proved', 'old')], 'found'],
    ['break', [claim('unconfirmed')], 'no_finding'],
    ['break', [], 'unsettled'],
    ['bugs', [claim('caught'), claim('missed', 'head', 'other')], 'caught'],
    ['bugs', [claim('missed')], 'unsettled'],
    ['bugs', [claim('caught', 'old')], 'unsettled'],
  ])('%s with %j is %s', (mode, claims, outcome) => {
    expect(judgeEvidence({ mode, claims, cases: ['rule', 'other'] }, branch).outcome).toBe(outcome);
  });
});
