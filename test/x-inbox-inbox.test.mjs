/**
 * x-inbox inbox — list/take/resolve/drop over a ledger dir, plus pin
 * re-notification. Covers cross-project-handoff t7 done_criteria: status
 * updates from list/take/resolve/drop, and — after forcing a pin to `completed`
 * (simulating mem-mesh's 7-day auto-close) — renotify recreating exactly one
 * new pin, even across repeated calls (PRD §7.5 R7: "3 consecutive session
 * starts after expiry, pin stays at 1 per item").
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { writeLedger, readLedger } from '../xm/lib/x-inbox/ledger.mjs';
import {
  InboxItemNotFoundError,
  list,
  take,
  resolveItem,
  drop,
  reconcileItemPin,
  reconcileAllPins,
  materializeMemory,
  InboxMaterializationError,
  pinInventory,
  INVENTORY_ACTIONS,
} from '../xm/lib/x-inbox/inbox.mjs';
import { archiveExpired, readArchive } from '../xm/lib/x-inbox/retention.mjs';

function makeItem(overrides = {}) {
  return {
    id: 'toss-20260719-a1b2c3',
    from_project: 'x-kit',
    to_project: 'git-kit',
    created_at: '2026-07-19T02:30:00.000Z',
    status: 'delivered',
    title: 'land reports paused as ok',
    why: 'land after commit is paused but reported ok, later steps proceed wrongly',
    repro: { command: 'GK_AGENT=1 git-kit land', output: '<masked tail>', truncated: true },
    anchors: { from_commit: '0efdd7d', to_files: ['internal/cli/land.go'] },
    fix_direction: 'check the branch that collapses paused into ok in state judgement',
    ...overrides,
  };
}

/**
 * Fake PinPort. Tracks a create() call count so tests can assert
 * "recreated exactly once" directly, and exposes forceCompleted() to
 * simulate mem-mesh's 7-day auto-close flipping a pin's status without
 * deleting it (PRD C5).
 */
function makeFakePinPort() {
  const store = new Map(); // pin_id -> { status }
  let seq = 0;
  return {
    createCalls: 0,
    getStateCalls: 0,
    seedPin(pinId, status = 'in_progress') {
      store.set(pinId, { status });
      return pinId;
    },
    forceCompleted(pinId) {
      if (!store.has(pinId)) throw new Error(`forceCompleted: unknown pin "${pinId}"`);
      store.set(pinId, { status: 'completed' });
    },
    async getState(pinId) {
      this.getStateCalls += 1;
      return store.has(pinId) ? { ...store.get(pinId) } : null;
    },
    async create(/* item */) {
      this.createCalls += 1;
      seq += 1;
      const pinId = `pin-${seq}`;
      store.set(pinId, { status: 'in_progress' });
      return { pin_id: pinId };
    },
  };
}

let root;
let dir;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'x-inbox-inbox-'));
  dir = join(root, '.xm', 'inbox');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('list — unresolved first, addressed by id', () => {
  test('sorts delivered before in-progress before resolved before dismissed', () => {
    writeLedger(dir, makeItem({ id: 'c-dismissed', status: 'dismissed', created_at: '2026-07-19T00:00:00.000Z' }), { cwd: root });
    writeLedger(dir, makeItem({ id: 'a-delivered', status: 'delivered', created_at: '2026-07-19T01:00:00.000Z' }), { cwd: root });
    writeLedger(dir, makeItem({ id: 'b-progress', status: 'in_progress', created_at: '2026-07-19T02:00:00.000Z' }), { cwd: root });
    writeLedger(dir, makeItem({ id: 'd-resolved', status: 'resolved', created_at: '2026-07-19T03:00:00.000Z' }), { cwd: root });

    const items = list(dir);
    expect(items.map((i) => i.id)).toEqual(['a-delivered', 'b-progress', 'd-resolved', 'c-dismissed']);
  });

  test('every item is addressable by a stable id field, not array position', () => {
    writeLedger(dir, makeItem({ id: 'item-1' }), { cwd: root });
    writeLedger(dir, makeItem({ id: 'item-2', created_at: '2026-07-19T03:00:00.000Z' }), { cwd: root });
    const items = list(dir);
    for (const item of items) {
      expect(typeof item.id).toBe('string');
      expect(item.id.length).toBeGreaterThan(0);
    }
  });

  test('empty/missing dir lists as empty array', () => {
    expect(list(dir)).toEqual([]);
  });
});

describe('take — status -> in_progress, returns full body', () => {
  test('updates status on disk and returns why/repro/fix_direction', () => {
    writeLedger(dir, makeItem(), { cwd: root });
    const result = take(dir, 'toss-20260719-a1b2c3', { cwd: root });

    expect(result.status).toBe('in_progress');
    expect(result.why).toBe('land after commit is paused but reported ok, later steps proceed wrongly');
    expect(result.repro.command).toBe('GK_AGENT=1 git-kit land');
    expect(result.fix_direction).toContain('state judgement');

    const [onDisk] = readLedger(dir);
    expect(onDisk.status).toBe('in_progress');
  });

  test('unknown id throws InboxItemNotFoundError and writes nothing', () => {
    writeLedger(dir, makeItem(), { cwd: root });
    const filesBefore = readdirSync(dir);

    expect(() => take(dir, 'does-not-exist', { cwd: root })).toThrow(InboxItemNotFoundError);

    const filesAfter = readdirSync(dir);
    expect(filesAfter).toEqual(filesBefore);
    const [onDisk] = readLedger(dir);
    expect(onDisk.status).toBe('delivered');
  });
});

describe('resolveItem — explicit terminal transition', () => {
  test('marks completed work resolved and stamps the terminal time', () => {
    writeLedger(dir, makeItem({ status: 'in_progress' }), { cwd: root });
    const now = '2026-07-21T07:00:00.000Z';
    const result = resolveItem(dir, 'toss-20260719-a1b2c3', { cwd: root, now });
    expect(result.status).toBe('resolved');
    expect(result.resolved_at).toBe(now);
    expect(readLedger(dir)[0].status).toBe('resolved');
  });

  test('is idempotent and does not restart the retention clock', () => {
    writeLedger(dir, makeItem({ status: 'in_progress' }), { cwd: root });
    const first = resolveItem(dir, 'toss-20260719-a1b2c3', { cwd: root, now: '2026-07-21T07:00:00.000Z' });
    const second = resolveItem(dir, 'toss-20260719-a1b2c3', { cwd: root, now: '2026-07-22T07:00:00.000Z' });
    expect(second.resolved_at).toBe(first.resolved_at);
  });

  test('unknown id throws and writes nothing', () => {
    expect(() => resolveItem(dir, 'nope', { cwd: root })).toThrow(InboxItemNotFoundError);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('drop — status -> dismissed', () => {
  test('updates status on disk and stamps the terminal time', () => {
    writeLedger(dir, makeItem(), { cwd: root });
    const now = '2026-07-21T07:00:00.000Z';
    const result = drop(dir, 'toss-20260719-a1b2c3', { cwd: root, now });
    expect(result.status).toBe('dismissed');
    expect(result.resolved_at).toBe(now);

    const [onDisk] = readLedger(dir);
    expect(onDisk.status).toBe('dismissed');
    expect(onDisk.resolved_at).toBe(now);
  });

  test('is idempotent and does not restart the retention clock', () => {
    writeLedger(dir, makeItem(), { cwd: root });
    const first = drop(dir, 'toss-20260719-a1b2c3', { cwd: root, now: '2026-07-21T07:00:00.000Z' });
    const second = drop(dir, 'toss-20260719-a1b2c3', { cwd: root, now: '2026-07-22T07:00:00.000Z' });
    expect(second.resolved_at).toBe(first.resolved_at);
    expect(readLedger(dir)[0].resolved_at).toBe(first.resolved_at);
  });

  test('unknown id throws InboxItemNotFoundError and writes nothing', () => {
    writeLedger(dir, makeItem(), { cwd: root });
    expect(() => drop(dir, 'nope', { cwd: root })).toThrow(InboxItemNotFoundError);
    const [onDisk] = readLedger(dir);
    expect(onDisk.status).toBe('delivered');
  });

  test('does not exist at all in an empty dir — throws, no directory created', () => {
    expect(existsSync(dir)).toBe(false);
    expect(() => drop(dir, 'anything', { cwd: root })).toThrow(InboxItemNotFoundError);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('materializeMemory — durable mem-mesh body to owned inbox ledger', () => {
  test('creates a delivered inbox item once and preserves local status on repeat', () => {
    const payload = makeItem({ id: 'memory-item', to_project: 'receiver', status: 'captured', mem_mesh: {} });
    const first = materializeMemory(dir, JSON.stringify(payload), {
      cwd: root, projectId: 'receiver', memoryId: 'memory-1', pinId: 'pin-1',
    });
    expect(first.created).toBe(true);
    expect(first.item.status).toBe('delivered');
    expect(first.item.mem_mesh).toEqual({ memory_id: 'memory-1', pin_id: 'pin-1' });

    take(dir, 'memory-item', { cwd: root });
    const repeat = materializeMemory(dir, JSON.stringify(payload), {
      cwd: root, projectId: 'receiver', memoryId: 'memory-1', pinId: 'pin-1',
    });
    expect(repeat.created).toBe(false);
    expect(repeat.item.status).toBe('in_progress');
    expect(readLedger(dir)).toHaveLength(1);
  });

  test('rejects malformed or wrong-project payload without creating files', () => {
    expect(() => materializeMemory(dir, '{bad json', { cwd: root, projectId: 'receiver' }))
      .toThrow(InboxMaterializationError);
    expect(() => materializeMemory(dir, JSON.stringify(makeItem({ to_project: 'other-project' })), {
      cwd: root, projectId: 'receiver',
    })).toThrow(InboxMaterializationError);
    expect(existsSync(dir)).toBe(false);
  });

  test('never materializes through another owned ledger or changes an existing item after rejection', () => {
    const payload = makeItem({ id: 'same-id', to_project: 'receiver', mem_mesh: {} });
    writeLedger(dir, { ...payload, status: 'in_progress', title: 'local progress' }, { cwd: root });

    expect(() => materializeMemory(join(root, '.xm', 'outbox'), JSON.stringify(payload), {
      cwd: root, projectId: 'receiver',
    })).toThrow(InboxMaterializationError);
    expect(readLedger(dir)).toEqual([expect.objectContaining({
      id: 'same-id', status: 'in_progress', title: 'local progress',
    })]);

    expect(() => materializeMemory(dir, JSON.stringify({ ...payload, to_project: 'other-project' }), {
      cwd: root, projectId: 'receiver',
    })).toThrow(InboxMaterializationError);
    expect(readLedger(dir)[0]).toEqual(expect.objectContaining({
      id: 'same-id', status: 'in_progress', title: 'local progress',
    }));
  });

  test('preserves a take that wins between materialization validation and atomic create', () => {
    const payload = makeItem({ id: 'race-item', to_project: 'receiver', mem_mesh: {} });
    const result = materializeMemory(dir, JSON.stringify(payload), {
      cwd: root,
      projectId: 'receiver',
      beforePersist: () => {
        materializeMemory(dir, JSON.stringify(payload), { cwd: root, projectId: 'receiver' });
        take(dir, 'race-item', { cwd: root });
      },
    });

    expect(result).toEqual(expect.objectContaining({ created: false }));
    expect(result.item.status).toBe('in_progress');
    expect(readLedger(dir)).toEqual([expect.objectContaining({ id: 'race-item', status: 'in_progress' })]);
  });
});

describe('reconcileItemPin / reconcileAllPins — renotify, at most 1 pin per item', () => {
  test('no pin recorded at all (degraded-path item) -> creates exactly one pin', async () => {
    writeLedger(dir, makeItem({ id: 'never-sent' }), { cwd: root });
    const pinPort = makeFakePinPort();

    const report = await reconcileItemPin(dir, 'never-sent', pinPort, { cwd: root });

    expect(report.recreated).toBe(true);
    expect(pinPort.createCalls).toBe(1);
    const [onDisk] = readLedger(dir);
    expect(onDisk.mem_mesh.pin_id).toBe(report.pin_id);
  });

  test('live pin (in_progress) -> no action, no pin created', async () => {
    const pinPort = makeFakePinPort();
    pinPort.seedPin('pin-original', 'in_progress');
    writeLedger(dir, makeItem({ mem_mesh: { pin_id: 'pin-original' } }), { cwd: root });

    const report = await reconcileItemPin(dir, 'toss-20260719-a1b2c3', pinPort, { cwd: root });

    expect(report.recreated).toBe(false);
    expect(pinPort.createCalls).toBe(0);
    const [onDisk] = readLedger(dir);
    expect(onDisk.mem_mesh.pin_id).toBe('pin-original');
  });

  test('forced-completed pin (7-day auto-close) + 3 consecutive session starts -> exactly 1 new pin, not 3', async () => {
    const pinPort = makeFakePinPort();
    pinPort.seedPin('pin-original', 'in_progress');
    writeLedger(dir, makeItem({ mem_mesh: { pin_id: 'pin-original' } }), { cwd: root });

    // Sanity: while the pin is still alive, reconciling is a no-op.
    await reconcileItemPin(dir, 'toss-20260719-a1b2c3', pinPort, { cwd: root });
    expect(pinPort.createCalls).toBe(0);

    // Simulate mem-mesh's 7-day auto-close: the pin isn't deleted, its
    // status flips to 'completed' (session.py:164 / PRD C5).
    pinPort.forceCompleted('pin-original');

    // 3 consecutive "session starts" after expiry (PRD §7.5 R7 failure mode).
    const reports = [];
    for (let i = 0; i < 3; i += 1) {
      reports.push(await reconcileItemPin(dir, 'toss-20260719-a1b2c3', pinPort, { cwd: root }));
    }

    expect(pinPort.createCalls).toBe(1);
    expect(reports[0].recreated).toBe(true);
    expect(reports[1].recreated).toBe(false);
    expect(reports[2].recreated).toBe(false);

    const finalPinId = reports[0].pin_id;
    expect(finalPinId).not.toBe('pin-original');
    expect(reports[1].pin_id).toBe(finalPinId);
    expect(reports[2].pin_id).toBe(finalPinId);

    const [onDisk] = readLedger(dir);
    expect(onDisk.mem_mesh.pin_id).toBe(finalPinId);
    // Item content itself (status, title, why...) untouched by renotify.
    expect(onDisk.status).toBe('delivered');
  });

  test('dismissed item with a dead pin -> left alone, no renotify', async () => {
    const pinPort = makeFakePinPort();
    pinPort.seedPin('pin-original', 'in_progress');
    writeLedger(dir, makeItem({ status: 'dismissed', mem_mesh: { pin_id: 'pin-original' } }), { cwd: root });
    pinPort.forceCompleted('pin-original');

    const report = await reconcileItemPin(dir, 'toss-20260719-a1b2c3', pinPort, { cwd: root });

    expect(report.recreated).toBe(false);
    expect(pinPort.createCalls).toBe(0);
    const [onDisk] = readLedger(dir);
    expect(onDisk.mem_mesh.pin_id).toBe('pin-original');
    expect(onDisk.status).toBe('dismissed');
  });

  test('unknown id throws InboxItemNotFoundError, no pinPort calls', async () => {
    const pinPort = makeFakePinPort();
    writeLedger(dir, makeItem(), { cwd: root });

    await expect(reconcileItemPin(dir, 'ghost', pinPort, { cwd: root })).rejects.toThrow(InboxItemNotFoundError);
    expect(pinPort.createCalls).toBe(0);
    expect(pinPort.getStateCalls).toBe(0);
  });

  test('reconcileAllPins walks every item in the dir, at most 1 new pin each', async () => {
    const pinPort = makeFakePinPort();
    pinPort.seedPin('pin-a', 'in_progress');
    writeLedger(dir, makeItem({ id: 'item-a', mem_mesh: { pin_id: 'pin-a' } }), { cwd: root });
    writeLedger(dir, makeItem({ id: 'item-b', mem_mesh: undefined, created_at: '2026-07-19T05:00:00.000Z' }), { cwd: root });
    pinPort.forceCompleted('pin-a');

    const reports = await reconcileAllPins(dir, pinPort, { cwd: root });

    expect(reports).toHaveLength(2);
    expect(reports.every((r) => r.recreated)).toBe(true);
    expect(pinPort.createCalls).toBe(2);

    // Running it again immediately should not create any more pins.
    const secondPass = await reconcileAllPins(dir, pinPort, { cwd: root });
    expect(secondPass.every((r) => !r.recreated)).toBe(true);
    expect(pinPort.createCalls).toBe(2);
  });
});

/**
 * The direction `reconcileAllPins` structurally cannot see: it walks the
 * LEDGER, so a live pin whose local file never landed (or was lost) is
 * invisible to it — `reconcile()`'s Rule 3 is unreachable that way. This is
 * the drift that hid `toss-20260721-666aa5a0` for five days in the real
 * x-kit inbox while its pin stayed `in_progress`.
 */
describe('pinInventory — pin-side drift against the ledger', () => {
  const pin = (id, content, status = 'in_progress') => ({ id, content, status });

  test('a live pin with no ledger item is reported as materialize', () => {
    writeLedger(dir, makeItem({ id: 'toss-20260719-a1b2c3d4', mem_mesh: { pin_id: 'pin-known' } }), { cwd: root });

    const report = pinInventory(dir, [
      pin('pin-known', 'toss-20260719-a1b2c3d4 — already here'),
      pin('pin-orphan', 'toss-20260721-666aa5a0 — never materialized'),
    ]);

    const orphan = report.pins.find((p) => p.pin_id === 'pin-orphan');
    expect(orphan.action).toBe(INVENTORY_ACTIONS.MATERIALIZE);
    expect(orphan.toss_id).toBe('toss-20260721-666aa5a0');
    expect(report.pins.find((p) => p.pin_id === 'pin-known').action).toBe(INVENTORY_ACTIONS.NONE);
    expect(report.summary.materialize).toBe(1);
  });

  test('a pin without a toss id is unmappable, never guessed by title', () => {
    writeLedger(dir, makeItem({ id: 'toss-20260719-a1b2c3d4', mem_mesh: { pin_id: 'pin-known' } }), { cwd: root });

    const report = pinInventory(dir, [
      pin('pin-known', 'toss-20260719-a1b2c3d4 — already here'),
      pin('pin-legacy', 'land reports paused as ok'),
    ]);

    const legacy = report.pins.find((p) => p.pin_id === 'pin-legacy');
    expect(legacy.action).toBe(INVENTORY_ACTIONS.UNMAPPABLE);
    expect(legacy.toss_id).toBeNull();
    // The title matches an existing item verbatim — it still must not map.
    expect(report.summary.materialize).toBe(0);
  });

  test('an unresolved item whose pin is absent from a complete listing needs renotify', () => {
    writeLedger(dir, makeItem({ id: 'toss-20260719-a1b2c3d4', mem_mesh: { pin_id: 'pin-dead' } }), { cwd: root });

    const report = pinInventory(dir, []);
    expect(report.items[0].action).toBe(INVENTORY_ACTIONS.RENOTIFY);
    expect(report.summary.renotify).toBe(1);

    // --partial: a truncated page is not evidence the pin died.
    expect(pinInventory(dir, [], { complete: false }).summary.renotify).toBe(0);
  });

  test('a completed pin on an unresolved item needs renotify; terminal items are left alone', () => {
    writeLedger(dir, makeItem({ id: 'toss-20260719-a1b2c3d4', mem_mesh: { pin_id: 'pin-open' } }), { cwd: root });
    writeLedger(dir, makeItem({
      id: 'toss-20260719-d4e5f6a7', status: 'resolved', mem_mesh: { pin_id: 'pin-done' },
    }), { cwd: root });

    const report = pinInventory(dir, [
      pin('pin-open', 'toss-20260719-a1b2c3d4 — still open', 'completed'),
      pin('pin-done', 'toss-20260719-d4e5f6a7 — finished', 'completed'),
    ]);

    expect(report.pins.find((p) => p.pin_id === 'pin-open').action).toBe(INVENTORY_ACTIONS.RENOTIFY);
    expect(report.pins.find((p) => p.pin_id === 'pin-done').action).toBe(INVENTORY_ACTIONS.NONE);
    expect(report.summary.renotify).toBe(1);
  });

  test('an agreeing ledger and listing report no work, and a non-array is rejected', () => {
    writeLedger(dir, makeItem({ id: 'toss-20260719-a1b2c3d4', mem_mesh: { pin_id: 'pin-known' } }), { cwd: root });

    const report = pinInventory(dir, [pin('pin-known', 'toss-20260719-a1b2c3d4 — fine')]);
    expect(report.summary).toEqual({ materialize: 0, renotify: 0, unmappable: 0, none: 2 });

    expect(() => pinInventory(dir, { pins: [] })).toThrow(TypeError);
  });
});

describe('archived items stay closed', () => {
  const ID = 'toss-20260719-a1b2c3d4';
  const closedAt = '2026-07-20T00:00:00.000Z';
  const now = '2026-09-01T00:00:00.000Z';
  const closings = [
    ['resolved here', { status: 'resolved', resolved_at: closedAt }],
    ['dismissed here', { status: 'dismissed', resolved_at: closedAt }],
    ['resolved on another machine', {
      status: 'delivered', remote_state: { state: 'resolved', hosts: [], closed_by: 'other', checked_at: closedAt },
    }],
  ];

  for (const [label, closing] of closings) {
    test(`an item ${label} is neither reported nor materialized again after the archive sweep`, () => {
      const payload = makeItem({ id: ID, to_project: 'receiver', mem_mesh: { pin_id: 'pin-1' } });
      writeLedger(dir, { ...payload, ...closing }, { cwd: root });
      expect(archiveExpired(dir, { cwd: root, now }).archivedIds).toEqual([ID]);

      const report = pinInventory(dir, [{ id: 'pin-1', content: `${ID} — title`, status: 'completed' }]);
      expect(report.summary).toEqual({ materialize: 0, renotify: 0, unmappable: 0, none: 1 });
      expect(report.items).toEqual([]);

      const archived = readArchive(dir);
      const result = materializeMemory(dir, JSON.stringify(payload), { cwd: root, projectId: 'receiver' });
      expect(result).toEqual({ item: archived[0], created: false });
      expect(readLedger(dir)).toEqual([]);
      expect(readArchive(dir)).toEqual(archived);
    });
  }

  test('an item restored from the archive takes precedence over its archived copy', () => {
    const payload = makeItem({ id: ID, to_project: 'receiver', mem_mesh: { pin_id: 'pin-1' } });
    writeLedger(dir, { ...payload, status: 'resolved', resolved_at: closedAt }, { cwd: root });
    archiveExpired(dir, { cwd: root, now });
    writeLedger(dir, { ...payload, status: 'in_progress' }, { cwd: root });

    const report = pinInventory(dir, [{ id: 'pin-1', content: `${ID} — title`, status: 'completed' }]);
    expect(report.pins[0].action).toBe(INVENTORY_ACTIONS.RENOTIFY);
    const result = materializeMemory(dir, JSON.stringify(payload), { cwd: root, projectId: 'receiver' });
    expect(result.item.status).toBe('in_progress');
  });
});
