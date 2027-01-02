/**
 * x-inbox inbox operations — list/take/resolve/drop over a ledger dir, plus pin
 * re-notification (cross-project-handoff R7, R9).
 *
 * This module is the receiving side's interaction surface: a user (or the
 * `/xm:inbox` skill, wired separately in t9) lists what landed in
 * `.xm/inbox/`, takes one to start working on it, resolves completed work,
 * or drops one they don't want. These transitions use
 * `ledger.mjs`'s `readLedger`/`writeLedger` — this module owns no I/O of its
 * own beyond that.
 *
 * Out of scope on purpose: promoting a taken item into an x-build task.
 * `later promote` cannot carry an item's body (x-build tasks have no
 * `description` field to hold why/repro/fix_direction — confirmed by reading
 * x-build's task schema), so `take()` instead returns the full item so the
 * *caller* decides what to do with its content. Do not wire this into
 * `later promote` expecting the body to survive the trip.
 *
 * Pin re-notification (R7) is injected, not hardwired: this module never
 * imports a mem-mesh client. It depends only on the `PinPort` shape below,
 * which a sibling task (t6) is still finalizing the real implementation of.
 * Tests here use a fake; production wiring swaps in the real one without
 * touching this file.
 */

import {
  readLedger, writeLedger, writeLedgerIfAbsent, reconcile, RECONCILE_ACTIONS, validateItem, assertOwnedLedgerDir,
} from './ledger.mjs';
import { resolveMemMeshProjectId } from './target.mjs';
import { PIN_MEMORY_MARKER } from './toss.mjs';
import { archiveDirFor, describeArchived, readArchive } from './retention.mjs';
import { isClosedElsewhere, otherClaimants } from './state.mjs';
import { join, resolve } from 'node:path';

/**
 * Sort rank for `list()` — new work first, then work in progress, then
 * terminal items. Ties keep `readLedger`'s existing created_at-ascending
 * order (Array#sort is a stable sort in both V8 and JavaScriptCore/Bun).
 * An item somehow carrying a status outside `ledger.mjs`'s `STATUSES` (only
 * possible via a hand-edited or corrupted-but-parseable file, since
 * `readLedger` does not itself call `validateItem`) sorts last, defensively.
 */
const STATUS_RANK = Object.freeze({
  captured: 0,
  delivered: 0,
  in_progress: 1,
  actioned: 1,
  resolved: 2,
  dismissed: 3,
});

/** Thrown by take()/drop()/reconcileItemPin() when `id` matches no ledger item. */
export class InboxItemNotFoundError extends Error {
  constructor(id, message = `No inbox item with id ${JSON.stringify(id)}`) {
    super(message);
    this.name = 'InboxItemNotFoundError';
    this.id = id;
  }
}

/** Thrown when a mem-mesh memory body cannot safely become a local inbox item. */
/**
 * Thrown by `take()` when another machine already took or closed the item,
 * according to the shared state pins (`state.mjs`). Claims are advisory, so
 * `take(..., { force: true })` overrides a claim; a remote close is final.
 */
export class InboxClaimedError extends Error {
  constructor(message, item) {
    super(message);
    this.name = 'InboxClaimedError';
    this.item = item;
  }
}

/**
 * `code` tells "the body is not there" (`no_match`) apart from "this
 * response cannot show it" (`invalid_json`, `bad_shape`, `no_content`) and
 * `conflict`. A sender checking for an already-stored body may call `add`
 * only on `no_match`; any other code would store a second copy.
 */
export class InboxMaterializationError extends Error {
  constructor(message, code = 'rejected') {
    super(message);
    this.name = 'InboxMaterializationError';
    this.code = code;
  }
}

/**
 * Materialization is intentionally narrower than the shared ledger writer:
 * it is the receiving-side ingress and may only create files in this cwd's
 * `.xm/inbox`. `writeLedger()` also supports other owned ledgers such as an
 * outbox, which is right for its generic callers but wrong for a body read
 * from mem-mesh. Check before reading for a duplicate too, so this API cannot
 * be used to inspect another project's ledger.
 */
function assertOwnedInboxDir(dir, cwd) {
  const owner = resolve(cwd);
  const expected = join(owner, '.xm', 'inbox');
  const received = resolve(owner, dir);
  if (received !== expected) {
    throw new InboxMaterializationError(
      `refusing to materialize outside receiving inbox (dir=${JSON.stringify(received)}, expected=${JSON.stringify(expected)})`,
    );
  }
  return expected;
}

/**
 * Materialize one durable mem-mesh memory body into this project's inbox.
 *
 * The caller supplies the memory's `content` (the JSON body produced by
 * `buildMemMeshPayload()`), because this module intentionally has no MCP
 * client. The receiving skill obtains that content through mem-mesh and
 * passes it here. The transport payload normalizes `to_project` to the
 * target's mem-mesh project id, so strict equality with this cwd's identity
 * prevents one project's memory search result from entering another ledger.
 *
 * Existing ids are deliberately left byte-for-byte untouched. In particular,
 * a repeated memory search must not reset a locally progressed or terminal
 * item back to `delivered`, including one the retention sweep has archived.
 * This makes materialization idempotent while the
 * local ledger remains authoritative for receiving-side status.
 *
 * @param {string} dir receiving `.xm/inbox` directory
 * @param {string|object} memoryContent JSON memory content or an already-parsed item
 * @param {{ cwd?: string, projectId?: string, memoryId?: string, pinId?: string, beforePersist?: () => void }} [opts]
 * @returns {{ item: object, created: boolean }}
 */
export function materializeMemory(dir, memoryContent, opts = {}) {
  let payload;
  try {
    payload = typeof memoryContent === 'string' ? JSON.parse(memoryContent) : memoryContent;
  } catch {
    throw new InboxMaterializationError('memory content is not valid JSON');
  }

  try {
    validateItem(payload);
  } catch (err) {
    throw new InboxMaterializationError(`memory content is not a valid inbox item: ${err.message}`);
  }

  const cwd = opts.cwd ?? process.cwd();
  const inboxDir = assertOwnedInboxDir(dir, cwd);
  const receiverProject = opts.projectId ?? resolveMemMeshProjectId(cwd, { allowEnvOverride: true });
  if (payload.to_project !== receiverProject) {
    throw new InboxMaterializationError(
      `memory item targets ${JSON.stringify(payload.to_project)}, not receiving project ${JSON.stringify(receiverProject)}`,
    );
  }

  const mem_mesh = { ...payload.mem_mesh };
  if (typeof opts.memoryId === 'string' && opts.memoryId.length > 0) mem_mesh.memory_id = opts.memoryId;
  if (typeof opts.pinId === 'string' && opts.pinId.length > 0) mem_mesh.pin_id = opts.pinId;
  const item = { ...payload, status: 'delivered', mem_mesh };
  assertOwnedLedgerDir(archiveDirFor(inboxDir), cwd);
  // Read live before archive: the sweep moves an item in one rename, so this
  // order cannot miss one in transit. Return a live item without a write: the
  // sweep can archive it at any moment, and a create would then reopen it.
  const live = readLedger(inboxDir).find((entry) => entry.id === item.id);
  const existing = live ?? readArchive(inboxDir).find((entry) => entry.id === item.id);
  if (existing) return { item: existing, created: false };
  // `writeLedgerIfAbsent` performs the duplicate check atomically. A second
  // materialization can race with another session's take/resolve, but it may
  // only return that local state — never overwrite it with `delivered`.
  return writeLedgerIfAbsent(inboxDir, item, { cwd, beforeCommit: opts.beforePersist });
}

/**
 * Pick the delivery memory for `tossId` out of a raw mem-mesh `search` or
 * `context` response, so the receiving agent never decodes JSON by hand.
 *
 * Each search result's `content` is the toss body serialized as a string.
 * Agents copying that out of the search response's text kept writing the
 * outer-escaped form (`{\"id\":...}`) to disk, which then failed to parse
 * (astar, toss-20261118-50dd3e62). Taking the whole response removes that
 * decoding step from the agent entirely.
 *
 * Matches on the body's own `id`, never on ranking order: a search for a
 * toss id can also return unrelated memories that merely mention it.
 * Several memories with byte-identical content (a retried `add`) are one
 * delivery; differing bodies under one toss id are refused rather than
 * guessed between.
 *
 * mem-mesh `search` returns `title`/`abstract` summaries without `content`
 * unless asked for `read_view: "raw"` and `response_format: "full"`. A
 * response whose memories all lack `content` is reported as such, because
 * it proves nothing about whether the body exists
 * (toss-20261209-ed751aa5 was refused this way while its body was stored).
 *
 * @param {string|object|object[]} searchResponse a `search` envelope
 *   (`{results:[...]}`) or its `results` array, or a `context` response
 *   (`{primary_memory}`, or `{memories:[{primary_memory}]}` for `ids`)
 * @param {string} tossId
 * @returns {{ content: string, memoryId: string|null }}
 */
export function selectTossMemory(searchResponse, tossId) {
  let parsed;
  try {
    parsed = typeof searchResponse === 'string' ? JSON.parse(searchResponse) : searchResponse;
  } catch {
    throw new InboxMaterializationError('search response is not valid JSON', 'invalid_json');
  }
  const results = responseMemories(parsed);
  if (results === null) {
    throw new InboxMaterializationError('expected a mem-mesh search response (`results`) or a context response (`primary_memory` or `memories`)', 'bad_shape');
  }
  if (results.length > 0 && !results.some((r) => typeof r?.content === 'string')) {
    throw new InboxMaterializationError(
      `none of the ${results.length} memories in the response carries \`content\` (search returns summaries by default): `
        + 'fetch the body with context(memory_id, read_view="raw", response_format="full"), '
        + 'or search with read_view="raw" and response_format="full"',
      'no_content',
    );
  }

  const matches = [];
  for (const result of results) {
    if (typeof result?.content !== 'string') continue;
    let body;
    try {
      body = JSON.parse(result.content);
    } catch {
      continue;
    }
    if (body?.id === tossId) matches.push(result);
  }
  if (matches.length === 0) {
    throw new InboxMaterializationError(
      `no search result carries a body with id ${JSON.stringify(tossId)} (${results.length} result(s) checked)`,
      'no_match',
    );
  }
  if (new Set(matches.map((m) => m.content)).size > 1) {
    throw new InboxMaterializationError(
      `search results hold different bodies for ${JSON.stringify(tossId)}: memories ${matches.map((m) => m.id).join(', ')}`,
      'conflict',
    );
  }
  const [first] = matches;
  return { content: first.content, memoryId: typeof first.id === 'string' ? first.id : null };
}

/** Memories in a `search` or `context` response; `null` for any other shape. */
function responseMemories(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.results)) return parsed.results;
  if (parsed?.primary_memory) return [parsed.primary_memory];
  if (Array.isArray(parsed?.memories)) return parsed.memories.map((m) => m?.primary_memory).filter(Boolean);
  return null;
}

function findItemOrThrow(dir, id) {
  const items = readLedger(dir);
  const item = items.find((i) => i.id === id);
  if (!item) throw new InboxItemNotFoundError(id, describeArchived(dir, id) ?? undefined);
  return item;
}

/**
 * List every ledger item in `dir`, unresolved-first. Callers MUST address
 * items by `.id` (stable, part of the schema) — never by an index into this
 * array. The list is recomputed from disk on every call, so an index a
 * caller cached from a previous call can silently point at a different item
 * once anything else in the dir changes; `id` cannot.
 *
 * @param {string} dir
 * @returns {object[]} full ledger items, sorted new < in-progress < terminal
 */
export function list(dir) {
  const items = readLedger(dir);
  return [...items].sort((a, b) => {
    const ra = STATUS_RANK[a?.status] ?? 99;
    const rb = STATUS_RANK[b?.status] ?? 99;
    return ra - rb;
  });
}

/**
 * Mark an item `in_progress` — the caller has started working on it. Returns
 * the full updated item (why/repro/fix_direction included) so the caller can
 * act on its content; this function does no promotion of its own (see
 * module header). Throws `InboxItemNotFoundError` and writes nothing when
 * `id` does not exist (PRD §7.5 R9).
 *
 * @param {string} dir
 * @param {string} id
 * @param {{ cwd?: string }} [opts] forwarded to writeLedger's ownership check
 * @returns {object} the updated item
 */
export function take(dir, id, opts = {}) {
  const item = findItemOrThrow(dir, id);
  // A terminal report has an immutable receipt/provenance chain. Re-opening
  // it through `take` would leave that receipt attached to an in-progress
  // item and make a later terminal transition contradictory.
  if (item.status === 'resolved' || item.status === 'dismissed') return item;
  if (isClosedElsewhere(item)) {
    const { state, closed_by: by } = item.remote_state;
    throw new InboxClaimedError(`${id} was already ${state} on ${by ?? 'another machine'}; nothing to take`, item);
  }
  const claimants = otherClaimants(item, opts.host);
  if (claimants.length > 0 && !opts.force) {
    throw new InboxClaimedError(
      `${id} is already taken on ${claimants.join(', ')} (as of ${item.remote_state.checked_at ?? 'unknown'}); `
        + 'use --force to take it anyway, for example when that machine abandoned it',
      item,
    );
  }
  const { resolved_at: _resolvedAt, ...openItem } = item;
  const updated = {
    ...openItem,
    status: 'in_progress',
    updated_at: new Date(opts.now ?? Date.now()).toISOString(),
  };
  writeLedger(dir, updated, opts);
  return updated;
}

/**
 * Mark an item `resolved` after its fix has actually completed. This is
 * deliberately separate from `take`: starting work is not proof of
 * completion. The terminal timestamp drives the retention clock.
 *
 * @param {string} dir
 * @param {string} id
 * @param {{ cwd?: string, now?: Date|string|number }} [opts]
 * @returns {object} the updated item
 */
export function resolveItem(dir, id, opts = {}) {
  const item = findItemOrThrow(dir, id);
  // Terminal states are immutable. A late resolve must not turn a prior
  // dismissal into a contradictory terminal receipt (or vice versa).
  if (item.status === 'resolved' || item.status === 'dismissed') return item;
  const at = new Date(opts.now ?? Date.now()).toISOString();
  const updated = { ...item, status: 'resolved', updated_at: at, resolved_at: at };
  writeLedger(dir, updated, opts);
  return updated;
}

/**
 * Mark an item `dismissed` — the caller does not want it. Throws
 * `InboxItemNotFoundError` and writes nothing when `id` does not exist (PRD
 * §7.5 R9).
 *
 * @param {string} dir
 * @param {string} id
 * @param {{ cwd?: string }} [opts] forwarded to writeLedger's ownership check
 * @returns {object} the updated item
 */
export function drop(dir, id, opts = {}) {
  const item = findItemOrThrow(dir, id);
  if (item.status === 'resolved' || item.status === 'dismissed') return item;
  const at = new Date(opts.now ?? Date.now()).toISOString();
  const updated = { ...item, status: 'dismissed', updated_at: at, resolved_at: at };
  writeLedger(dir, updated, opts);
  return updated;
}

/**
 * Pin transport port — the only seam this module has onto mem-mesh. The real
 * binding (pin_add/pin_get/pin_complete over MCP) is intentionally NOT
 * implemented here; this module depends only on this shape, so tests can
 * supply a fake without touching this file.
 *
 * As of t11, there is also no real implementation of this port anywhere in
 * `xm/lib/x-inbox-cli.mjs` — a plain Node CLI process cannot call an MCP tool
 * (no MCP session, no auth; see toss.mjs's header for the full story), so it
 * cannot implement `getState`/`create` by making a network call. Production
 * reconciliation instead happens SKILL-side: the skill calls
 * `mcp__mem-mesh__pin_get` itself for a pin id it already has (from
 * `xm inbox list --json`'s `mem_mesh.pin_id`), applies the same two rules
 * `reconcile()` encodes for a dead pin (not found, or `status: 'completed'`
 * → renotify), calls `mcp__mem-mesh__pin_add` itself when renotifying, and
 * writes the new id back via `ledger.mjs`'s `recordMemMesh()` (exposed as
 * `xm inbox record <id> --pin-id <id> --scope inbox`). This module's
 * `reconcileGivenItem`/`reconcileAllPins`/`reconcileItemPin` below remain
 * correct, pure-injection implementations of that same decision logic and
 * stay covered by tests with a fake `PinPort` — they are just not wired to a
 * live implementation in this codebase's CLI anymore. A future non-CLI
 * caller that DOES hold a live MCP/HTTP session (unlike this CLI) can still
 * satisfy this same `PinPort` shape and reuse these functions unmodified.
 *
 * @typedef {Object} PinState
 * @property {'in_progress'|'completed'} status
 *
 * @typedef {Object} PinPort
 * @property {(pinId: string) => (PinState|null)|Promise<PinState|null>} getState
 *   Look up a pin's current status by id. Return `null` when there is no
 *   live record for it at all (never created, hard-deleted, whatever the
 *   real backend's equivalent of "gone" is).
 * @property {(item: object) => ({pin_id: string})|Promise<{pin_id: string}>} create
 *   Create a brand-new pin seeded from a ledger item's content and return
 *   its id.
 */

/**
 * Reconcile one ledger item's pin state against `ledger.mjs`'s `reconcile()`
 * and recreate the pin when the transport is dead but the item is still
 * unresolved (PRD R7 / §8 state-consistency table, row 2 "재고지").
 *
 * `RENOTIFY` (no live pin at all) and `SYNC_STATUS` (pin exists but reports
 * `completed`) are BOTH treated as "recreate the pin" here, not just
 * `RENOTIFY`: per PRD C5, this codebase's only path to a completed pin is
 * mem-mesh's 7-day auto-close (`_auto_close_stale_pins`, `session.py:164`) —
 * a delivery pin is never marked complete by genuine user action on the
 * receiving side (that's what `take`/`drop` are for, and they never touch
 * `mem_mesh.pin_id`). So a completed pin always means "expired," whether a
 * given `PinPort` implementation happens to surface that as `null` or as
 * `{status:'completed'}`. `ledger.mjs` itself only inspects raw pin state and
 * intentionally leaves this equivalence to the caller (see its `reconcile()`
 * jsdoc) — this is that caller's decision.
 *
 * At-most-one-pin-per-item (PRD §7.5 R7) falls out of persistence, not a
 * separate lock: once a new pin's id is written back into the item's
 * `mem_mesh.pin_id`, the next call observes that pin as live (assuming the
 * injected `pinPort` reports newly-created pins as `in_progress`) and takes
 * the `NONE` branch — no new pin gets created. Calling this repeatedly with
 * the same `pinPort` (e.g. once per session start) is therefore safe.
 *
 * Nothing is recreated for an already-terminal item — `reconcile()`'s
 * `ledgerUnresolved` check already excludes it from both RENOTIFY and
 * SYNC_STATUS, so a dead pin on a dismissed item is correctly left alone.
 *
 * @param {string} dir
 * @param {object} item a full ledger item (already read)
 * @param {PinPort} pinPort
 * @param {{ cwd?: string }} [opts]
 * @returns {Promise<{ id: string, action: string, reason: string, pin_id: string|null, recreated: boolean }>}
 */
async function reconcileGivenItem(dir, item, pinPort, opts) {
  const pinId = item.mem_mesh?.pin_id ?? null;
  const pinState = pinId ? await pinPort.getState(pinId) : null;
  const result = reconcile(pinState, item);

  const deadTransport = result.action === RECONCILE_ACTIONS.RENOTIFY
    || result.action === RECONCILE_ACTIONS.SYNC_STATUS;

  if (!deadTransport) {
    return { id: item.id, action: result.action, reason: result.reason, pin_id: pinId, recreated: false };
  }

  const created = await pinPort.create(item);
  const newPinId = created?.pin_id;
  if (typeof newPinId !== 'string' || newPinId.length === 0) {
    throw new TypeError('reconcileGivenItem: pinPort.create() must resolve to { pin_id: string }');
  }

  const updated = { ...item, mem_mesh: { ...item.mem_mesh, pin_id: newPinId } };
  writeLedger(dir, updated, opts);
  return { id: item.id, action: result.action, reason: result.reason, pin_id: newPinId, recreated: true };
}

/**
 * Reconcile a single item by id. Throws `InboxItemNotFoundError` (no writes,
 * no pinPort calls) when `id` does not exist.
 *
 * @param {string} dir
 * @param {string} id
 * @param {PinPort} pinPort
 * @param {{ cwd?: string }} [opts]
 */
export async function reconcileItemPin(dir, id, pinPort, opts = {}) {
  const item = findItemOrThrow(dir, id);
  return reconcileGivenItem(dir, item, pinPort, opts);
}

/**
 * Reconcile every item currently in `dir` (e.g. run once per session start).
 * Never throws for an empty or missing dir — `readLedger` already reads a
 * missing dir as `[]`.
 *
 * @param {string} dir
 * @param {PinPort} pinPort
 * @param {{ cwd?: string }} [opts]
 * @returns {Promise<Array<{ id: string, action: string, reason: string, pin_id: string|null, recreated: boolean }>>}
 */
export async function reconcileAllPins(dir, pinPort, opts = {}) {
  const items = readLedger(dir);
  const reports = [];
  for (const item of items) {
    reports.push(await reconcileGivenItem(dir, item, pinPort, opts));
  }
  return reports;
}

/**
 * A new toss pin's content is `<toss id> — <title>`. Pins predating that
 * convention carry only a title, which is why they cannot be mapped back to
 * a delivery: a title search is a guess, and guessing here would materialize
 * the wrong body into this ledger.
 */
const TOSS_ID_IN_PIN = /^(toss-\d{8}-[0-9a-f]{8})\b/;

function pinTossId(content) {
  const match = typeof content === 'string' ? TOSS_ID_IN_PIN.exec(content.trim()) : null;
  return match ? match[1] : null;
}

/** The body's memory id at the end of a pin (`toss.mjs` PIN_MEMORY_MARKER); null for older pins. */
function pinMemoryId(content) {
  if (typeof content !== 'string') return null;
  const at = content.lastIndexOf(PIN_MEMORY_MARKER);
  if (at < 0) return null;
  const id = content.slice(at + PIN_MEMORY_MARKER.length).trim();
  return /^[A-Za-z0-9_-]{8,100}$/.test(id) ? id : null;
}

/** Actions `pinInventory()` reports. `RECONCILE_ACTIONS` names the decision;
 *  these name the work the skill must then perform through MCP. */
export const INVENTORY_ACTIONS = Object.freeze({
  NONE: 'none',
  MATERIALIZE: 'materialize',
  RENOTIFY: 'renotify',
  UNMAPPABLE: 'unmappable',
});

/**
 * Compare a mem-mesh pin listing against this project's ledger and report
 * what the skill has to do about each side. Pure and network-free (the t11
 * invariant): the caller — which is the only party holding an MCP session —
 * passes in `pin_list`'s result and acts on the report.
 *
 * This exists because `reconcileAllPins()` iterates the LEDGER, so
 * `reconcile()`'s Rule 3 (`SELF_CREATE`: a live pin with no local item) is
 * unreachable through it — a delivery whose local file never landed, or was
 * lost, is invisible to every read path the CLI has. That is not
 * hypothetical: `toss-20260721-666aa5a0` was taken on 2026-07-21 and its
 * local file was gone by 2026-07-26 while its pin stayed `in_progress`, and
 * nothing surfaced the gap. Driving the same decision function from the pin
 * side closes that direction.
 *
 * The reverse direction comes for free and needs no per-pin `pin_get`: a
 * ledger item whose `mem_mesh.pin_id` does not appear in a complete listing
 * is a pin that no longer exists.
 *
 * @param {string} dir
 * @param {Array<{ id: string, content?: string, status?: string }>} pins
 *   The de-duplicated union of explicit `open`, `in_progress`, and
 *   `completed` `mcp__mem-mesh__pin_list(tags:["inbox"], status=...)`
 *   results. A status-less call is not a complete inventory: the server may
 *   apply a default status and omit live delivery pins.
 * @param {{ complete?: boolean }} [opts]
 *   `complete` (default true) asserts `pins` is the whole inbox-tagged
 *   listing, not a truncated page. When false, absent-from-listing is not
 *   treated as evidence a pin died, so no `renotify` is reported.
 * @returns {{ pins: Array<object>, items: Array<object>, summary: object }}
 */
export function pinInventory(dir, pins, opts = {}) {
  if (!Array.isArray(pins)) {
    throw new TypeError('pinInventory: pins must be an array (pin_list\'s `pins`)');
  }
  const complete = opts.complete !== false;
  const items = readLedger(dir);
  const byId = new Map([...readArchive(dir), ...items].map((item) => [item.id, item]));
  const listedPinIds = new Set(pins.map((pin) => pin?.id).filter((id) => typeof id === 'string'));

  const pinReports = pins.map((pin) => {
    const tossId = pinTossId(pin?.content);
    const base = {
      pin_id: pin?.id ?? null, toss_id: tossId, memory_id: pinMemoryId(pin?.content), content: pin?.content ?? null,
    };
    if (tossId === null) {
      // Report it rather than guessing — the skill asks the sender to re-toss.
      return { ...base, action: INVENTORY_ACTIONS.UNMAPPABLE, reason: 'pin_has_no_toss_id' };
    }
    const item = byId.get(tossId) ?? null;
    if (isClosedElsewhere(item)) {
      // Another machine's resolve completed this delivery pin; not a dead pin.
      return { ...base, action: INVENTORY_ACTIONS.NONE, reason: 'closed_elsewhere' };
    }
    // A listed pin exists by construction; mem-mesh's 7-day auto-close is the
    // only way it reads `completed` (see reconcileGivenItem's note).
    const pinState = { status: pin?.status === 'completed' ? 'completed' : 'in_progress' };
    const decision = reconcile(pinState, item);
    if (decision.action === RECONCILE_ACTIONS.SELF_CREATE) {
      return { ...base, action: INVENTORY_ACTIONS.MATERIALIZE, reason: decision.reason };
    }
    if (decision.action === RECONCILE_ACTIONS.SYNC_STATUS) {
      return { ...base, action: INVENTORY_ACTIONS.RENOTIFY, reason: decision.reason };
    }
    return { ...base, action: INVENTORY_ACTIONS.NONE, reason: decision.reason };
  });

  const itemReports = items.map((item) => {
    const pinId = item.mem_mesh?.pin_id ?? null;
    const base = { id: item.id, status: item.status, pin_id: pinId };
    if (!complete) return { ...base, action: INVENTORY_ACTIONS.NONE, reason: 'listing_incomplete' };
    if (isClosedElsewhere(item)) return { ...base, action: INVENTORY_ACTIONS.NONE, reason: 'closed_elsewhere' };
    if (pinId !== null && listedPinIds.has(pinId)) {
      return { ...base, action: INVENTORY_ACTIONS.NONE, reason: 'pin_listed' };
    }
    const decision = reconcile(null, item);
    return {
      ...base,
      action: decision.action === RECONCILE_ACTIONS.RENOTIFY
        ? INVENTORY_ACTIONS.RENOTIFY
        : INVENTORY_ACTIONS.NONE,
      reason: decision.reason,
    };
  });

  const summary = { materialize: 0, renotify: 0, unmappable: 0, none: 0 };
  for (const report of [...pinReports, ...itemReports]) {
    if (report.action === INVENTORY_ACTIONS.MATERIALIZE) summary.materialize += 1;
    else if (report.action === INVENTORY_ACTIONS.RENOTIFY) summary.renotify += 1;
    else if (report.action === INVENTORY_ACTIONS.UNMAPPABLE) summary.unmappable += 1;
    else summary.none += 1;
  }
  return { pins: pinReports, items: itemReports, summary };
}
