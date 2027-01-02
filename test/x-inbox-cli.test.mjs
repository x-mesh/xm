/**
 * x-inbox-cli.mjs — end-to-end CLI coverage for the t11 transport migration:
 * `xm toss ... --json` must capture + write the outbox and print an MCP call
 * payload WITHOUT ever touching the network, and `xm inbox record` must be
 * the only way a pin_id/memory_id lands back in a ledger file afterward.
 *
 * Runs the actual CLI script (`node x-inbox-cli.mjs <sub> ...`) in a real
 * subprocess with HOME redirected to a disposable temp dir, mirroring
 * x-inbox-target.test.mjs / x-inbox-toss.test.mjs's isolation pattern — this
 * also means these tests never touch the developer's real ~/.xm/projects.json
 * or this repo's own .xm/outbox / .xm/inbox.
 */
import { describe, test, expect } from 'bun:test';
import { spawnSync, spawn } from 'node:child_process';
import {
  mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(__dirname, '..', 'xm', 'lib', 'x-inbox-cli.mjs');

function writeRegistry(home, projects) {
  const dir = join(home, '.xm');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'projects.json'),
    JSON.stringify({ version: 1, updated_at: new Date().toISOString(), projects }, null, 2) + '\n',
  );
}

function makeEntry(id, path, overrides = {}) {
  return {
    id,
    path,
    name: id,
    added_at: '2026-07-19T00:00:00.000Z',
    last_seen: '2026-07-19T00:00:00.000Z',
    tags: [],
    archived: false,
    ...overrides,
  };
}

function runCli(args, { home, cwd }) {
  const r = spawnSync('node', [CLI_PATH, ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home },
    cwd,
    timeout: 10000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function runCliAsync(args, { home, cwd }) {
  return new Promise((resolveRun, reject) => {
    const child = spawn('node', [CLI_PATH, ...args], { env: { ...process.env, HOME: home }, cwd });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (status) => resolveRun({ status, stdout, stderr }));
  });
}

describe('xm inbox help', () => {
  test('documents the separate start and completion commands', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      const { status, stdout, stderr } = runCli(['help'], { home, cwd: projectDir });

      expect(status).toBe(0);
      expect(stderr).toBe('');
      expect(stdout).toContain('xm inbox take <id>');
      expect(stdout).toContain('xm inbox resolve <id>');
      expect(stdout).toContain('alias: done');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe('xm toss --json — capture only, zero network, prints MCP payload', () => {
  test('writes the outbox with an empty mem_mesh and prints add first; record then prints a pin_add naming the memory', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const targetDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-target-'));
    const senderDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-sender-'));
    try {
      mkdirSync(join(targetDir, '.xm'), { recursive: true });
      // Fix the target's mem-mesh identity to "git-kit" (see the identical
      // comment in x-inbox-toss.test.mjs) so mem_mesh_project_id below is
      // deterministic instead of falling back to a temp-dir basename.
      mkdirSync(join(targetDir, '.mem-mesh'), { recursive: true });
      writeFileSync(join(targetDir, '.mem-mesh', 'project-id'), 'git-kit\n');
      writeRegistry(home, [makeEntry('git-kit', targetDir)]);

      const { status, stdout, stderr } = runCli([
        'toss', 'git-kit', 'land reports paused as ok',
        '--command', 'GK_AGENT=1 git-kit land',
        '--output', 'state: ok\n',
        '--fix', 'check the state-collapse branch',
        '--json',
      ], { home, cwd: senderDir });

      expect(status).toBe(0);
      expect(stderr).toBe('');
      const parsed = JSON.parse(stdout);

      expect(parsed.ok).toBe(true);
      expect(parsed.mem_mesh_project_id).toBe('git-kit');
      expect(parsed.item_id).toMatch(/^toss-\d{8}-[a-f0-9]{8}$/);
      expect(Object.keys(parsed.mcp_calls)).toEqual(['add']);
      expect(parsed.mcp_calls.add.project_id).toBe('git-kit');
      expect(parsed.mcp_calls.add.category).toBe('bug');
      expect(JSON.parse(parsed.mcp_calls.add.content).id).toBe(parsed.item_id);

      expect(existsSync(parsed.outbox_path)).toBe(true);
      const onDisk = JSON.parse(readFileSync(parsed.outbox_path, 'utf8'));
      expect(onDisk.mem_mesh).toEqual({});

      const memoryId = 'bdb31993-d22e-425e-8e7e-03d5dad2f126';
      const recorded = runCli(['record', parsed.item_id, '--memory-id', memoryId, '--json'], { home, cwd: senderDir });
      expect(recorded.status).toBe(0);
      expect(JSON.parse(recorded.stdout).mcp_calls).toEqual({
        pin_add: {
          content: `${parsed.item_id} — land reports paused as ok · memory ${memoryId}`,
          project_id: 'git-kit',
          tags: ['inbox', parsed.item_id],
          importance: 3,
        },
      });

      const pinned = runCli(['record', parsed.item_id, '--pin-id', 'pin-1', '--json'], { home, cwd: senderDir });
      expect(JSON.parse(pinned.stdout).mcp_calls).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(targetDir, { recursive: true, force: true });
      rmSync(senderDir, { recursive: true, force: true });
    }
  });

  test('unregistered target: non-zero exit, --json still prints a structured reason', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const senderDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-sender-'));
    try {
      writeRegistry(home, []);

      const { status, stdout } = runCli([
        'toss', 'totally-unknown-xyz', 'title',
        '--command', 'cmd', '--output', 'out', '--fix', 'fix', '--json',
      ], { home, cwd: senderDir });

      expect(status).toBe(1);
      const parsed = JSON.parse(stdout);
      expect(parsed.ok).toBe(false);
      expect(parsed.reason).toBe('unregistered');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(senderDir, { recursive: true, force: true });
    }
  });
});

describe('xm toss --remote — a target with no checkout on this machine', () => {
  test('addresses the mem-mesh project id directly, and still refuses it without --remote', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const senderDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-sender-'));
    try {
      writeRegistry(home, []);
      const args = ['toss', 'term-mesh', 'title', '--command', 'cmd', '--output', 'out', '--fix', 'fix', '--json'];

      const local = runCli(args, { home, cwd: senderDir });
      expect(local.status).toBe(1);
      expect(JSON.parse(local.stdout).reason).toBe('unregistered');

      const remote = runCli([...args, '--remote'], { home, cwd: senderDir });
      expect(remote.status).toBe(0);
      const parsed = JSON.parse(remote.stdout);
      expect(parsed.mem_mesh_project_id).toBe('term-mesh');
      expect(parsed.mcp_calls.add.project_id).toBe('term-mesh');
      const onDisk = JSON.parse(readFileSync(parsed.outbox_path, 'utf8'));
      expect(onDisk.delivery_target_project).toBe('term-mesh');

      const recorded = runCli(['record', parsed.item_id, '--memory-id', 'mem-12345678', '--json'], { home, cwd: senderDir });
      expect(JSON.parse(recorded.stdout).mcp_calls.pin_add.project_id).toBe('term-mesh');

      const bad = runCli(['toss', 'not a/valid id', 'title', '--command', 'cmd', '--output', 'out', '--fix', 'fix', '--remote', '--json'], { home, cwd: senderDir });
      expect(bad.status).toBe(1);
      expect(JSON.parse(bad.stdout).reason).toBe('invalid_remote_id');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(senderDir, { recursive: true, force: true });
    }
  });
});

describe('xm inbox record — the only write-back path for pin_id/memory_id (t11)', () => {
  test('round trip: toss --json, then record --pin-id/--memory-id into the same outbox item', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const targetDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-target-'));
    const senderDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-sender-'));
    try {
      mkdirSync(join(targetDir, '.xm'), { recursive: true });
      writeRegistry(home, [makeEntry('git-kit', targetDir)]);

      const tossOut = runCli([
        'toss', 'git-kit', 'title',
        '--command', 'cmd', '--output', 'out', '--fix', 'fix', '--json',
      ], { home, cwd: senderDir });
      const { item_id: itemId } = JSON.parse(tossOut.stdout);

      const recordOut = runCli([
        'record', itemId, '--pin-id', 'pin-abc', '--memory-id', 'mem-xyz', '--json',
      ], { home, cwd: senderDir });

      expect(recordOut.status).toBe(0);
      const parsed = JSON.parse(recordOut.stdout);
      expect(parsed.ok).toBe(true);
      expect(parsed.item.mem_mesh).toEqual({ pin_id: 'pin-abc', memory_id: 'mem-xyz' });

      const outboxFile = join(senderDir, '.xm', 'outbox', `${itemId}.json`);
      const onDisk = JSON.parse(readFileSync(outboxFile, 'utf8'));
      expect(onDisk.mem_mesh).toEqual({ pin_id: 'pin-abc', memory_id: 'mem-xyz' });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(targetDir, { recursive: true, force: true });
      rmSync(senderDir, { recursive: true, force: true });
    }
  });

  test('--scope inbox writes into .xm/inbox instead of .xm/outbox', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      const inboxDir = join(projectDir, '.xm', 'inbox');
      mkdirSync(inboxDir, { recursive: true });
      writeFileSync(join(inboxDir, 'toss-renotify-item.json'), JSON.stringify({
        id: 'toss-renotify-item',
        from_project: 'other-project',
        to_project: 'this-project',
        created_at: '2026-07-19T00:00:00.000Z',
        status: 'delivered',
        title: 'renotify me',
        why: '',
        repro: { command: 'cmd', output: 'out', truncated: false },
        anchors: { from_commit: null, to_files: [] },
        fix_direction: 'fix',
        mem_mesh: { pin_id: 'pin-old-dead' },
      }, null, 2));

      const recordOut = runCli([
        'record', 'toss-renotify-item', '--pin-id', 'pin-new', '--scope', 'inbox', '--json',
      ], { home, cwd: projectDir });

      expect(recordOut.status).toBe(0);
      const parsed = JSON.parse(recordOut.stdout);
      expect(parsed.item.mem_mesh.pin_id).toBe('pin-new');

      const onDisk = JSON.parse(readFileSync(join(inboxDir, 'toss-renotify-item.json'), 'utf8'));
      expect(onDisk.mem_mesh.pin_id).toBe('pin-new');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('unknown id: exit 1, clear error, no crash', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      mkdirSync(join(projectDir, '.xm', 'outbox'), { recursive: true });

      const recordOut = runCli([
        'record', 'does-not-exist', '--pin-id', 'pin-1',
      ], { home, cwd: projectDir });

      expect(recordOut.status).toBe(1);
      expect(recordOut.stderr).toMatch(/does-not-exist/);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('neither --pin-id nor --memory-id given: usage error, no write', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      const recordOut = runCli(['record', 'some-id'], { home, cwd: projectDir });
      expect(recordOut.status).toBe(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe('xm inbox list — never attempts network pin reconciliation (t11)', () => {
  test('lists local items with no pin-reconcile side effects, even with a stale pin_id', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      const inboxDir = join(projectDir, '.xm', 'inbox');
      mkdirSync(inboxDir, { recursive: true });
      writeFileSync(join(inboxDir, 'toss-item.json'), JSON.stringify({
        id: 'toss-item',
        from_project: 'other-project',
        to_project: 'this-project',
        created_at: '2026-07-19T00:00:00.000Z',
        status: 'delivered',
        title: 'some report',
        why: '',
        repro: { command: 'cmd', output: 'out', truncated: false },
        anchors: { from_commit: null, to_files: [] },
        fix_direction: 'fix',
        mem_mesh: { pin_id: 'pin-nonexistent' },
      }, null, 2));

      const { status, stdout, stderr } = runCli(['list', '--json'], { home, cwd: projectDir });

      expect(status).toBe(0);
      expect(stderr).toBe('');
      const { items } = JSON.parse(stdout);
      expect(items).toHaveLength(1);
      expect(items[0].id).toBe('toss-item');
      // The pin_id is exactly what was on disk — list never queried or mutated it.
      expect(items[0].mem_mesh.pin_id).toBe('pin-nonexistent');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe('xm inbox take / resolve — start and completion are separate', () => {
  test('take writes in_progress; resolve writes terminal resolved status exposed by list --json', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      const inboxDir = join(projectDir, '.xm', 'inbox');
      mkdirSync(inboxDir, { recursive: true });
      const itemPath = join(inboxDir, 'toss-state.json');
      writeFileSync(itemPath, JSON.stringify({
        id: 'toss-state', from_project: 'sender', to_project: 'receiver',
        created_at: '2026-07-21T00:00:00.000Z', status: 'delivered', title: 'state split', why: '',
        repro: { command: 'cmd', output: 'out', truncated: false }, anchors: { to_files: [] },
        fix_direction: 'fix', mem_mesh: {},
      }, null, 2));

      expect(runCli(['take', 'toss-state'], { home, cwd: projectDir }).status).toBe(0);
      expect(JSON.parse(readFileSync(itemPath, 'utf8')).status).toBe('in_progress');

      const resolved = runCli(['done', 'toss-state', '--summary', 'fixed the collapse branch', '--verification', 'bun test test/land.test.mjs', '--json'], { home, cwd: projectDir });
      expect(resolved.status).toBe(0);
      expect(JSON.parse(resolved.stdout).item.status).toBe('resolved');
      const listed = JSON.parse(runCli(['list', '--json'], { home, cwd: projectDir }).stdout);
      expect(listed.items[0].status).toBe('resolved');
      expect(typeof listed.items[0].resolved_at).toBe('string');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe('xm inbox terminal receipt CLI idempotency', () => {
  test('a repeated resolve returns the original immutable receipt payload; take cannot reopen it', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      const inbox = join(projectDir, '.xm', 'inbox');
      mkdirSync(inbox, { recursive: true });
      writeFileSync(join(inbox, 'toss-terminal-repeat.json'), JSON.stringify({
        id: 'toss-terminal-repeat', from_project: 'sender-mesh', to_project: 'receiver-mesh',
        created_at: '2026-07-24T00:00:00.000Z', status: 'delivered', title: 'repeat safely',
        why: '', repro: { command: 'cmd', output: 'out', truncated: false },
        anchors: { from_commit: null, to_files: [] }, fix_direction: 'fix', mem_mesh: {},
      }, null, 2));

      const first = runCli(['resolve', 'toss-terminal-repeat', '--summary', 'fixed', '--verification', 'bun test', '--json'], { home, cwd: projectDir });
      const second = runCli(['resolve', 'toss-terminal-repeat', '--json'], { home, cwd: projectDir });
      expect(first.status).toBe(0);
      expect(second.status).toBe(0);
      expect(JSON.parse(second.stdout).mcp_calls).toEqual(JSON.parse(first.stdout).mcp_calls);

      const takeTerminal = runCli(['take', 'toss-terminal-repeat'], { home, cwd: projectDir });
      expect(takeTerminal.status).toBe(0);
      const onDisk = JSON.parse(readFileSync(join(inbox, 'toss-terminal-repeat.json'), 'utf8'));
      expect(onDisk.status).toBe('resolved');
      expect(onDisk.receipt.summary).toBe('fixed');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('concurrent resolve/drop choose exactly one terminal state and one immutable receipt', async () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      const inbox = join(projectDir, '.xm', 'inbox');
      mkdirSync(inbox, { recursive: true });
      writeFileSync(join(inbox, 'toss-terminal-race.json'), JSON.stringify({
        id: 'toss-terminal-race', from_project: 'sender-mesh', to_project: 'receiver-mesh',
        created_at: '2026-07-24T00:00:00.000Z', status: 'delivered', title: 'race safely',
        why: '', repro: { command: 'cmd', output: 'out', truncated: false },
        anchors: { from_commit: null, to_files: [] }, fix_direction: 'fix', mem_mesh: {},
      }, null, 2));
      const commands = Array.from({ length: 30 }, (_, i) => (i % 2
        ? ['resolve', 'toss-terminal-race', '--summary', 'fixed', '--verification', 'bun test', '--json']
        : ['drop', 'toss-terminal-race', '--summary', 'not our layer', '--json']));
      const results = await Promise.all(commands.map((args) => runCliAsync(args, { home, cwd: projectDir })));
      // Exactly one state wins; same-state callers may then be idempotent 0,
      // opposite-state callers must reject rather than create another receipt.
      expect(results.some((result) => result.status === 0)).toBe(true);
      const item = JSON.parse(readFileSync(join(inbox, 'toss-terminal-race.json'), 'utf8'));
      expect(['resolved', 'dismissed']).toContain(item.status);
      expect(item.receipt.terminal_state).toBe(item.status);
      const receiptFiles = readdirSync(join(projectDir, '.xm', 'receipts')).filter((file) => file.includes('toss-terminal-race'));
      expect(receiptFiles).toHaveLength(1);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe('xm inbox materialize — memory body to local inbox only', () => {
  test('materializes once, is idempotent, and rejects a wrong target without writes', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      mkdirSync(join(projectDir, '.mem-mesh'), { recursive: true });
      writeFileSync(join(projectDir, '.mem-mesh', 'project-id'), 'receiver\n');
      const payload = {
        id: 'memory-item', from_project: 'sender', to_project: 'receiver',
        created_at: '2026-07-20T00:00:00.000Z', status: 'captured', title: 'report', why: '',
        repro: { command: 'cmd', output: 'out', truncated: false }, anchors: { to_files: [] },
        fix_direction: 'fix', mem_mesh: {},
      };
      const first = runCli(['materialize', '--content', JSON.stringify(payload), '--memory-id', 'mem-1', '--json'], { home, cwd: projectDir });
      expect(first.status).toBe(0);
      expect(JSON.parse(first.stdout).created).toBe(true);
      const second = runCli(['materialize', '--content', JSON.stringify(payload), '--json'], { home, cwd: projectDir });
      expect(second.status).toBe(0);
      expect(JSON.parse(second.stdout).created).toBe(false);
      expect(JSON.parse(readFileSync(join(projectDir, '.xm', 'inbox', 'memory-item.json'), 'utf8')).status).toBe('delivered');

      const wrong = runCli(['materialize', '--content', JSON.stringify({ ...payload, id: 'wrong-item', to_project: 'other' }), '--json'], { home, cwd: projectDir });
      expect(wrong.status).toBe(1);
      expect(JSON.parse(wrong.stdout).reason).toBe('rejected');
      expect(existsSync(join(projectDir, '.xm', 'inbox', 'wrong-item.json'))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('--content-file reads the body from disk, and an unreadable path writes nothing', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      mkdirSync(join(projectDir, '.mem-mesh'), { recursive: true });
      writeFileSync(join(projectDir, '.mem-mesh', 'project-id'), 'receiver\n');
      // A body whose repro carries nested quotes — the case that made passing
      // this as a shell argument lossy in the first place.
      const payload = {
        id: 'file-item', from_project: 'sender', to_project: 'receiver',
        created_at: '2026-07-20T00:00:00.000Z', status: 'captured', title: 'report', why: '',
        repro: { command: 'python3 -c "print(\\"x\\")"', output: 'line1\nline2\n', truncated: false },
        anchors: { to_files: [] }, fix_direction: 'fix', mem_mesh: {},
      };
      const bodyPath = join(projectDir, 'body.json');
      writeFileSync(bodyPath, JSON.stringify(payload));

      const ok = runCli(['materialize', '--content-file', bodyPath, '--pin-id', 'pin-1', '--json'], { home, cwd: projectDir });
      expect(ok.status).toBe(0);
      const created = JSON.parse(ok.stdout);
      expect(created.created).toBe(true);
      // The repro must survive the trip byte-for-byte.
      expect(created.item.repro.command).toBe(payload.repro.command);
      expect(created.item.repro.output).toBe(payload.repro.output);
      expect(created.item.mem_mesh.pin_id).toBe('pin-1');

      const missing = runCli(['materialize', '--content-file', join(projectDir, 'absent.json'), '--json'], { home, cwd: projectDir });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('failed to read --content-file');
      expect(readdirSync(join(projectDir, '.xm', 'inbox'))).toEqual(['file-item.json']);

      const neither = runCli(['materialize', '--json'], { home, cwd: projectDir });
      expect(neither.status).toBe(2);
      expect(neither.stderr).toContain('--content-file');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('--search-file picks the body by toss id from a raw search response, without manual decoding', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      mkdirSync(join(projectDir, '.mem-mesh'), { recursive: true });
      writeFileSync(join(projectDir, '.mem-mesh', 'project-id'), 'receiver\n');
      const payload = {
        id: 'toss-20261118-50dd3e62', from_project: 'sender', to_project: 'receiver',
        created_at: '2026-11-18T00:46:42.947Z', status: 'captured', title: '한도 수집 추가', why: '',
        repro: { command: 'grep -rnE "oauth/usage|rateLimits/read" src', output: 'a.go:25:\turl = "https://x"\nexit=0\n', truncated: false },
        anchors: { to_files: [] }, fix_direction: 'fix', mem_mesh: {},
      };
      // The exact shape mem-mesh search returns: body serialized into `content`,
      // next to an unrelated memory that merely mentions the toss id.
      const response = {
        results: [
          { id: 'mem-other', content: `note about ${payload.id}`, project_id: 'receiver' },
          { id: 'mem-body', content: JSON.stringify(payload), project_id: 'receiver', tags: ['inbox'] },
        ],
        total: 2,
      };
      const searchPath = join(projectDir, 'search.json');
      writeFileSync(searchPath, JSON.stringify(response));

      const ok = runCli(['materialize', '--search-file', searchPath, '--toss-id', payload.id, '--pin-id', 'pin-1', '--json'], { home, cwd: projectDir });
      expect(ok.status).toBe(0);
      const created = JSON.parse(ok.stdout);
      expect(created.created).toBe(true);
      expect(created.item.repro.command).toBe(payload.repro.command);
      expect(created.item.repro.output).toBe(payload.repro.output);
      expect(created.item.mem_mesh).toEqual({ memory_id: 'mem-body', pin_id: 'pin-1' });

      // A bare results array is accepted too, and duplicates of one body are one delivery.
      const barePath = join(projectDir, 'bare.json');
      writeFileSync(barePath, JSON.stringify([response.results[1], { ...response.results[1], id: 'mem-dup' }]));
      const bare = runCli(['materialize', '--search-file', barePath, '--toss-id', payload.id, '--json'], { home, cwd: projectDir });
      expect(bare.status).toBe(0);
      expect(JSON.parse(bare.stdout).created).toBe(false);

      const noMatch = runCli(['materialize', '--search-file', searchPath, '--toss-id', 'toss-absent', '--json'], { home, cwd: projectDir });
      expect(noMatch.status).toBe(1);
      expect(JSON.parse(noMatch.stdout).message).toContain('toss-absent');

      const conflictPath = join(projectDir, 'conflict.json');
      writeFileSync(conflictPath, JSON.stringify({
        results: [
          { id: 'mem-a', content: JSON.stringify({ ...payload, id: 'toss-x' }) },
          { id: 'mem-b', content: JSON.stringify({ ...payload, id: 'toss-x', title: 'different' }) },
        ],
      }));
      const conflict = runCli(['materialize', '--search-file', conflictPath, '--toss-id', 'toss-x', '--json'], { home, cwd: projectDir });
      expect(conflict.status).toBe(1);
      expect(JSON.parse(conflict.stdout).message).toContain('mem-a, mem-b');
      expect(existsSync(join(projectDir, '.xm', 'inbox', 'toss-x.json'))).toBe(false);

      const noId = runCli(['materialize', '--search-file', searchPath, '--json'], { home, cwd: projectDir });
      expect(noId.status).toBe(2);
      expect(noId.stderr).toContain('--toss-id');

      const mixed = runCli(['materialize', '--search-file', searchPath, '--toss-id', payload.id, '--content-file', searchPath], { home, cwd: projectDir });
      expect(mixed.status).toBe(2);
      expect(mixed.stderr).toContain('cannot be combined');

      const notJson = join(projectDir, 'escaped.txt');
      writeFileSync(notJson, '{\\"id\\":\\"x\\"}');
      const bad = runCli(['materialize', '--search-file', notJson, '--toss-id', payload.id, '--json'], { home, cwd: projectDir });
      expect(bad.status).toBe(1);
      expect(JSON.parse(bad.stdout).message).toContain('not valid JSON');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe('xm inbox materialize — real mem-mesh response shapes (toss-20261209-ed751aa5)', () => {
  // Shapes copied from live mem-mesh responses on 2026-12-10; ids and text are synthetic.
  const payload = {
    id: 'toss-20261209-ed751aa5', from_project: 'local', to_project: 'receiver',
    created_at: '2026-12-09T23:16:04.282Z', status: 'captured', title: 'hook points at a deleted worktree',
    why: 'w', repro: { command: 'grep -n agent-title.sh hooks.json', output: '72: "command": "/gone/agent-title.sh"\n', truncated: false },
    anchors: { from_commit: null, to_files: [] }, fix_direction: 'f', mem_mesh: {}, delivery_target_project: 'receiver',
  };
  const BODY_ID = 'bdb31993-d22e-425e-8e7e-03d5dad2f126';
  const conversation = (id) => ({
    id, content: `Q: /xm:inbox\n\nA: ${payload.id} could not be materialized`, category: 'idea', project_id: 'receiver',
  });
  const body = {
    id: BODY_ID, content: JSON.stringify(payload), category: 'bug', project_id: 'receiver', tags: null, title: null, abstract: null,
  };

  function withProject(fn) {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      mkdirSync(join(projectDir, '.mem-mesh'), { recursive: true });
      writeFileSync(join(projectDir, '.mem-mesh', 'project-id'), 'receiver\n');
      fn({ home, projectDir, file: (name, value) => {
        const path = join(projectDir, name);
        writeFileSync(path, JSON.stringify(value));
        return path;
      } });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  }

  test('a default search response (summaries, no content) is refused with the reason, not as a missing body', () => {
    withProject(({ home, projectDir, file }) => {
      const summaries = file('search.json', {
        results: [
          { id: 'conv-1', category: 'decision', title: 't', abstract: 'a' },
          { id: BODY_ID, category: 'bug', title: 'Codex hook', abstract: 'summary of the body' },
        ],
        total: 2, format: 'standard', compressed: true,
      });
      const r = runCli(['materialize', '--search-file', summaries, '--toss-id', payload.id, '--json'], { home, cwd: projectDir });
      expect(r.status).toBe(1);
      const { message } = JSON.parse(r.stdout);
      expect(message).toContain('carries `content`');
      expect(message).toContain('context(memory_id');
      expect(existsSync(join(projectDir, '.xm', 'inbox'))).toBe(false);
    });
  });

  test('a full search response picks the body even when conversation memories that quote the id rank first', () => {
    withProject(({ home, projectDir, file }) => {
      const full = file('search.json', { results: [conversation('conv-1'), conversation('conv-2'), body], total: 3 });
      const r = runCli(['materialize', '--search-file', full, '--toss-id', payload.id, '--json'], { home, cwd: projectDir });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).item.mem_mesh.memory_id).toBe(BODY_ID);
    });
  });

  test('context(memory_id) and context(ids) responses materialize the primary memory only', () => {
    withProject(({ home, projectDir, file }) => {
      const single = file('context.json', { primary_memory: body, related_memories: [conversation('conv-1')], timeline: [] });
      const r = runCli(['materialize', '--search-file', single, '--toss-id', payload.id, '--pin-id', 'pin-1', '--json'], { home, cwd: projectDir });
      expect(r.status).toBe(0);
      const created = JSON.parse(r.stdout);
      expect(created.created).toBe(true);
      expect(created.item.repro.output).toBe(payload.repro.output);
      expect(created.item.mem_mesh).toEqual({ memory_id: BODY_ID, pin_id: 'pin-1' });

      // A related memory holding the body is not a primary result and is not used.
      const batchOnlyRelated = file('batch-related.json', {
        memories: [{ primary_memory: conversation('conv-1'), related_memories: [body] }], not_found: [], batch: true,
      });
      const miss = runCli(['materialize', '--search-file', batchOnlyRelated, '--toss-id', payload.id, '--json'], { home, cwd: projectDir });
      expect(miss.status).toBe(1);

      const batch = file('batch.json', {
        memories: [{ primary_memory: conversation('conv-1') }, { primary_memory: body }], not_found: [], batch: true,
      });
      const again = runCli(['materialize', '--search-file', batch, '--toss-id', payload.id, '--json'], { home, cwd: projectDir });
      expect(again.status).toBe(0);
      expect(JSON.parse(again.stdout).created).toBe(false);
    });
  });

  test('reconcile reports the memory id carried by a new pin, and null for an older pin', () => {
    withProject(({ home, projectDir }) => {
      const pins = [
        { id: 'pin-new', status: 'in_progress', content: `${payload.id} — title · memory ${BODY_ID}` },
        { id: 'pin-old', status: 'in_progress', content: 'toss-20261201-aaaaaaaa — older title' },
      ];
      const r = runCli(['reconcile', '--pins', JSON.stringify(pins), '--json'], { home, cwd: projectDir });
      expect(r.status).toBe(0);
      const reports = JSON.parse(r.stdout).pins;
      expect(reports.find((p) => p.pin_id === 'pin-new')).toMatchObject({ toss_id: payload.id, memory_id: BODY_ID, action: 'materialize' });
      expect(reports.find((p) => p.pin_id === 'pin-old')).toMatchObject({ toss_id: 'toss-20261201-aaaaaaaa', memory_id: null });
    });
  });
});

describe('xm inbox resolve — evidence gate and delivery-pin close', () => {
  test('refuses an evidence-free resolve, still allows the idempotent repeat, and emits pin_complete', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      mkdirSync(join(projectDir, '.mem-mesh'), { recursive: true });
      writeFileSync(join(projectDir, '.mem-mesh', 'project-id'), 'receiver\n');
      const inboxDir = join(projectDir, '.xm', 'inbox');
      mkdirSync(inboxDir, { recursive: true });
      writeFileSync(join(inboxDir, 'toss-gate.json'), JSON.stringify({
        id: 'toss-gate', from_project: 'sender', to_project: 'receiver',
        created_at: '2026-07-24T00:00:00.000Z', status: 'in_progress', title: 'bug',
        mem_mesh: { pin_id: 'pin-live' },
      }));

      const bare = runCli(['resolve', 'toss-gate', '--json'], { home, cwd: projectDir });
      expect(bare.status).toBe(1);
      expect(bare.stderr).toContain('requires a summary');
      // Nothing terminal may have been written by the refusal.
      expect(JSON.parse(readFileSync(join(inboxDir, 'toss-gate.json'), 'utf8')).status).toBe('in_progress');

      const noVerify = runCli(['resolve', 'toss-gate', '--summary', 'fixed', '--json'], { home, cwd: projectDir });
      expect(noVerify.status).toBe(1);
      expect(noVerify.stderr).toContain('requires verification');

      const ok = runCli([
        'resolve', 'toss-gate', '--summary', 'fixed the collapse branch',
        '--verification', 'bun test test/land.test.mjs — 12 pass', '--json',
      ], { home, cwd: projectDir });
      expect(ok.status).toBe(0);
      const parsed = JSON.parse(ok.stdout);
      expect(parsed.item.status).toBe('resolved');
      expect(parsed.mcp_calls.pin_complete).toEqual({ pin_id: 'pin-live' });

      // The gate must not break re-running resolve on an already-terminal
      // item: that path returns the existing receipt before any body is built.
      const repeat = runCli(['resolve', 'toss-gate', '--json'], { home, cwd: projectDir });
      expect(repeat.status).toBe(0);
      const repeated = JSON.parse(repeat.stdout);
      expect(repeated.item.receipt.verification).toBe(parsed.item.receipt.verification);
      expect(repeated.mcp_calls.pin_complete).toEqual({ pin_id: 'pin-live' });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe('xm inbox pending — undelivered outbox items and their resend payload', () => {
  function setup() {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const targetDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-target-'));
    const senderDir = mkdtempSync(join(tmpdir(), 'x-inbox-cli-sender-'));
    mkdirSync(join(targetDir, '.xm'), { recursive: true });
    mkdirSync(join(targetDir, '.mem-mesh'), { recursive: true });
    writeFileSync(join(targetDir, '.mem-mesh', 'project-id'), 'git-kit\n');
    writeRegistry(home, [makeEntry('git-kit', targetDir)]);
    const cleanup = () => [home, targetDir, senderDir].forEach((d) => rmSync(d, { recursive: true, force: true }));
    return { home, targetDir, senderDir, cleanup };
  }

  function tossJson(ctx) {
    const r = runCli([
      'toss', 'git-kit', 'title', '--command', 'cmd', '--output', 'out', '--fix', 'fix', '--json',
    ], { home: ctx.home, cwd: ctx.senderDir });
    expect(r.status).toBe(0);
    return JSON.parse(r.stdout);
  }

  function pending(ctx, extra = [], cwd = ctx.senderDir) {
    const r = runCli(['pending', ...extra, '--json'], { home: ctx.home, cwd });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    return JSON.parse(r.stdout);
  }

  function writeOutboxItem(dir, item) {
    const outbox = join(dir, '.xm', 'outbox');
    mkdirSync(outbox, { recursive: true });
    writeFileSync(join(outbox, `${item.id}.json`), JSON.stringify(item, null, 2));
  }

  test('a never-delivered toss is listed with the exact payload toss printed', () => {
    const ctx = setup();
    try {
      const tossed = tossJson(ctx);
      const { items } = pending(ctx);

      expect(items).toHaveLength(1);
      expect(items[0].id).toBe(tossed.item_id);
      expect(items[0].missing).toEqual(['pin_add', 'add']);
      expect(items[0].mem_mesh_project_id).toBe('git-kit');
      expect(items[0].mcp_calls).toEqual(tossed.mcp_calls);
    } finally {
      ctx.cleanup();
    }
  });

  test('a half-delivered toss returns only the missing call; a fully recorded one drops out', () => {
    const ctx = setup();
    try {
      const tossed = tossJson(ctx);
      runCli(['record', tossed.item_id, '--pin-id', 'pin-abc', '--json'], { home: ctx.home, cwd: ctx.senderDir });

      const half = pending(ctx).items;
      expect(half).toHaveLength(1);
      expect(half[0].missing).toEqual(['add']);
      expect(half[0].mcp_calls).toEqual({ add: tossed.mcp_calls.add });

      runCli(['record', tossed.item_id, '--memory-id', 'mem-xyz', '--json'], { home: ctx.home, cwd: ctx.senderDir });
      expect(pending(ctx).items).toEqual([]);
    } finally {
      ctx.cleanup();
    }
  });

  test('--all scans registered projects; without it only the current project is read', () => {
    const ctx = setup();
    try {
      const tossed = tossJson(ctx);
      writeRegistry(ctx.home, [makeEntry('git-kit', ctx.targetDir), makeEntry('sender', ctx.senderDir)]);

      expect(pending(ctx, [], ctx.targetDir).items).toEqual([]);
      const all = pending(ctx, ['--all'], ctx.targetDir);
      expect(all.items.map((i) => i.id)).toEqual([tossed.item_id]);
      expect(all.items[0].project_path).toBe(resolve(ctx.senderDir));
    } finally {
      ctx.cleanup();
    }
  });

  test('a body that landed without its pin gets a pin_add naming that memory', () => {
    const ctx = setup();
    try {
      const tossed = tossJson(ctx);
      runCli(['record', tossed.item_id, '--memory-id', 'mem-12345678', '--json'], { home: ctx.home, cwd: ctx.senderDir });

      const [item] = pending(ctx).items;
      expect(item.missing).toEqual(['pin_add']);
      expect(item.mcp_calls.pin_add.content).toBe(`${tossed.item_id} — title · memory mem-12345678`);
    } finally {
      ctx.cleanup();
    }
  });

  test('record --search-file finds an already-landed body by its id, not by a mention', () => {
    const ctx = setup();
    try {
      const tossed = tossJson(ctx);
      const mention = { id: 'conv-0001', content: `Q: /xm:inbox\n\nA: ${tossed.item_id} could not be materialized` };
      const searchFile = join(ctx.senderDir, 'search.json');

      writeFileSync(searchFile, JSON.stringify({ results: [mention] }));
      const miss = runCli(['record', tossed.item_id, '--search-file', searchFile, '--json'], { home: ctx.home, cwd: ctx.senderDir });
      expect(miss.status).toBe(1);
      expect(JSON.parse(miss.stdout).reason).toBe('no_match');
      expect(pending(ctx).items[0].missing).toEqual(['pin_add', 'add']);

      // A summaries-only search cannot show whether the body exists: a distinct
      // reason, so the skill repeats the search instead of storing a second body.
      writeFileSync(searchFile, JSON.stringify({ results: [{ id: 'body-0001', title: 't', abstract: 'a' }], format: 'standard' }));
      const summaries = runCli(['record', tossed.item_id, '--search-file', searchFile, '--json'], { home: ctx.home, cwd: ctx.senderDir });
      expect(summaries.status).toBe(1);
      expect(JSON.parse(summaries.stdout).reason).toBe('no_content');
      expect(pending(ctx).items[0].missing).toEqual(['pin_add', 'add']);

      writeFileSync(searchFile, JSON.stringify({
        results: [mention, { id: 'body-0001', content: tossed.mcp_calls.add.content }],
      }));
      const hit = runCli(['record', tossed.item_id, '--search-file', searchFile, '--json'], { home: ctx.home, cwd: ctx.senderDir });
      expect(hit.status).toBe(0);
      const parsed = JSON.parse(hit.stdout);
      expect(parsed.item.mem_mesh).toEqual({ memory_id: 'body-0001' });
      expect(parsed.mcp_calls.pin_add.content).toEndWith(' · memory body-0001');
    } finally {
      ctx.cleanup();
    }
  });

  test('items the receiver already took or closed are not resent', () => {
    const ctx = setup();
    try {
      const base = {
        from_project: 'sender', to_project: 'git-kit', created_at: '2026-12-01T00:00:00.000Z',
        title: 't', delivery_target_project: 'git-kit', mem_mesh: {},
      };
      for (const status of ['in_progress', 'resolved', 'dismissed']) {
        writeOutboxItem(ctx.senderDir, { ...base, id: `toss-20261201-${status.slice(0, 8)}`, status });
      }
      expect(pending(ctx).items).toEqual([]);
    } finally {
      ctx.cleanup();
    }
  });

  test('a legacy item without delivery_target_project resolves the registry id, or reports why it cannot', () => {
    const ctx = setup();
    try {
      const base = {
        from_project: 'sender', created_at: '2026-07-01T00:00:00.000Z', title: 't', status: 'captured', mem_mesh: {},
      };
      writeOutboxItem(ctx.senderDir, { ...base, id: 'toss-20260701-aaaaaaaa', to_project: 'git-kit' });
      writeOutboxItem(ctx.senderDir, { ...base, id: 'toss-20260701-bbbbbbbb', to_project: 'gone-project' });

      const [known, gone] = pending(ctx).items;
      expect(known.mem_mesh_project_id).toBe('git-kit');
      expect(known.mcp_calls.add.project_id).toBe('git-kit');
      expect(gone.mcp_calls).toBeUndefined();
      expect(gone.error).toContain('gone-project');
    } finally {
      ctx.cleanup();
    }
  });
});

describe('xm inbox after the 30-day archive', () => {
  const ID = 'toss-20260719-a1b2c3d4';
  const closedItem = {
    id: ID, from_project: 'sender', to_project: 'receiver', created_at: '2026-07-19T00:00:00.000Z',
    status: 'delivered', title: 'old report', mem_mesh: { pin_id: 'pin-1' },
  };

  function withProject(fn) {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-cli-home-'));
    const cwd = mkdtempSync(join(tmpdir(), 'x-inbox-cli-project-'));
    try {
      const inbox = join(cwd, '.xm', 'inbox');
      mkdirSync(inbox, { recursive: true });
      const live = join(inbox, `${ID}.json`);
      writeFileSync(live, JSON.stringify(closedItem));
      fn({ home, cwd, live, archived: join(inbox, 'archive', `${ID}.json`) });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  const expiredAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();

  function backdate(path) {
    const item = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...item, resolved_at: expiredAt }));
  }

  function runWithPreload(args, { home, cwd, script }) {
    const preload = join(home, 'parallel-sweep.cjs');
    writeFileSync(preload, `const fs = require('fs');\n${script}\nrequire('module').syncBuiltinESMExports();\n`);
    return spawnSync('node', ['--require', preload, CLI_PATH, ...args], {
      encoding: 'utf8', env: { ...process.env, HOME: home, MEM_MESH_PROJECT_ID: 'receiver-mesh' }, cwd, timeout: 10000,
    });
  }

  test('a pending receipt can still be retried in full, recorded, and read', () => {
    withProject(({ home, cwd, live, archived }) => {
      const first = JSON.parse(runCli(['resolve', ID, '--summary', 's', '--verification', 'v', '--json'], { home, cwd }).stdout);
      backdate(live);
      expect(runCli(['list'], { home, cwd }).status).toBe(0);
      expect(existsSync(live)).toBe(false);

      const retry = JSON.parse(runCli(['receipt', 'retry', ID, '--json'], { home, cwd }).stdout);
      expect(Object.keys(retry.mcp_calls).sort()).toEqual(['add', 'pin_complete', 'state_pin_add']);
      expect(retry.mcp_calls.pin_complete).toEqual({ pin_id: 'pin-1' });
      expect(retry.mcp_calls.add).toEqual(first.mcp_calls.add);
      expect(retry.mcp_calls.state_pin_add).toMatchObject({ project_id: 'receiver', tags: ['inbox-state', ID] });
      expect(retry.mcp_calls.state_pin_add.content).toContain(`inbox-state resolved · ${ID} · `);

      expect(runCli(['receipt', 'record', ID, '--memory-id', 'memory-1'], { home, cwd }).status).toBe(0);
      expect(existsSync(live)).toBe(false);
      expect(JSON.parse(readFileSync(archived, 'utf8')).receipt.transport).toBe('delivered');

      const status = JSON.parse(runCli(['receipt', 'status', ID, '--json'], { home, cwd }).stdout);
      expect(status).toMatchObject({ scope: 'inbox', status: 'resolved', receipt: { transport: 'delivered' } });
    });
  });

  test('a sweep that loses to a parallel sweep keeps the receipt delivery recorded in between', () => {
    withProject(({ home, cwd, live, archived }) => {
      const receipt = { toss_id: ID, transport: 'pending' };
      const closed = { ...closedItem, status: 'resolved', resolved_at: expiredAt, receipt };
      writeFileSync(live, JSON.stringify(closed));
      const recorded = JSON.stringify({ ...closed, receipt: { ...receipt, transport: 'delivered', memory_id: 'memory-1' } });
      const r = runWithPreload(['list'], { home, cwd, script: `
        const read = fs.readFileSync;
        let raced = false;
        fs.readFileSync = (path, ...rest) => {
          const content = read(path, ...rest);
          if (!raced && String(path).endsWith('/inbox/${ID}.json')) {
            raced = true;
            fs.mkdirSync(${JSON.stringify(join(archived, '..'))}, { recursive: true });
            fs.writeFileSync(${JSON.stringify(archived)}, ${JSON.stringify(recorded)});
            fs.unlinkSync(path);
            console.error('parallel sweep won');
          }
          return content;
        };` });
      expect(r.stderr).toBe('parallel sweep won\n');
      expect(r.status).toBe(0);
      expect(existsSync(live)).toBe(false);
      expect(JSON.parse(readFileSync(archived, 'utf8')).receipt).toMatchObject({ transport: 'delivered', memory_id: 'memory-1' });
    });
  });

  test('materialize does not reopen an item that a parallel sweep archives while it runs', () => {
    withProject(({ home, cwd, live, archived }) => {
      writeFileSync(live, JSON.stringify({ ...closedItem, status: 'resolved', resolved_at: expiredAt }));
      const body = JSON.stringify({ ...closedItem, to_project: 'receiver-mesh', mem_mesh: {} });
      const r = runWithPreload(['materialize', '--content', body, '--json'], { home, cwd, script: `
        const read = fs.readFileSync;
        let raced = false;
        fs.readFileSync = (path, ...rest) => {
          const content = read(path, ...rest);
          if (!raced && String(path).endsWith('/inbox/${ID}.json')) {
            raced = true;
            fs.mkdirSync(${JSON.stringify(join(archived, '..'))}, { recursive: true });
            fs.renameSync(path, ${JSON.stringify(archived)});
            console.error('parallel sweep won');
          }
          return content;
        };` });
      expect(r.stderr).toBe('parallel sweep won\n');
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout)).toMatchObject({ created: false, item: { status: 'resolved' } });
      expect(existsSync(live)).toBe(false);
      expect(existsSync(archived)).toBe(true);
    });
  });

  function reopen({ home, cwd, live }, liveOverrides = {}) {
    expect(runCli(['resolve', ID, '--summary', 's', '--verification', 'v'], { home, cwd }).status).toBe(0);
    backdate(live);
    expect(runCli(['list'], { home, cwd }).status).toBe(0);
    writeFileSync(live, JSON.stringify({ ...closedItem, ...liveOverrides }));
  }
  const receiptFiles = (cwd) => readdirSync(join(cwd, '.xm', 'receipts')).sort();

  test('a reopened copy of an archived item can be neither resolved nor dropped', () => {
    withProject((ctx) => {
      const { home, cwd, live } = ctx;
      reopen(ctx);
      for (const args of [['resolve', ID, '--summary', 's', '--verification', 'v'], ['drop', ID, '--summary', 's']]) {
        const r = runCli(args, { home, cwd });
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('already resolved');
        expect(r.stderr).toContain('xm inbox dedupe');
      }
      expect(receiptFiles(cwd)).toEqual([`receipt-${ID}-resolved.json`]);
      expect(JSON.parse(readFileSync(live, 'utf8')).status).toBe('delivered');
    });
  });

  test('an opposite receipt blocks the transition even without an archived copy', () => {
    withProject((ctx) => {
      const { home, cwd, archived } = ctx;
      reopen(ctx);
      rmSync(archived);
      const r = runCli(['drop', ID, '--summary', 's'], { home, cwd });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('already resolved');
      expect(receiptFiles(cwd)).toEqual([`receipt-${ID}-resolved.json`]);
    });
  });

  test('a transition that stopped after its receipt was saved finishes with that receipt', () => {
    withProject(({ home, cwd, live }) => {
      expect(runCli(['resolve', ID, '--summary', 'first', '--verification', 'v'], { home, cwd }).status).toBe(0);
      writeFileSync(live, JSON.stringify(closedItem));
      const r = runCli(['resolve', ID, '--summary', 'second', '--verification', 'v', '--json'], { home, cwd });
      expect(r.status).toBe(0);
      const { item } = JSON.parse(r.stdout);
      expect(item).toMatchObject({ status: 'resolved', receipt: { summary: 'first', transport: 'pending' } });
      expect(item.resolved_at).toBe(item.receipt.terminal_at);
    });
  });

  test('a copy with an opposite receipt is refused, and the first receipt stays the one that is delivered', () => {
    withProject((ctx) => {
      const { home, cwd, live, archived } = ctx;
      const second = { schema: 'xm.inbox.receipt.v1', id: `receipt-${ID}-dismissed`, toss_id: ID, from_project: 'receiver', to_project: 'sender', terminal_state: 'dismissed', terminal_at: new Date(Date.now() + 1000).toISOString(), summary: 's', verification: '' };
      reopen(ctx, { status: 'dismissed', mem_mesh: { pin_id: 'pin-2' }, receipt: { ...second, transport: 'pending' } });
      const receipts = join(cwd, '.xm', 'receipts');
      const [firstFile] = receiptFiles(cwd);
      const first = JSON.parse(readFileSync(join(receipts, firstFile), 'utf8'));
      writeFileSync(join(receipts, `${second.id}.json`), JSON.stringify({ ...first, id: second.id, receipt: second }));
      expect(receiptFiles(cwd)[0]).toBe(`${second.id}.json`);
      const r = runCli(['drop', ID], { home, cwd });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('xm inbox dedupe');
      expect(JSON.parse(readFileSync(archived, 'utf8')).status).toBe('resolved');
      expect(JSON.parse(readFileSync(live, 'utf8')).status).toBe('dismissed');

      const retry = JSON.parse(runCli(['receipt', 'retry', ID], { home, cwd }).stdout);
      expect(JSON.parse(retry.mcp_calls.add.content).terminal_state).toBe('resolved');
      expect(retry.mcp_calls.pin_complete).toEqual({ pin_id: 'pin-1' });
      expect(runCli(['receipt', 'record', ID, '--memory-id', 'memory-1'], { home, cwd }).status).toBe(0);
      expect(JSON.parse(readFileSync(archived, 'utf8')).receipt.transport).toBe('delivered');
      expect(JSON.parse(readFileSync(live, 'utf8')).receipt.transport).toBe('pending');
    });
  });

  test('a reopened copy without a receipt does not hide the archived receipt', () => {
    withProject((ctx) => {
      const { home, cwd, archived } = ctx;
      reopen(ctx, { mem_mesh: { pin_id: 'pin-2' } });
      const retry = JSON.parse(runCli(['receipt', 'retry', ID], { home, cwd }).stdout);
      expect(retry.mcp_calls.pin_complete).toEqual({ pin_id: 'pin-1' });
      expect(retry.mcp_calls.state_pin_add).toBeDefined();
      expect(runCli(['receipt', 'record', ID, '--memory-id', 'memory-1'], { home, cwd }).status).toBe(0);
      expect(JSON.parse(readFileSync(archived, 'utf8')).receipt.transport).toBe('delivered');
      expect(JSON.parse(runCli(['receipt', 'status', ID, '--json'], { home, cwd }).stdout))
        .toMatchObject({ status: 'resolved', receipt: { transport: 'delivered' } });
    });
  });

  test('a live copy with the archived receipt is not a reopened copy', () => {
    withProject((ctx) => {
      const { home, cwd, live, archived } = ctx;
      reopen(ctx);
      const item = JSON.parse(readFileSync(archived, 'utf8'));
      writeFileSync(live, JSON.stringify({ ...item, receipt: { ...item.receipt, transport: 'delivered', memory_id: 'memory-1' } }));
      expect(JSON.parse(runCli(['dedupe', '--yes', '--json'], { home, cwd }).stdout).items).toEqual([]);
      expect(runCli(['list'], { home, cwd }).status).toBe(0);
      expect(existsSync(live)).toBe(false);
      expect(JSON.parse(readFileSync(archived, 'utf8')).receipt.transport).toBe('delivered');
    });
  });

  test('an older copy of the same receipt does not undo the recorded delivery', () => {
    withProject((ctx) => {
      const { home, cwd, live, archived } = ctx;
      reopen(ctx);
      const older = readFileSync(archived, 'utf8');
      rmSync(live);
      expect(runCli(['receipt', 'record', ID, '--memory-id', 'memory-1'], { home, cwd }).status).toBe(0);
      const delivered = readFileSync(archived, 'utf8');
      writeFileSync(live, older);
      expect(JSON.parse(runCli(['receipt', 'status', ID, '--json'], { home, cwd }).stdout).receipt.transport).toBe('delivered');
      expect(runCli(['list'], { home, cwd }).status).toBe(0);
      expect(existsSync(live)).toBe(false);
      expect(readFileSync(archived, 'utf8')).toBe(delivered);
    });
  });

  test('dedupe lists reopened copies, and removes them only with --yes', () => {
    withProject((ctx) => {
      const { home, cwd, live, archived } = ctx;
      reopen(ctx, { status: 'in_progress', mem_mesh: { pin_id: 'pin-2' } });
      const unrelated = join(live, '..', 'toss-20260719-ffffffff.json');
      writeFileSync(unrelated, JSON.stringify({ ...closedItem, id: 'toss-20260719-ffffffff' }));
      const kept = readFileSync(archived, 'utf8');

      const preview = JSON.parse(runCli(['dedupe', '--json'], { home, cwd }).stdout);
      expect(preview).toMatchObject({ ok: true, removed: false });
      expect(preview.items).toEqual([expect.objectContaining({ id: ID, status: 'in_progress', closed_as: 'resolved' })]);
      expect(preview.items[0].mcp_calls).toEqual({ pin_complete: { pin_id: 'pin-2' } });
      expect(existsSync(live)).toBe(true);
      const text = runCli(['dedupe'], { home, cwd }).stdout;
      expect(text).toContain('--yes');
      expect(text).toContain('pin-2');

      const refused = runCli(['dedupe', '--yes', '--json'], { home, cwd });
      expect(refused.status).toBe(1);
      expect(JSON.parse(refused.stdout)).toMatchObject({ ok: false, items: [{ id: ID, removed: false, mcp_calls: { pin_complete: { pin_id: 'pin-2' } } }] });
      expect(runCli(['dedupe', '--yes', '--pin-completed', 'pin-other'], { home, cwd }).status).toBe(1);
      expect(existsSync(live)).toBe(true);

      const done = JSON.parse(runCli(['dedupe', '--yes', '--pin-completed', 'pin-2', '--json'], { home, cwd }).stdout);
      expect(done).toMatchObject({ ok: true, removed: true, items: [{ id: ID, removed: true }] });
      expect(done.items[0].mcp_calls).toEqual({ pin_complete: { pin_id: 'pin-2' } });
      expect(existsSync(live)).toBe(false);
      expect(existsSync(unrelated)).toBe(true);
      expect(readFileSync(archived, 'utf8')).toBe(kept);
      expect(JSON.parse(runCli(['dedupe', '--json'], { home, cwd }).stdout).items).toEqual([]);
    });
  });

  test('take, resolve, and drop say that an archived item is already closed', () => {
    withProject(({ home, cwd, live }) => {
      writeFileSync(live, JSON.stringify({ ...closedItem, status: 'dismissed', resolved_at: expiredAt }));
      for (const args of [['take', ID], ['resolve', ID, '--summary', 's', '--verification', 'v'], ['drop', ID, '--summary', 's']]) {
        const r = runCli(args, { home, cwd });
        expect(r.status).toBe(1);
        expect(r.stderr).toContain(`${ID} was already dismissed (${expiredAt}) and archived`);
      }
      expect(runCli(['take', 'toss-unknown'], { home, cwd }).stderr).toContain('No inbox item');
      expect(existsSync(join(cwd, '.xm', 'receipts'))).toBe(false);
    });
  });
});
