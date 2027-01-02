/**
 * x-memory CLI integration tests — black-box via spawnSync
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const CLI_PATH = join(import.meta.dirname, '..', 'x-memory', 'lib', 'x-memory-cli.mjs');
let TEST_DIR;

function run(args, opts = {}) {
  return spawnSync('node', [CLI_PATH, ...args], {
    cwd: opts.cwd || TEST_DIR,
    env: { ...process.env, X_MEMORY_ROOT: join(TEST_DIR, '.xm', 'memory'), NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 10000,
  });
}

beforeAll(() => {
  TEST_DIR = mkdtempSync(join(tmpdir(), 'xmem-cli-'));
});

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
});

// ── help ─────────────────────────────────────────────────────────────

describe('help', () => {
  test('shows help with no args', () => {
    const r = run([]);
    expect(r.stdout).toContain('x-memory');
    expect(r.stdout).toContain('Commands:');
    expect(r.status).toBe(0);
  });

  test('shows help with --help', () => {
    const r = run(['--help']);
    expect(r.stdout).toContain('save');
    expect(r.status).toBe(0);
  });
});

// ── unknown command ──────────────────────────────────────────────────

describe('unknown command', () => {
  test('exits with error for unknown command', () => {
    const r = run(['foobar']);
    expect(r.stderr).toContain('Unknown command');
    expect(r.status).toBe(1);
  });
});

// ── save ─────────────────────────────────────────────────────────────

describe('save', () => {
  test('saves a decision', () => {
    const r = run(['save', 'JWT Auth Decision', '--type', 'decision', '--why', 'Stateless scaling', '--tags', 'auth,jwt']);
    expect(r.stdout).toContain('Saved: mem-001');
    expect(r.stdout).toContain('JWT Auth Decision');
    expect(r.status).toBe(0);
  });

  test('saves a pattern', () => {
    const r = run(['save', 'Middleware Chain', '--type', 'pattern', '--tags', 'middleware']);
    expect(r.stdout).toContain('Saved: mem-002');
    expect(r.status).toBe(0);
  });

  test('saves a failure', () => {
    const r = run(['save', 'Redis Timeout', '--type', 'failure', '--why', 'Connection pool exhausted']);
    expect(r.stdout).toContain('Saved: mem-003');
    expect(r.status).toBe(0);
  });

  test('fails without --type', () => {
    const r = run(['save', 'No Type']);
    expect(r.stderr).toContain('--type is required');
    expect(r.status).toBe(1);
  });

  test('fails without title', () => {
    const r = run(['save']);
    expect(r.stderr).toContain('Usage');
    expect(r.status).toBe(1);
  });
});

// ── list ─────────────────────────────────────────────────────────────

describe('list', () => {
  test('lists all memories', () => {
    const r = run(['list']);
    expect(r.stdout).toContain('3 memories');
    expect(r.stdout).toContain('mem-001');
    expect(r.stdout).toContain('mem-002');
    expect(r.stdout).toContain('mem-003');
  });

  test('filters by type', () => {
    const r = run(['list', '--type', 'decision']);
    expect(r.stdout).toContain('1 decisions');
    expect(r.stdout).toContain('JWT Auth Decision');
  });

  test('filters by tag', () => {
    const r = run(['list', '--tag', 'auth']);
    expect(r.stdout).toContain('mem-001');
    expect(r.stdout).not.toContain('mem-002');
  });
});

// ── show ─────────────────────────────────────────────────────────────

describe('show', () => {
  test('shows memory content', () => {
    const r = run(['show', 'mem-001']);
    expect(r.stdout).toContain('JWT Auth Decision');
    expect(r.stdout).toContain('decision');
    expect(r.stdout).toContain('auth, jwt');
  });

  test('warns for non-existent ID', () => {
    const r = run(['show', 'mem-999']);
    expect(r.stderr).toContain('not found');
  });
});

// ── recall ───────────────────────────────────────────────────────────

describe('recall', () => {
  test('finds by keyword', () => {
    const r = run(['recall', 'auth']);
    expect(r.stdout).toContain('JWT Auth Decision');
  });

  test('finds by tag keyword', () => {
    const r = run(['recall', 'middleware']);
    expect(r.stdout).toContain('Middleware Chain');
  });

  test('shows no results for non-match', () => {
    const r = run(['recall', 'zzzznonexistent']);
    expect(r.stdout).toContain('0 memories found');
  });
});

// ── forget ───────────────────────────────────────────────────────────

describe('forget', () => {
  test('deletes a memory', () => {
    const r = run(['forget', 'mem-003']);
    expect(r.stdout).toContain('Deleted: mem-003');

    const list = run(['list']);
    expect(list.stdout).toContain('2 memories');
    expect(list.stdout).not.toContain('mem-003');
  });

  test('warns for non-existent ID', () => {
    const r = run(['forget', 'mem-999']);
    expect(r.stderr).toContain('not found');
  });
});

// ── stats ────────────────────────────────────────────────────────────

describe('stats', () => {
  test('shows statistics', () => {
    const r = run(['stats']);
    expect(r.stdout).toContain('Statistics');
    expect(r.stdout).toContain('decision');
    expect(r.stdout).toContain('pattern');
    expect(r.stdout).toContain('Total:');
  });
});

// ── export / import roundtrip ────────────────────────────────────────

describe('export / import', () => {
  test('exports to JSON file', () => {
    const outFile = join(TEST_DIR, 'export.json');
    const r = run(['export', '--format', 'json', '--output', outFile]);
    expect(r.stdout).toContain('Exported');
    expect(existsSync(outFile)).toBe(true);

    const data = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(data.index.length).toBe(2); // mem-001 and mem-002 (mem-003 was forgotten)
  });

  test('exports to md (stdout)', () => {
    const r = run(['export', '--format', 'md']);
    expect(r.stdout).toContain('JWT Auth Decision');
    expect(r.stdout).toContain('Middleware Chain');
  });

  test('imports with dedup', () => {
    const outFile = join(TEST_DIR, 'export.json');
    // Import same data — should skip all as duplicates
    const r = run(['import', outFile]);
    expect(r.stdout).toContain('Skipped (duplicate): 2');
    expect(r.stdout).toContain('Imported: 0');
  });

  test('imports into fresh index', () => {
    // Create a new isolated dir for import test
    const freshDir = mkdtempSync(join(tmpdir(), 'xmem-import-'));
    const outFile = join(TEST_DIR, 'export.json');
    const r = spawnSync('node', [CLI_PATH, 'import', outFile], {
      cwd: freshDir,
      env: { ...process.env, X_MEMORY_ROOT: join(freshDir, '.xm', 'memory'), NO_COLOR: '1' },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(r.stdout).toContain('Imported: 2');

    // Verify list works
    const list = spawnSync('node', [CLI_PATH, 'list'], {
      cwd: freshDir,
      env: { ...process.env, X_MEMORY_ROOT: join(freshDir, '.xm', 'memory'), NO_COLOR: '1' },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(list.stdout).toContain('2 memories');
    rmSync(freshDir, { recursive: true, force: true });
  });
});

// ── inject ───────────────────────────────────────────────────────────

describe('inject', () => {
  test('runs without error (may be silent if no matches)', () => {
    const r = run(['inject']);
    expect(r.status).toBe(0);
  });
});

// ── Full flow integration ────────────────────────────────────────────

describe('full flow', () => {
  test('save → list → show → recall → forget → stats', () => {
    const freshDir = mkdtempSync(join(tmpdir(), 'xmem-flow-'));
    const env = { ...process.env, X_MEMORY_ROOT: join(freshDir, '.xm', 'memory'), NO_COLOR: '1' };
    const r = (args) => spawnSync('node', [CLI_PATH, ...args], { cwd: freshDir, env, encoding: 'utf8', timeout: 10000 });

    // Save
    const s1 = r(['save', 'Flow Test', '--type', 'learning', '--tags', 'test,flow', '--why', 'Integration']);
    expect(s1.stdout).toContain('mem-001');

    // List
    const l1 = r(['list']);
    expect(l1.stdout).toContain('1 memories');

    // Show
    const sh1 = r(['show', 'mem-001']);
    expect(sh1.stdout).toContain('Flow Test');

    // Recall
    const rc1 = r(['recall', 'flow']);
    expect(rc1.stdout).toContain('Flow Test');

    // Stats
    const st1 = r(['stats']);
    expect(st1.stdout).toContain('learning');
    expect(st1.stdout).toContain('Total: 1');

    // Forget
    const f1 = r(['forget', 'mem-001']);
    expect(f1.stdout).toContain('Deleted');

    // List after forget
    const l2 = r(['list']);
    expect(l2.stdout).toContain('0 memories');

    rmSync(freshDir, { recursive: true, force: true });
  });
});

// ── plugin-cache layout (regression) ─────────────────────────────────
// Regression for: x-memory-cli crashed with ERR_MODULE_NOT_FOUND in the
// installed plugin cache (memory/<ver>/lib/...) because a top-level
// `import '../../xm/lib/x-trace/trace-writer.mjs'` resolved to a path that
// only exists in the flat source tree. The flat-path tests above never
// caught it. Here we copy x-memory/lib into a dir with NO `xm` sibling —
// faithfully reproducing the versioned-cache layout — and assert the CLI
// still runs (tracing degrades to no-ops) instead of crashing on import.
describe('plugin-cache layout (regression)', () => {
  let CACHE_DIR;
  let CACHE_CLI;

  beforeAll(() => {
    CACHE_DIR = mkdtempSync(join(tmpdir(), 'xmem-cache-'));
    const srcLib = join(import.meta.dirname, '..', 'x-memory', 'lib');
    const dstLib = join(CACHE_DIR, 'lib');
    cpSync(srcLib, dstLib, { recursive: true });
    CACHE_CLI = join(dstLib, 'x-memory-cli.mjs');
  });

  afterAll(() => {
    rmSync(CACHE_DIR, { recursive: true, force: true });
  });

  function runCache(args) {
    return spawnSync('node', [CACHE_CLI, ...args], {
      cwd: CACHE_DIR,
      env: { ...process.env, X_MEMORY_ROOT: join(CACHE_DIR, '.xm', 'memory'), NO_COLOR: '1' },
      encoding: 'utf8',
      timeout: 10000,
    });
  }

  test('no xm/ sibling exists in the replica (layout is faithful)', () => {
    expect(existsSync(join(CACHE_DIR, 'xm'))).toBe(false);
    expect(existsSync(CACHE_CLI)).toBe(true);
  });

  test('list does not crash on missing x-trace module', () => {
    const r = runCache(['list']);
    expect(r.stderr || '').not.toContain('ERR_MODULE_NOT_FOUND');
    expect(r.status).toBe(0);
  });

  test('help and stats run without import crash', () => {
    const h = runCache(['help']);
    expect(h.stderr || '').not.toContain('ERR_MODULE_NOT_FOUND');
    expect(h.status).toBe(0);

    const s = runCache(['stats']);
    expect(s.stderr || '').not.toContain('ERR_MODULE_NOT_FOUND');
    expect(s.status).toBe(0);
  });

  test('save still works when tracing is unavailable', () => {
    const r = runCache(['save', 'Cache Layout Memory', '--type', 'decision', '--why', 'regression guard']);
    expect(r.stderr || '').not.toContain('ERR_MODULE_NOT_FOUND');
    expect(r.stdout).toContain('Saved: mem-001');
    expect(r.status).toBe(0);
  });
});

// ── overlapping commands ─────────────────────────────────────────────

describe('overlapping commands', () => {
  const dirs = [];
  function project() {
    const dir = mkdtempSync(join(tmpdir(), 'xmem-overlap-'));
    dirs.push(dir);
    const root = join(dir, '.xm', 'memory');
    const options = { cwd: dir, env: { ...process.env, X_MEMORY_ROOT: root, NO_COLOR: '1' } };
    return {
      dir, root, index: join(root, 'index.json'), lock: join(root, 'index.json.lock'),
      titles: () => JSON.parse(readFileSync(join(root, 'index.json'), 'utf8')).map((e) => e.title),
      run: (...args) => spawnSync('node', [CLI_PATH, ...args], { ...options, encoding: 'utf8', timeout: 20000 }),
      start: (...args) => new Promise((done) => {
        const child = spawn('node', [CLI_PATH, ...args], options);
        let stderr = '';
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.on('close', (status) => done({ status, stderr }));
      }),
    };
  }
  afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

  test('the first save of a project takes the lock', () => {
    const p = project();
    const r = p.run('save', 'first', '--type', 'decision');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(p.titles()).toEqual(['first']);
  });

  test('simultaneous first saves all stay in the index with their own body', async () => {
    const p = project();
    const titles = Array.from({ length: 8 }, (_, i) => `title-${i}-end`);
    const results = await Promise.all(titles.map((t) => p.start('save', t, '--type', 'decision')));
    expect(results).toEqual(titles.map(() => ({ status: 0, stderr: '' })));
    expect(p.titles().sort()).toEqual(titles);
    for (const { id, title } of JSON.parse(readFileSync(p.index, 'utf8'))) {
      expect(readFileSync(join(p.root, 'memories', `${id}.md`), 'utf8')).toContain(title);
    }
  }, 20000);

  test('save and forget refuse while another process holds the lock', () => {
    const p = project();
    p.run('save', 'kept', '--type', 'decision');
    writeFileSync(p.lock, String(process.pid));
    for (const args of [['save', 'late', '--type', 'decision'], ['forget', 'mem-001']]) {
      const r = p.run(...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(p.lock);
      expect(r.stderr).not.toContain('    at ');
      expect(r.stdout).toBe('');
    }
    expect(p.titles()).toEqual(['kept']);
    expect(existsSync(join(p.root, 'memories', 'mem-001.md'))).toBe(true);
    expect(existsSync(join(p.root, 'memories', 'mem-002.md'))).toBe(false);
    expect(readFileSync(p.lock, 'utf8')).toBe(String(process.pid));
  }, 20000);

  test('import exits with an error when an entry could not be saved', () => {
    const p = project();
    mkdirSync(p.root, { recursive: true });
    writeFileSync(p.lock, String(process.pid));
    const file = join(p.dir, 'in.json');
    writeFileSync(file, JSON.stringify({ index: [{ id: 'mem-001', title: 'x', type: 'decision' }] }));
    const r = p.run('import', file);
    expect(r.stdout).toContain('Errors: 1');
    expect(r.status).toBe(1);
  }, 20000);

  test('a folder that cannot be created is an error, not contention', () => {
    const p = project();
    mkdirSync(join(p.dir, '.xm'));
    writeFileSync(p.root, 'a file where the folder belongs');
    const r = p.run('save', 'x', '--type', 'decision');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/EEXIST|ENOTDIR/);
    expect(r.stderr).not.toContain('contention');
  });

  test('a lock left by a process that just died does not fail the next save', () => {
    const p = project();
    p.run('save', 'before', '--type', 'decision');
    const dead = spawnSync('node', ['-e', '']).pid;
    writeFileSync(p.lock, String(dead));
    const r = p.run('save', 'after', '--type', 'decision');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(p.titles()).toEqual(['before', 'after']);
    expect(existsSync(p.lock)).toBe(false);
  }, 20000);

  test('save and forget leave the index unchanged when the backup cannot be written', () => {
    const p = project();
    p.run('save', 'kept', '--type', 'decision');
    rmSync(`${p.index}.bak`);
    mkdirSync(`${p.index}.bak`);
    const before = readFileSync(p.index, 'utf8');
    for (const args of [['save', 'late', '--type', 'decision'], ['forget', 'mem-001']]) {
      const r = p.run(...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('EISDIR');
      expect(readFileSync(p.index, 'utf8')).toBe(before);
    }
    expect(existsSync(join(p.root, 'memories', 'mem-001.md'))).toBe(true);
  });

  test('a save that cannot replace the index leaves the backup unchanged', () => {
    const p = project();
    p.run('save', 'kept', '--type', 'decision');
    const before = readFileSync(`${p.index}.bak`, 'utf8');
    mkdirSync(`${p.index}.tmp`);
    const r = p.run('save', 'late', '--type', 'decision');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('EISDIR');
    expect(readFileSync(`${p.index}.bak`, 'utf8')).toBe(before);
    expect(p.titles()).toEqual(['kept']);
  });

  test.each([300, 1500])('a lock that this user cannot read is waited for (held %i ms)', async (heldMs) => {
    const p = project();
    chmodSync(p.dir, 0o777);
    const target = join(p.dir, 'shared.json');
    const lock = `${target}.lock`;
    writeFileSync(lock, String(process.pid));
    chmodSync(lock, 0o000);
    const module = new URL('../x-build/lib/x-build/json-file.mjs', import.meta.url).href;
    // root can read every file, so the child drops to another user first.
    const script = `import { withFileLock } from ${JSON.stringify(module)};
      if (process.getuid() === 0) process.setuid(65534);
      console.log('ready');
      withFileLock(${JSON.stringify(target)}, () => console.log('acquired'));`;
    const child = spawn('node', ['--input-type=module', '-e', script]);
    let output = '';
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.stdout.on('data', (chunk) => {
      if (!output.includes('ready')) setTimeout(() => rmSync(lock), heldMs);
      output += chunk;
    });
    const status = await new Promise((done) => child.on('close', done));
    expect(output).toBe('ready\nacquired\n');
    expect(status).toBe(0);
  }, 20000);

  test('read commands do not create the index', () => {
    const p = project();
    for (const args of [['list'], ['stats'], ['recall', 'x'], ['show', 'mem-001'], ['inject'], ['export']]) {
      expect(p.run(...args).status).toBe(0);
    }
    expect(existsSync(p.index)).toBe(false);
  });
});
