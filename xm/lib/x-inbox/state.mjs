/**
 * x-inbox shared state — what other machines did with a delivered toss.
 *
 * A receiver's `.xm/inbox` is per machine. Without a shared record, a toss
 * taken on one machine still looks new on the others, and a report resolved
 * on one machine is re-notified by another (the resolve completes the
 * delivery pin, which `reconcile()` reads as a dead pin).
 *
 * Each transition (`take`, `resolve`, `drop`) therefore also leaves a "state
 * pin" in the receiver's mem-mesh space, tagged `[STATE_PIN_TAG, <toss id>]`
 * so one `pin_list(tags=[...])` call finds exactly that toss's states. The
 * sender can read the same pins from any machine.
 *
 * Ordering: `pin_list` returns no timestamps, so states are ranked, not
 * timed: a terminal state (`resolved`, `dropped`) wins over `taken`. Claims
 * are advisory: pins have no compare-and-set, so two machines can still take
 * the same toss at the same moment; this only makes the earlier claim visible.
 *
 * Pure apart from `applyRemoteStates()`, which writes only this cwd's
 * `.xm/inbox` through `writeLedger()`. No network calls.
 */

import { hostname } from 'node:os';

import { readLedger, writeLedger } from './ledger.mjs';

export const STATE_PIN_TAG = 'inbox-state';

/** Shared states, strongest last. `dropped` is the receiver's `dismissed`. */
export const SHARED_STATES = Object.freeze(['taken', 'resolved', 'dropped']);
const TERMINAL_SHARED = new Set(['resolved', 'dropped']);

const STATE_PIN_PATTERN = /^inbox-state (taken|resolved|dropped) · (toss-\d{8}-[0-9a-f]{8}) · (\S+)(?: · (\S+))?$/;

/**
 * This machine's name in state pins. `XM_MACHINE_ID` overrides the hostname.
 * Whitespace becomes `-`: the pin format separates fields with spaces, and a
 * name with a space would make every pin this machine writes unparseable.
 */
export function machineName() {
  const override = process.env.XM_MACHINE_ID;
  const name = typeof override === 'string' && override.trim() ? override.trim() : hostname();
  return name.replace(/\s+/g, '-');
}

/** Map a ledger status to its shared state; null for states that are not shared. */
export function sharedStateFor(status) {
  if (status === 'in_progress' || status === 'actioned') return 'taken';
  if (status === 'resolved') return 'resolved';
  if (status === 'dismissed') return 'dropped';
  return null;
}

/**
 * MCP arguments for the state pin of one transition. The pin goes into the
 * receiver's own space (`item.to_project`, its mem-mesh id after
 * materialization). The skill completes the pin right after creating it, so
 * state pins never count as open work at session start.
 *
 * @returns {{ content: string, project_id: string, tags: string[], importance: number }}
 */
export function buildStatePinAdd(item, state, opts = {}) {
  if (!SHARED_STATES.includes(state)) throw new TypeError(`buildStatePinAdd: unknown state ${JSON.stringify(state)}`);
  const host = opts.host ?? machineName();
  const at = new Date(opts.now ?? Date.now()).toISOString();
  return {
    content: `inbox-state ${state} · ${item.id} · ${host} · ${at}`,
    project_id: item.to_project,
    tags: [STATE_PIN_TAG, item.id],
    importance: 1,
  };
}

/** Parse one pin from `pin_list`; null when it is not a state pin. */
export function parseStatePin(pin) {
  const match = typeof pin?.content === 'string' ? STATE_PIN_PATTERN.exec(pin.content.trim()) : null;
  if (!match) return null;
  return { pin_id: pin.id ?? null, state: match[1], toss_id: match[2], host: match[3], at: match[4] ?? null };
}

/**
 * Collect pins from a file the skill wrote: one `pin_list` envelope, a
 * `pins` array, or an array of envelopes (one per status call).
 */
export function pinsFromResponse(parsed) {
  if (Array.isArray(parsed)) {
    return parsed.flatMap((entry) => (Array.isArray(entry?.pins) ? entry.pins : [entry]));
  }
  if (Array.isArray(parsed?.pins)) return parsed.pins;
  throw new TypeError('expected pin_list output: an envelope with `pins`, a pins array, or an array of envelopes');
}

/**
 * Summarize state pins per toss id.
 *
 * @returns {Map<string, { state: string, hosts: string[], closed_by: string|null, pin_ids: string[] }>}
 *   `hosts` are the machines that took the toss; `closed_by` is the machine
 *   that resolved or dropped it.
 */
export function summarizeStates(pins) {
  const byToss = new Map();
  for (const pin of pins) {
    const parsed = parseStatePin(pin);
    if (!parsed) continue;
    const entry = byToss.get(parsed.toss_id) ?? { state: 'taken', hosts: [], closed_by: null, pin_ids: [] };
    if (parsed.pin_id && !entry.pin_ids.includes(parsed.pin_id)) entry.pin_ids.push(parsed.pin_id);
    if (TERMINAL_SHARED.has(parsed.state)) {
      if (!TERMINAL_SHARED.has(entry.state)) {
        entry.state = parsed.state;
        entry.closed_by = parsed.host;
      }
    } else if (!entry.hosts.includes(parsed.host)) {
      entry.hosts.push(parsed.host);
    }
    byToss.set(parsed.toss_id, entry);
  }
  return byToss;
}

/** True when another machine resolved or dropped an item that is still open here. */
export function isClosedElsewhere(item) {
  return TERMINAL_SHARED.has(item?.remote_state?.state)
    && item.status !== 'resolved' && item.status !== 'dismissed';
}

/** Machines other than `host` that took the item; empty when none. */
export function otherClaimants(item, host = machineName()) {
  if (item?.remote_state?.state !== 'taken') return [];
  return (item.remote_state.hosts ?? []).filter((h) => h !== host);
}

/**
 * Record the shared state of each local inbox item that has state pins.
 * Items without pins in `pins` are left alone: an absent pin is not evidence
 * of anything, because the skill queries pins per item.
 *
 * @returns {Array<{ toss_id: string, state: string, hosts: string[], closed_by: string|null, local_status: string|null, changed: boolean }>}
 */
export function applyRemoteStates(dir, pins, opts = {}) {
  const summary = summarizeStates(pins);
  const items = new Map(readLedger(dir).map((item) => [item.id, item]));
  const checkedAt = new Date(opts.now ?? Date.now()).toISOString();
  const reports = [];
  for (const [tossId, entry] of summary) {
    const item = items.get(tossId) ?? null;
    const remote = { state: entry.state, hosts: entry.hosts, closed_by: entry.closed_by };
    let changed = false;
    if (item) {
      const previous = item.remote_state ?? {};
      const same = previous.state === remote.state && previous.closed_by === remote.closed_by
        && JSON.stringify(previous.hosts ?? []) === JSON.stringify(remote.hosts);
      if (!same) {
        writeLedger(dir, { ...item, remote_state: { ...remote, checked_at: checkedAt } }, opts);
        changed = true;
      }
    }
    reports.push({ toss_id: tossId, ...remote, local_status: item?.status ?? null, changed });
  }
  return reports;
}

/**
 * Sender-side view of one toss from the pins tagged with its id in the
 * target's space (`pin_list(project_id=<target>, tags=[<toss id>])` for each
 * status). Works on any machine: it needs no outbox.
 */
export function remoteStatus(tossId, pins) {
  const delivery = pins.filter((pin) => Array.isArray(pin?.tags) && pin.tags.includes('inbox')
    && typeof pin.content === 'string' && pin.content.trim().startsWith(`${tossId} `));
  const entry = summarizeStates(pins.filter((pin) => parseStatePin(pin)?.toss_id === tossId)).get(tossId);
  return {
    toss_id: tossId,
    delivered: delivery.length > 0,
    delivery_pins: delivery.map((pin) => ({ pin_id: pin.id ?? null, status: pin.status ?? null })),
    state: entry?.state ?? (delivery.length > 0 ? 'delivered' : 'unknown'),
    taken_by: entry?.hosts ?? [],
    closed_by: entry?.closed_by ?? null,
  };
}
