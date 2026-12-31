import { afterAll, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { utimesSync } from 'node:fs';
import { withFileLock, withFileLockAsync } from '../x-build/lib/x-build/json-file.mjs';

const REPO = join(import.meta.dir, '..');
const SAVES = 25;
const roots = [];
test('a dead recovery owner does not wedge the next writer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xm-dead-reaper-'));
  roots.push(dir);
  const path = join(dir, 'config.json');
  for (const suffix of ['.lock', '.lock.reap']) {
    writeFileSync(path + suffix, '99999999');
    utimesSync(path + suffix, 1, 1);
  }
  expect(withFileLock(path, () => 'saved')).toBe('saved');
  expect(readdirSync(dir)).toEqual([]);
});

test('an old lock without a readable owner does not wedge the next writer', () => {
  for (const [lock, reap] of [['', null], ['not-a-pid', null], ['', '']]) {
    const dir = mkdtempSync(join(tmpdir(), 'xm-ownerless-lock-'));
    roots.push(dir);
    const path = join(dir, 'config.json');
    for (const [suffix, body] of [['.lock', lock], ['.lock.reap', reap]]) {
      if (body === null) continue;
      writeFileSync(path + suffix, body);
      utimesSync(path + suffix, 1, 1);
    }
    expect(withFileLock(path, () => 'saved')).toBe('saved');
    expect(readdirSync(dir)).toEqual([]);
  }
});

test('a fresh lock without an owner yet is not reclaimed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xm-new-lock-'));
  roots.push(dir);
  const path = join(dir, 'config.json');
  writeFileSync(path + '.lock', '');
  expect(() => withFileLock(path, () => {})).toThrow('could not acquire lock');
  expect(readdirSync(dir)).toEqual(['config.json.lock']);
});

test('async lock holds until callback settlement and releases on rejection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xm-async-lock-'));
  roots.push(dir);
  const path = join(dir, 'config.json');
  let reject;
  const first = withFileLockAsync(path, () => new Promise((_, fail) => { reject = fail; }));
  expect(readdirSync(dir)).toContain('config.json.lock');
  const second = withFileLockAsync(path, () => 'next');
  reject(new Error('failed callback'));
  await expect(first).rejects.toThrow('failed callback');
  expect(await second).toBe('next');
  expect(readdirSync(dir)).toEqual([]);
});
test('an old lock belonging to a live process is not reclaimed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xm-live-lock-'));
  roots.push(dir);
  const path = join(dir, 'config.json');
  writeFileSync(path + '.lock', String(process.pid));
  utimesSync(path + '.lock', 1, 1);
  expect(() => withFileLock(path, () => {})).toThrow('could not acquire lock');
  expect(readFileSync(path + '.lock', 'utf8')).toBe(String(process.pid));
});
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

// Each writer saves its own keys and prints those whose save reported success.
const WRITERS = {
  shared: `const { writeSharedConfig } = await import(REPO + '/xm/lib/shared-config.mjs');
    save = (key) => writeSharedConfig(key, key, { global: true });`,
  set: `const { cmdConfig } = await import(REPO + '/xm/lib/shared-config.mjs');
    console.log = () => {};
    save = (key) => cmdConfig(['set', key, key], { global: true });`,
  panel: `const { savePanelConfig } = await import(REPO + '/xm/lib/x-panel/core.mjs');
    save = (key) => savePanelConfig({ [key]: key }, { global: true });`,
  mode: `const { cmdMode } = await import(REPO + '/xm/lib/x-build/misc.mjs');
    console.log = () => {};
    save = () => cmdMode(['normal']);`,
  registry: `const { registerProject } = await import(REPO + '/xm/lib/x-projects-registry.mjs');
    const { mkdirSync } = await import('node:fs');
    save = (key) => { mkdirSync(process.env.HOME + '/' + key + '/.xm', { recursive: true }); registerProject(process.env.HOME + '/' + key); };`,
};

function startWriter(home, kind, name) {
  const script = `const REPO = ${JSON.stringify(REPO)}; let save; const saved = []; const failed = [];
    ${WRITERS[kind]}
    process.stdout.write('ready\\n');
    await new Promise((go) => process.stdin.once('data', go));
    for (let i = 0; i < ${SAVES}; i++) {
      const key = ${JSON.stringify(name)} + i;
      try { await save(key); saved.push(key); } catch (error) { failed.push(error.message); }
    }
    process.stdout.write(JSON.stringify({ saved, failed }));
    process.exit(0);`;
  const env = { ...process.env, HOME: home, X_PANEL_GLOBAL_ROOT: join(home, '.xm') };
  delete env.XM_ROOT;
  const child = spawn('node', ['--input-type=module', '-e', script], { cwd: home, env, stdio: ['pipe', 'pipe', 'inherit'] });
  let output = '';
  let ready;
  const isReady = new Promise((done) => { ready = done; });
  child.stdout.on('data', (chunk) => { output += chunk; if (output.startsWith('ready\n')) ready(); });
  const result = new Promise((done, fail) => child.on('close', (code) => (code === 0 ? done(JSON.parse(output.slice(6))) : fail(new Error(`writer ${kind} exited with ${code}: ${output}`)))));
  return { isReady, go: () => child.stdin.end('go'), result };
}

async function race(kinds) {
  const home = mkdtempSync(join(tmpdir(), 'xm-saves-'));
  roots.push(home);
  mkdirSync(join(home, '.xm'));
  const writers = kinds.map((kind, i) => startWriter(home, kind, `${kind}${i}_`));
  await Promise.all(writers.map((writer) => writer.isReady));
  writers.forEach((writer) => writer.go());
  const results = await Promise.all(writers.map((writer) => writer.result));
  return { home, results, read: (file) => JSON.parse(readFileSync(join(home, '.xm', file), 'utf8')), leftovers: () => readdirSync(join(home, '.xm')).filter((name) => /\.(tmp|lock)$/.test(name)) };
}

describe('concurrent saves', () => {
  test('every command that writes config.json keeps the keys of the others', async () => {
    const { results, read, leftovers } = await race(['shared', 'set', 'panel', 'mode']);
    expect(results.flatMap((result) => result.failed)).toEqual([]);
    const config = read('config.json');
    const [shared, set, panel] = results.map((result) => result.saved);
    expect([...shared, ...set].filter((key) => config[key] !== key)).toEqual([]);
    expect(panel.filter((key) => config.panel[key] !== key)).toEqual([]);
    expect(config.mode).toBe('normal');
    expect(leftovers()).toEqual([]);
  }, 30_000);

  test('every registered project stays in the registry', async () => {
    const { home, results, read, leftovers } = await race(['registry', 'registry', 'registry']);
    expect(results.flatMap((result) => result.failed)).toEqual([]);
    const paths = new Set(read('projects.json').projects.map((project) => project.path));
    expect(results.flatMap((result) => result.saved).filter((key) => !paths.has(join(home, key)))).toEqual([]);
    expect(leftovers()).toEqual([]);
  }, 30_000);
});

test('a registered project is confirmed without the lock, so a hook never waits for a writer', async () => {
  const { home } = await race(['registry']);
  writeFileSync(join(home, '.xm', 'projects.json.lock'), 'held');
  const script = `const { ensureRegistered } = await import(${JSON.stringify(join(REPO, 'xm/lib/x-projects-registry.mjs'))}); process.stdout.write(ensureRegistered(${JSON.stringify(join(home, 'registry0_0'))}).action);`;
  const child = Bun.spawnSync(['node', '--input-type=module', '-e', script], { env: { ...process.env, HOME: home } });
  expect(child.stdout.toString()).toBe('unchanged');
});
