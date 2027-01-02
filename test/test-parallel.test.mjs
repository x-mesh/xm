import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let repo;
const run = (...args) => {
  const result = spawnSync('node', ['scripts/test-parallel.mjs', ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, TMPDIR: join(repo, 'tmp') } });
  return { code: result.status, output: result.stdout + result.stderr };
};
const addTest = (name, body = '') => writeFileSync(join(repo, name), `import { test } from 'bun:test';\ntest('${name}', () => { ${body} });\n`);

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'xm-test-parallel-'));
  mkdirSync(join(repo, 'scripts'));
  mkdirSync(join(repo, 'tmp'));
  copyFileSync(join(import.meta.dir, '..', 'scripts', 'test-parallel.mjs'), join(repo, 'scripts', 'test-parallel.mjs'));
  addTest('a.test.mjs');
  addTest('b.test.mjs');
  spawnSync('git', ['init', '-q'], { cwd: repo });
  spawnSync('git', ['add', '-A'], { cwd: repo });
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('the run plan names only test files that exist', () => {
  const root = join(import.meta.dir, '..');
  const named = readFileSync(join(root, 'scripts', 'test-parallel.mjs'), 'utf8').match(/^  '[^']+\.test\.mjs'/gm).map((line) => line.trim().slice(1, -1));
  expect(named.length).toBeGreaterThan(0);
  expect(named.filter((file) => !existsSync(join(root, file)))).toEqual([]);
});

test('runs every file and fails when one test fails', () => {
  expect(run()).toMatchObject({ code: 0, output: expect.stringContaining('Ran 2 tests across 2 files.') });
  addTest('실패.test.mjs', "throw new Error('broken');");
  const failed = run();
  expect(failed.code).toBe(1);
  expect(failed.output).toMatch(/^ 2 pass\n 1 fail$/m);
}, 20_000);

test('skips a tracked test file that was deleted without staging', () => {
  rmSync(join(repo, 'b.test.mjs'));
  expect(run()).toMatchObject({ code: 0, output: expect.stringContaining('Ran 1 tests across 1 files.') });
}, 20_000);

test('hands a file selection or another bun option to bun test', () => {
  expect(run('./a.test.mjs')).toMatchObject({ code: 0, output: expect.stringContaining('Ran 1 test across 1 file.') });
  expect(run('--bail', '--test-name-pattern', 'b.test').output).toContain('1 filtered out');
}, 20_000);

const LEAK = "const { mkdtempSync, writeFileSync } = require('node:fs'); const dir = mkdtempSync(require('node:os').tmpdir() + '/leak-'); writeFileSync(dir + '/file', ''); console.log('made ' + dir);";

test('removes what the tests leave in the temporary directory, also after a failure', () => {
  addTest('a.test.mjs', LEAK);
  addTest('b.test.mjs', `${LEAK} throw new Error('broken');`);
  const full = run();
  expect(full.code).toBe(1);
  expect(full.output).toContain(`made ${join(repo, 'tmp')}`);
  expect(readdirSync(join(repo, 'tmp'))).toEqual([]);
  expect(run('--jobs', '0').code).toBe(1);
  expect(readdirSync(join(repo, 'tmp'))).toEqual([]);
  expect(run('./a.test.mjs').output).toContain(`made ${join(repo, 'tmp')}`);
  expect(readdirSync(join(repo, 'tmp'))).toEqual([]);
}, 20_000);

test('the temporary directory of a test is open to other users like /tmp', () => {
  addTest('a.test.mjs', "const mode = require('node:fs').statSync(require('node:os').tmpdir()).mode & 0o7777; if (mode !== 0o1777) throw new Error('mode ' + mode.toString(8));");
  expect(run()).toMatchObject({ code: 0 });
  expect(run('./a.test.mjs')).toMatchObject({ code: 0 });
}, 20_000);

test.each([
  ['SIGINT', 130, []],
  ['SIGTERM', 143, []],
  ['SIGTERM', 143, ['./a.test.mjs']],
])('%s exits with %i, stops the tests and removes the temporary directory (arguments: %j)', async (signal, code, args) => {
  const ready = join(repo, 'ready');
  addTest('a.test.mjs', `${LEAK} const child = require('node:child_process').spawn('sleep', ['12'], { stdio: 'inherit' }); writeFileSync(${JSON.stringify(ready)}, process.pid + ' ' + child.pid + '\\n'); return new Promise((done) => setTimeout(done, 12_000));`);
  const runner = spawn('node', ['scripts/test-parallel.mjs', ...args], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: join(repo, 'tmp') } });
  const exited = new Promise((done) => runner.on('exit', done));
  while (!existsSync(ready) || !readFileSync(ready, 'utf8').endsWith('\n')) await new Promise((done) => setTimeout(done, 20));
  const [bun, descendant] = readFileSync(ready, 'utf8').trim().split(' ').map(Number);
  const started = performance.now();
  runner.kill(signal);
  try {
    expect(await exited).toBe(code);
    expect(performance.now() - started).toBeLessThan(8_000);
    expect(readdirSync(join(repo, 'tmp'))).toEqual([]);
    expect(() => process.kill(bun, 0)).toThrow('ESRCH');
    // A direct run shares the terminal's process group, so only a full run stops what the tests started.
    if (!args.length) expect(spawnSync('ps', ['-o', 'stat=', '-p', String(descendant)], { encoding: 'utf8' }).stdout.trim()).toMatch(/^Z?$|^Z/);
  } finally {
    try { process.kill(descendant, 'SIGKILL'); } catch { /* already stopped */ }
  }
}, 20_000);

test('a test process that ends while the signal is handled does not change the exit code', async () => {
  const ready = join(repo, 'ready');
  addTest('a.test.mjs', `require('node:fs').writeFileSync(${JSON.stringify(ready)}, ''); return new Promise((done) => setTimeout(done, 12_000));`);
  const preload = join(repo, 'end-first.mjs');
  writeFileSync(preload, `import { spawnSync } from 'node:child_process';
const kill = process.kill.bind(process);
const state = (pid) => spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
process.kill = (pid, signal) => {
  kill(pid, 'SIGKILL');
  while (!/^Z|^$/.test(state(-pid)));
  return kill(pid, signal);
};
`);
  const runner = spawn('node', ['--import', preload, 'scripts/test-parallel.mjs'], { cwd: repo, stdio: 'ignore', env: { ...process.env, TMPDIR: join(repo, 'tmp') } });
  const exited = new Promise((done) => runner.on('exit', done));
  while (!existsSync(ready)) await new Promise((done) => setTimeout(done, 20));
  runner.kill('SIGINT');
  expect(await exited).toBe(130);
  expect(readdirSync(join(repo, 'tmp'))).toEqual([]);
}, 20_000);
