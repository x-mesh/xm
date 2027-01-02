/**
 * Shared receiver state across machines (state.mjs) and the sender-side
 * commands that work without a local outbox. Two "machines" are simulated
 * with XM_MACHINE_ID and separate receiver checkouts of one project.
 */
import { describe, test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { partitionForArchive } from '../xm/lib/x-inbox/retention.mjs';
import { summarizeStates, parseStatePin } from '../xm/lib/x-inbox/state.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(__dirname, '..', 'xm', 'lib', 'x-inbox-cli.mjs');
const TOSS_ID = 'toss-20261210-0a1b2c3d';

function runCli(args, { home, cwd, machine = 'mac-a' }) {
  const r = spawnSync('node', [CLI_PATH, ...args], {
    encoding: 'utf8', env: { ...process.env, HOME: home, XM_MACHINE_ID: machine }, cwd, timeout: 10000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function body(overrides = {}) {
  return {
    id: TOSS_ID, from_project: 'sender', to_project: 'receiver', created_at: '2026-12-10T00:00:00.000Z',
    status: 'captured', title: 'hook path broken', why: 'w',
    repro: { command: 'cmd', output: 'out\n', truncated: false }, anchors: { to_files: [] },
    fix_direction: 'f', mem_mesh: {}, delivery_target_project: 'receiver', ...overrides,
  };
}

/** One project checked out on two machines, each with its own `.xm/inbox`. */
function twoMachines(fn) {
  const home = mkdtempSync(join(tmpdir(), 'x-inbox-state-home-'));
  const dirs = [mkdtempSync(join(tmpdir(), 'x-inbox-state-a-')), mkdtempSync(join(tmpdir(), 'x-inbox-state-b-'))];
  try {
    for (const dir of dirs) {
      mkdirSync(join(dir, '.mem-mesh'), { recursive: true });
      writeFileSync(join(dir, '.mem-mesh', 'project-id'), 'receiver\n');
      const r = runCli(['materialize', '--content', JSON.stringify(body()), '--pin-id', 'pin-delivery', '--json'], { home, cwd: dir });
      expect(r.status).toBe(0);
    }
    const file = (name, value) => {
      const path = join(home, name);
      writeFileSync(path, JSON.stringify(value));
      return path;
    };
    fn({ home, a: dirs[0], b: dirs[1], file });
  } finally {
    rmSync(home, { recursive: true, force: true });
    dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
  }
}

/** What pin_add would store for a printed state_pin_add call. */
function asPin(call, id, status = 'completed') {
  return { id, content: call.content, tags: call.tags, status };
}

describe('state pins — take, resolve, drop print the call for other machines', () => {
  test('take --json prints a state pin tagged with the toss id in the receiver space', () => {
    twoMachines(({ home, a }) => {
      const r = runCli(['take', TOSS_ID, '--json'], { home, cwd: a });
      expect(r.status).toBe(0);
      const call = JSON.parse(r.stdout).mcp_calls.state_pin_add;
      expect(call.project_id).toBe('receiver');
      expect(call.tags).toEqual(['inbox-state', TOSS_ID]);
      expect(call.content).toStartWith(`inbox-state taken · ${TOSS_ID} · mac-a · `);
      expect(parseStatePin({ id: 'p', content: call.content })).toMatchObject({ state: 'taken', toss_id: TOSS_ID, host: 'mac-a' });
    });
  });

  test('resolve and drop add a terminal state pin next to the receipt calls, stable on repeat', () => {
    twoMachines(({ home, a, b }) => {
      const args = ['resolve', TOSS_ID, '--summary', 'fixed', '--verification', 'bun test: 3 pass', '--json'];
      const first = JSON.parse(runCli(args, { home, cwd: a }).stdout).mcp_calls;
      expect(first.state_pin_add.content).toStartWith(`inbox-state resolved · ${TOSS_ID} · mac-a · `);
      expect(first.add).toBeDefined();
      expect(JSON.parse(runCli(args, { home, cwd: a }).stdout).mcp_calls).toEqual(first);

      const retry = JSON.parse(runCli(['receipt', 'retry', TOSS_ID, '--json'], { home, cwd: a }).stdout).mcp_calls;
      expect(retry).toEqual(first);

      const dropped = JSON.parse(runCli(['drop', TOSS_ID, '--summary', 'not ours', '--json'], { home, cwd: b, machine: 'mac-b' }).stdout);
      expect(dropped.mcp_calls.state_pin_add.content).toStartWith(`inbox-state dropped · ${TOSS_ID} · mac-b · `);
    });
  });
});

describe('state pins — another machine sees and respects them', () => {
  test('a toss taken on mac-a refuses take on mac-b until --force', () => {
    twoMachines(({ home, a, b, file }) => {
      const call = JSON.parse(runCli(['take', TOSS_ID, '--json'], { home, cwd: a }).stdout).mcp_calls.state_pin_add;
      const pins = file('pins.json', [{ pins: [asPin(call, 'state-1')] }, { pins: [] }]);

      const applied = JSON.parse(runCli(['state', '--pins-file', pins, '--json'], { home, cwd: b, machine: 'mac-b' }).stdout);
      expect(applied.items).toEqual([{
        toss_id: TOSS_ID, state: 'taken', hosts: ['mac-a'], closed_by: null, local_status: 'delivered', changed: true,
      }]);

      const refused = runCli(['take', TOSS_ID, '--json'], { home, cwd: b, machine: 'mac-b' });
      expect(refused.status).toBe(1);
      expect(JSON.parse(refused.stdout)).toMatchObject({ ok: false, reason: 'claimed' });
      expect(JSON.parse(refused.stdout).message).toContain('mac-a');

      const forced = runCli(['take', TOSS_ID, '--force', '--json'], { home, cwd: b, machine: 'mac-b' });
      expect(forced.status).toBe(0);
      expect(JSON.parse(forced.stdout).item.status).toBe('in_progress');

      // mac-a's own claim does not block mac-a.
      runCli(['state', '--pins-file', pins], { home, cwd: a });
      expect(runCli(['take', TOSS_ID, '--json'], { home, cwd: a }).status).toBe(0);
    });
  });

  test('a toss resolved on mac-a cannot be taken on mac-b, is not renotified, and archives after 30 days', () => {
    twoMachines(({ home, a, b, file }) => {
      const take = JSON.parse(runCli(['take', TOSS_ID, '--json'], { home, cwd: a }).stdout).mcp_calls.state_pin_add;
      const done = JSON.parse(runCli(['resolve', TOSS_ID, '--summary', 's', '--verification', 'v ran', '--json'], { home, cwd: a }).stdout).mcp_calls.state_pin_add;
      const pins = file('pins.json', { pins: [asPin(take, 'state-1'), asPin(done, 'state-2')] });

      expect(runCli(['state', '--pins-file', pins], { home, cwd: b, machine: 'mac-b' }).status).toBe(0);
      const refused = runCli(['take', TOSS_ID, '--force', '--json'], { home, cwd: b, machine: 'mac-b' });
      expect(refused.status).toBe(1);
      expect(JSON.parse(refused.stdout).message).toContain('resolved on mac-a');

      // mac-a's resolve completed the delivery pin; on mac-b that is not a dead pin.
      const completedDelivery = JSON.stringify([{ id: 'pin-delivery', status: 'completed', content: `${TOSS_ID} — hook path broken` }]);
      const reconcile = JSON.parse(runCli(['reconcile', '--pins', completedDelivery, '--json'], { home, cwd: b, machine: 'mac-b' }).stdout);
      expect(reconcile.pins[0]).toMatchObject({ action: 'none', reason: 'closed_elsewhere' });
      const gone = JSON.parse(runCli(['reconcile', '--pins', '[]', '--json'], { home, cwd: b, machine: 'mac-b' }).stdout);
      expect(gone.items[0]).toMatchObject({ action: 'none', reason: 'closed_elsewhere' });

      const item = JSON.parse(readFileSync(join(b, '.xm', 'inbox', `${TOSS_ID}.json`), 'utf8'));
      expect(item.status).toBe('delivered');
      const later = new Date(Date.parse(item.remote_state.checked_at) + 31 * 24 * 3600 * 1000);
      expect(partitionForArchive([item], later).archive.map((i) => i.id)).toEqual([TOSS_ID]);
    });
  });

  test('without state pins a completed delivery pin still renotifies, as before', () => {
    twoMachines(({ home, b }) => {
      const completedDelivery = JSON.stringify([{ id: 'pin-delivery', status: 'completed', content: `${TOSS_ID} — hook path broken` }]);
      const reconcile = JSON.parse(runCli(['reconcile', '--pins', completedDelivery, '--json'], { home, cwd: b }).stdout);
      expect(reconcile.pins[0].action).toBe('renotify');
    });
  });
});

describe('machine names in state pins', () => {
  test('whitespace in XM_MACHINE_ID becomes "-" so the pin still parses', () => {
    twoMachines(({ home, a }) => {
      const call = JSON.parse(runCli(['take', TOSS_ID, '--json'], { home, cwd: a, machine: '  mac book  pro ' }).stdout).mcp_calls.state_pin_add;
      expect(call.content).toStartWith(`inbox-state taken · ${TOSS_ID} · mac-book-pro · `);
      expect(parseStatePin({ id: 'p', content: call.content })).toMatchObject({ host: 'mac-book-pro' });
    });
  });
});

describe('summarizeStates — ranks states without timestamps', () => {
  test('a terminal state wins over takes in any order, and takes keep every machine', () => {
    const pin = (id, state, host) => ({ id, content: `inbox-state ${state} · ${TOSS_ID} · ${host} · 2026-12-10T00:00:00.000Z` });
    const summary = summarizeStates([pin('1', 'resolved', 'mac-a'), pin('2', 'taken', 'mac-b'), pin('3', 'taken', 'mac-c'), pin('4', 'dropped', 'mac-c')]);
    expect(summary.get(TOSS_ID)).toEqual({
      state: 'resolved', hosts: ['mac-b', 'mac-c'], closed_by: 'mac-a', pin_ids: ['1', '2', '3', '4'],
    });
    expect(summarizeStates([{ id: 'x', content: `${TOSS_ID} — a delivery pin` }]).size).toBe(0);
  });
});

describe('xm inbox remote-status — sender view without an outbox', () => {
  test('reads delivery and state pins tagged with the toss id', () => {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-state-home-'));
    const cwd = mkdtempSync(join(tmpdir(), 'x-inbox-state-anywhere-'));
    try {
      const pinsPath = join(home, 'pins.json');
      const delivery = { id: 'pin-d', status: 'completed', tags: ['inbox', TOSS_ID], content: `${TOSS_ID} — t · memory mem-1` };
      const taken = { id: 'pin-t', status: 'completed', tags: ['inbox-state', TOSS_ID], content: `inbox-state taken · ${TOSS_ID} · mac-b · 2026-12-10T01:00:00.000Z` };

      writeFileSync(pinsPath, JSON.stringify([{ pins: [delivery] }]));
      expect(JSON.parse(runCli(['remote-status', TOSS_ID, '--pins-file', pinsPath, '--json'], { home, cwd }).stdout))
        .toMatchObject({ delivered: true, state: 'delivered', taken_by: [], closed_by: null });

      writeFileSync(pinsPath, JSON.stringify([{ pins: [delivery, taken] }]));
      expect(JSON.parse(runCli(['remote-status', TOSS_ID, '--pins-file', pinsPath, '--json'], { home, cwd }).stdout))
        .toMatchObject({ delivered: true, state: 'taken', taken_by: ['mac-b'] });

      writeFileSync(pinsPath, JSON.stringify({ pins: [] }));
      expect(JSON.parse(runCli(['remote-status', TOSS_ID, '--pins-file', pinsPath, '--json'], { home, cwd }).stdout))
        .toMatchObject({ delivered: false, state: 'unknown' });

      expect(runCli(['remote-status', TOSS_ID, '--json'], { home, cwd }).status).toBe(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('xm inbox sent and pending --session-hook', () => {
  function withSender(fn) {
    const home = mkdtempSync(join(tmpdir(), 'x-inbox-state-home-'));
    const sender = mkdtempSync(join(tmpdir(), 'x-inbox-state-sender-'));
    try {
      mkdirSync(join(home, '.xm'), { recursive: true });
      writeFileSync(join(home, '.xm', 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
      fn({ home, sender });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(sender, { recursive: true, force: true });
    }
  }
  const toss = (home, cwd) => JSON.parse(runCli([
    'toss', 'receiver', 'title', '--command', 'c', '--output', 'o', '--fix', 'f', '--remote', '--json',
  ], { home, cwd }).stdout);

  test('remote-status records the delivery pin it saw, so a closed toss stops being reported as undelivered', () => {
    withSender(({ home, sender }) => {
      const outbox = join(sender, '.xm', 'outbox');
      const itemPath = join(outbox, `${TOSS_ID}.json`);
      const pinsPath = join(home, 'pins.json');
      const delivery = { id: 'pin-d', status: 'completed', tags: ['inbox', TOSS_ID], content: `${TOSS_ID} — t · memory mem-1` };
      const resolved = { id: 'pin-r', status: 'completed', tags: ['inbox-state', TOSS_ID], content: `inbox-state resolved · ${TOSS_ID} · mac-b · 2026-12-10T01:00:00.000Z` };
      const cli = (...args) => runCli(args, { home, cwd: sender });
      const read = () => JSON.parse(readFileSync(itemPath, 'utf8'));
      mkdirSync(outbox, { recursive: true });
      writeFileSync(itemPath, JSON.stringify(body({ status: 'delivered', mem_mesh: { memory_id: 'mem-1' } })));

      writeFileSync(pinsPath, JSON.stringify([{ pins: [delivery, resolved] }]));
      const seen = JSON.parse(cli('remote-status', TOSS_ID, '--pins-file', pinsPath, '--json').stdout);
      expect(seen).toMatchObject({ state: 'resolved', recorded_pin_id: 'pin-d' });
      expect(read()).toMatchObject({ status: 'delivered', mem_mesh: { memory_id: 'mem-1', pin_id: 'pin-d' } });
      expect(read().receipt).toBeUndefined();
      expect(cli('pending', '--session-hook').stdout).toBe('');

      writeFileSync(pinsPath, JSON.stringify([{ pins: [{ ...delivery, id: 'pin-later' }] }]));
      expect(JSON.parse(cli('remote-status', TOSS_ID, '--pins-file', pinsPath, '--json').stdout).recorded_pin_id).toBeUndefined();
      expect(read().mem_mesh.pin_id).toBe('pin-d');
    });
  });

  // root ignores the directory mode, so the write would succeed.
  test.skipIf(process.getuid?.() === 0)('remote-status still answers when the outbox cannot be written, and does not claim a record', () => {
    withSender(({ home, sender }) => {
      const outbox = join(sender, '.xm', 'outbox');
      const pinsPath = join(home, 'pins.json');
      const delivery = { id: 'pin-d', status: 'completed', tags: ['inbox', TOSS_ID], content: `${TOSS_ID} — t · memory mem-1` };
      mkdirSync(outbox, { recursive: true });
      writeFileSync(join(outbox, `${TOSS_ID}.json`), JSON.stringify(body({ status: 'delivered', mem_mesh: { memory_id: 'mem-1' } })));
      writeFileSync(pinsPath, JSON.stringify([{ pins: [delivery] }]));
      chmodSync(outbox, 0o555);
      try {
        const r = runCli(['remote-status', TOSS_ID, '--pins-file', pinsPath, '--json'], { home, cwd: sender });
        expect(r.status).toBe(0);
        const seen = JSON.parse(r.stdout);
        expect(seen).toMatchObject({ delivered: true, state: 'delivered' });
        expect(seen.recorded_pin_id).toBeUndefined();
        expect(r.stderr).toContain('not recorded in the outbox');
      } finally {
        chmodSync(outbox, 0o755);
      }
    });
  });

  for (const state of ['taken', 'resolved', 'dropped']) {
    test(`a ${state} state pin alone proves delivery, without closing the toss`, () => {
      withSender(({ home, sender }) => {
        const outbox = join(sender, '.xm', 'outbox');
        const itemPath = join(outbox, `${TOSS_ID}.json`);
        const pinsPath = join(home, 'pins.json');
        const pin = (id, tossId) => ({
          id, status: 'completed', tags: ['inbox-state', tossId], content: `inbox-state ${state} · ${tossId} · mac-b · 2026-12-10T01:00:00.000Z`,
        });
        const otherId = 'toss-20261210-ffffffff';
        const cli = (...args) => runCli(args, { home, cwd: sender });
        mkdirSync(outbox, { recursive: true });
        writeFileSync(itemPath, JSON.stringify(body({ status: 'delivered', mem_mesh: { memory_id: 'mem-1' } })));
        writeFileSync(join(outbox, `${otherId}.json`), JSON.stringify(body({ id: otherId })));
        expect(cli('pending', '--session-hook').stdout).toContain(TOSS_ID);

        writeFileSync(pinsPath, JSON.stringify([{ pins: [pin('pin-s', TOSS_ID), pin('pin-o', otherId)] }]));
        const seen = JSON.parse(cli('remote-status', TOSS_ID, '--pins-file', pinsPath, '--json').stdout);
        expect(seen).toMatchObject({ state, recorded_state: state });

        const item = JSON.parse(readFileSync(itemPath, 'utf8'));
        expect(item).toMatchObject({ status: 'delivered', mem_mesh: { memory_id: 'mem-1' }, remote_state: { state } });
        expect(item.receipt).toBeUndefined();
        expect(JSON.parse(cli('pending', '--json').stdout).items.map((i) => i.id)).toEqual([otherId]);
        expect(JSON.parse(cli('sent', '--json').stdout).items.find((i) => i.id === TOSS_ID)).toMatchObject({ delivered: true, receipt: null });

        const before = readFileSync(itemPath, 'utf8');
        expect(JSON.parse(cli('remote-status', TOSS_ID, '--pins-file', pinsPath, '--json').stdout).recorded_state).toBeUndefined();
        expect(readFileSync(itemPath, 'utf8')).toBe(before);
      });
    });
  }

  test('sent lists delivered and undelivered items', () => {
    withSender(({ home, sender }) => {
      const one = toss(home, sender);
      const two = toss(home, sender);
      runCli(['record', two.item_id, '--memory-id', 'm', '--json'], { home, cwd: sender });
      runCli(['record', two.item_id, '--pin-id', 'p', '--json'], { home, cwd: sender });

      const { items } = JSON.parse(runCli(['sent', '--json'], { home, cwd: sender }).stdout);
      const byId = Object.fromEntries(items.map((i) => [i.id, i]));
      expect(byId[one.item_id]).toMatchObject({ delivered: false, status: 'captured', to_project: 'receiver', mem_mesh_project_id: 'receiver' });
      expect(byId[two.item_id]).toMatchObject({ delivered: true, status: 'delivered' });
    });
  });

  test('session hook is silent with nothing to resend, and names resendable items only', () => {
    withSender(({ home, sender }) => {
      expect(runCli(['pending', '--session-hook'], { home, cwd: sender }).stdout).toBe('');

      const outbox = join(sender, '.xm', 'outbox');
      mkdirSync(outbox, { recursive: true });
      const orphan = body({ id: 'toss-20260723-6929a76a', to_project: 'gone-project', delivery_target_project: undefined });
      writeFileSync(join(outbox, `${orphan.id}.json`), JSON.stringify(orphan));
      expect(runCli(['pending', '--session-hook'], { home, cwd: sender }).stdout).toBe('');

      const one = toss(home, sender);
      const out = runCli(['pending', '--session-hook'], { home, cwd: sender });
      expect(out.status).toBe(0);
      expect(out.stdout).toContain(one.item_id);
      expect(out.stdout).not.toContain(orphan.id);
      expect(existsSync(join(sender, '.xm', 'inbox'))).toBe(false);
    });
  });
});
