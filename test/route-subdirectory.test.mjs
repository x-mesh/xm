/**
 * `git status` names files from the repository root. A route run started in a subdirectory
 * declares and hashes files from that subdirectory, so the two must meet in one coordinate.
 */
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'xm-route-subdir-'));
const originalRoot = process.env.X_BUILD_ROOT;
const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
let repo;
let pkg;

beforeEach(() => {
  const dir = mkdtempSync(join(root, 'case-'));
  process.env.X_BUILD_ROOT = join(dir, 'state');
  repo = fixtureRepo(join(dir, 'repo'));
  pkg = join(repo, 'pkg');
});
afterAll(() => {
  if (originalRoot === undefined) delete process.env.X_BUILD_ROOT;
  else process.env.X_BUILD_ROOT = originalRoot;
  rmSync(root, { recursive: true, force: true });
});

function git(cwd, ...args) {
  const result = Bun.spawnSync(['git', '-c', 'user.email=p@example.com', '-c', 'user.name=p', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
}
function fixtureRepo(path, name = 'pkg') {
  for (const dir of ['src', `${name}/src`]) {
    mkdirSync(join(path, dir), { recursive: true });
    writeFileSync(join(path, dir, 'v.mjs'), 'v1\n');
  }
  writeFileSync(join(path, 'notes.txt'), 'n1\n');
  writeFileSync(join(path, name, 'notes.txt'), 'n1\n');
  git(path, 'init', '-q');
  git(path, 'add', '-A');
  git(path, 'commit', '-qm', 'fixture');
  return realpathSync(path);
}
function start(cwd, { planned = false, gate = 'true', ...extra } = {}) {
  const decision = module.decideAdaptiveRoute({ task_class: 'subdir-run', scope: planned ? 'broad' : 'bounded', independent: true, file_count: 2, risk: 'low', failure_modes: 2, gates: ['test', 'boundary'] });
  module.recordAdaptiveDecision(decision);
  const id = decision.decision_id;
  return { id, lease: module.startAdaptiveRun({ decision_id: id, cwd, expected_files: ['src/v.mjs'], gate_commands: [`test=${gate}`, 'boundary=true'], ...extra }) };
}
const verify = (id) => module.verifyAdaptiveRun({ decision_id: id });
const leaseFile = (id) => join(process.env.X_BUILD_ROOT, 'adaptive-runs', `${id}.lease.json`);

describe('route run started in a subdirectory', () => {
  test('accepts the declared file, runs the gates there, and finishes', () => {
    const { id } = start(pkg, { gate: 'test "$(basename "$PWD")" = pkg' });
    writeFileSync(join(pkg, 'src/v.mjs'), 'v2\n');
    expect(verify(id)).toMatchObject({ passed: true, changed_files: ['src/v.mjs'], unexpected_files: [] });
    expect(module.finishAdaptiveRun({ decision_id: id }).outcome.outcome).toBe('accepted');
  });

  test('accepts the declared file below a directory whose name git quotes', () => {
    const name = 'p "q" 한글\nx';
    const other = fixtureRepo(join(repo, '..', 'quoted'), name);
    const { id } = start(join(other, name));
    writeFileSync(join(other, name, 'src/v.mjs'), 'v2\n');
    expect(verify(id)).toMatchObject({ passed: true, unexpected_files: [] });
  });

  // Runs in Node.js, which ships the CLI: Bun reads a backslash in a path as a separator.
  test.skipIf(process.platform === 'win32')('accepts a declared file whose name contains a backslash', () => {
    const script = `
      import { readdirSync, writeFileSync } from 'node:fs';
      import { spawnSync } from 'node:child_process';
      import * as route from ${JSON.stringify(new URL('../x-build/lib/x-build/adaptive-routing.mjs', import.meta.url).href)};
      const file = 'src/a\\\\v.mjs';
      writeFileSync(file, 'v1');
      for (const args of [['add', '-A'], ['-c', 'user.email=p@example.com', '-c', 'user.name=p', 'commit', '-qm', 'name']]) spawnSync('git', args);
      const decision = route.decideAdaptiveRoute({ task_class: 'subdir-run', scope: 'bounded', independent: true, file_count: 2, risk: 'low', failure_modes: 2, gates: ['test', 'boundary'] });
      route.recordAdaptiveDecision(decision);
      route.startAdaptiveRun({ decision_id: decision.decision_id, expected_files: [file], gate_commands: ['test=true', 'boundary=true'] });
      writeFileSync(file, 'v2');
      const { passed, expected_files } = route.verifyAdaptiveRun({ decision_id: decision.decision_id });
      console.log(JSON.stringify({ names: readdirSync('src').sort(), passed, expected_files }));
    `;
    const result = Bun.spawnSync(['node', '--input-type=module', '-e', script], { cwd: pkg, env: process.env, stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual({ names: ['a\\v.mjs', 'v.mjs'], passed: true, expected_files: ['src/a\\v.mjs'] });
  });

  test('reports an undeclared change outside the subdirectory with its hash', () => {
    const { id } = start(pkg);
    for (const file of ['pkg/src/v.mjs', 'src/v.mjs', 'notes.txt']) writeFileSync(join(repo, file), 'changed\n');
    const receipt = verify(id);
    expect(receipt).toMatchObject({ passed: false, unexpected_files: ['../notes.txt', '../src/v.mjs'] });
    expect(Object.values(receipt.unexpected_hashes)).not.toContain(null);
  });

  test('sees changed bytes of files that were dirty at start', () => {
    for (const file of ['notes.txt', 'pkg/notes.txt', 'pkg/src/v.mjs']) writeFileSync(join(repo, file), 'dirty\n');
    const { id } = start(pkg, { allow_dirty: true });
    for (const file of ['notes.txt', 'pkg/notes.txt', 'pkg/src/v.mjs']) writeFileSync(join(repo, file), 'changed\n');
    expect(() => module.abandonAdaptiveRun({ decision_id: id })).toThrow('baseline dirty bytes changed');
    expect(verify(id)).toMatchObject({ passed: false, unexpected_files: [], baseline_dirty_changed: ['../notes.txt', 'notes.txt'] });
  });

  test('refuses a baseline gate that rewrites a dirty file', () => {
    writeFileSync(join(pkg, 'notes.txt'), 'dirty\n');
    expect(() => start(pkg, { allow_dirty: true, gate: 'echo gate >> notes.txt' })).toThrow('baseline gate run changed the working tree: notes.txt');
  });

  test('refuses to close after an undeclared file changed again', () => {
    const { id } = start(pkg, { planned: true });
    writeFileSync(join(pkg, 'src/v.mjs'), 'v2\n');
    writeFileSync(join(pkg, 'notes.txt'), 'n2\n');
    expect(verify(id).unexpected_files).toEqual(['notes.txt']);
    writeFileSync(join(pkg, 'notes.txt'), 'n3\n');
    expect(() => module.closeAdaptiveRun({ decision_id: id })).toThrow('undeclared files changed');
    verify(id);
    expect(module.closeAdaptiveRun({ decision_id: id }).undeclared_files).toEqual(['notes.txt']);
  });

  test('keeps the subdirectory when the fallback starts elsewhere in the repository or in another worktree', () => {
    const failed = () => {
      const { id } = start(pkg, { gate: 'grep -q v2 src/v.mjs' });
      writeFileSync(join(pkg, 'src/v.mjs'), 'v3\n');
      expect(verify(id).passed).toBe(false);
      git(repo, 'checkout', '--', '.');
      return id;
    };
    const id = failed();
    expect(module.startAdaptiveRun({ decision_id: id, cwd: repo, fallback: true }).cwd).toBe(pkg);
    writeFileSync(join(pkg, 'src/v.mjs'), 'v2\n');
    expect(verify(id).passed).toBe(true);
    expect(module.finishAdaptiveRun({ decision_id: id }).outcome.outcome).toBe('escalated');
    git(repo, 'checkout', '--', '.');

    const other = join(repo, '..', 'linked');
    const second = failed();
    git(repo, 'worktree', 'add', '-q', '--detach', other);
    expect(module.startAdaptiveRun({ decision_id: second, cwd: other, fallback: true }).cwd).toBe(join(realpathSync(other), 'pkg'));
  });
});

describe('lease written before status paths followed the run directory', () => {
  test('a clean subdirectory lease verifies, also after the old receipt rejected it', () => {
    const { id } = start(pkg, { planned: true });
    writeFileSync(join(pkg, 'src/v.mjs'), 'v2\n');
    const lease = JSON.parse(readFileSync(leaseFile(id), 'utf8'));
    writeFileSync(leaseFile(id), JSON.stringify({ ...lease, status: 'verification_failed' }));
    expect(verify(id).passed).toBe(true);
  });

  test('a subdirectory lease with dirty files can still be abandoned on its baseline only', () => {
    writeFileSync(join(pkg, 'notes.txt'), 'dirty\n');
    const { id } = start(pkg, { allow_dirty: true });
    const lease = JSON.parse(readFileSync(leaseFile(id), 'utf8'));
    writeFileSync(leaseFile(id), JSON.stringify({ ...lease, baseline_dirty: ['pkg/notes.txt'], baseline_dirty_hashes: { 'pkg/notes.txt': null } }));
    writeFileSync(join(pkg, 'src/v.mjs'), 'v2\n');
    expect(() => module.abandonAdaptiveRun({ decision_id: id })).toThrow('differs from the recorded baseline');
    git(repo, 'checkout', '--', 'pkg/src');
    expect(module.adaptiveRunStatus(id).runs[0].status).toBe('started');
    expect(module.abandonAdaptiveRun({ decision_id: id }).status).toBe('abandoned');
  });
});
