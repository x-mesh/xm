/**
 * x-inbox retention — bounds inbox/outbox ledger growth without ever risking
 * an unresolved item (cross-project-handoff R11, PRD Q1).
 *
 * Confirmed policy (Q1, decided over ledger-append growth from x-build's
 * later.mjs — see file header there for the anti-pattern this avoids):
 *
 *   - Only TERMINAL items (`status` is `resolved` or `dismissed`) are ever
 *     archived, and only after `DEFAULT_RETENTION_DAYS` (30) have passed.
 *   - `delivered` (unresolved) items are kept forever, no matter their age.
 *     An open-count cap was rejected on purpose: capping would make `toss`
 *     refuse new deliveries while the inbox owner is busy — exactly when
 *     they're least likely to stop and clear it out, so the tool stops
 *     getting used. Deleting terminal items outright was also rejected:
 *     archive must be reversible (see `readArchive()` below), not deletion.
 *
 * ── Which timestamp starts the 30-day clock? ──────────────────────────────
 * The shared ledger schema (`ledger.mjs`, deliberately not modified here)
 * requires `created_at` but does not mandate a status-transition timestamp —
 * no future writer is guaranteed to stamp `resolved_at`/`updated_at` when it
 * flips `status` to `resolved`/`dismissed`. `terminalSince()` below prefers
 * `resolved_at`, then `updated_at`, then falls back to `created_at`. Falling
 * back can only make the clock start EARLIER than the true transition time
 * (an item can't become terminal before it was created), never later — so
 * the worst case is archiving a terminal item a bit sooner than "30 days
 * since it closed." That costs nothing because archiving relocates, it does
 * not delete (see below), and it only ever affects items already terminal —
 * it can never pull in an unresolved item early. If a later writer (the
 * `/xm:inbox resolve|drop` CLI stamps `resolved_at` on transition,
 * this module picks it up automatically with no changes needed here.
 *
 * ── Where archived items go, and why ───────────────────────────────────────
 * Archived items move to `<ledgerDir>/archive/<id>.json` — same per-item
 * file convention as the live ledger, just one directory level down. Chosen
 * over the alternatives:
 *
 *   - A single combined `archive.json` array (rejected): every archive pass
 *     would need a read-modify-write of the whole file, re-introducing the
 *     exact unbounded-single-file growth (and lock contention) this task
 *     exists to avoid. Per-item files make each archive operation an
 *     independent, idempotent, atomic rename (no new schema).
 *   - Placing it directly as a `.json` file inside the ledger dir (rejected):
 *     `readLedger()` (ledger.mjs) globs every `*.json` file in the directory
 *     it's given and JSON.parses each one as an item. A bare archive file
 *     sitting next to live items would get parsed and returned as a bogus
 *     "item" by every future `readLedger(ledgerDir)` call. A subdirectory
 *     name (`archive`) does not end in `.json`, so `readdirSync(...).filter(f
 *     => f.endsWith('.json'))` skips it entirely — no collision, verified
 *     against the exact filter in ledger.mjs `readLedger()`.
 *   - Sharding by year-month (rejected, at least for now): adds a filename
 *     scheme and multi-file reads for recovery with no payoff at the volume
 *     this system runs at (single user, local project-to-project handoffs).
 *     Revisit only if `archive/` itself needs pagination.
 *
 * Recoverability: an archived item is a file, unchanged, just moved. To
 * restore one, read it back (`readArchive()` below) and `writeLedger(dir,
 * item)` — no format translation needed.
 *
 * ── When does this run? ────────────────────────────────────────────────────
 * No cron, no session hook — deliberately (forbidden by the task, and this
 * project already has one cautionary tale: `later.mjs` never reaps anything
 * at all). Instead, `archiveExpired()` is meant to be called opportunistically
 * by every `/xm:inbox` subcommand that reads the ledger (`list`, `take`,
 * `drop` — R9, not yet built as of this file) BEFORE it calls `readLedger()`.
 * This is a deliberate design constraint, not a placeholder: `ledger.mjs` is
 * off-limits for edits, so the sweep cannot be embedded inside `readLedger()`
 * itself — it has to be an explicit call at each read call site. The sweep is
 * cheap (one directory listing + zero-to-few small file writes) and fully
 * idempotent (an already-archived item's source file is simply gone, so a
 * second pass over the same items is a safe no-op) — safe to call
 * unconditionally on every invocation, no debouncing required.
 */

import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { readLedger, moveLedgerItem, assertOwnedLedgerDir } from './ledger.mjs';

/** Default retention window in days. Exposed as a named export (not just a
 * magic number below) so a future config layer (`xm config`) can override it
 * per-project — that wiring is out of scope here; this constant is the seam. */
export const DEFAULT_RETENTION_DAYS = 30;

/** `status` values that make an item eligible for archiving. `delivered`
 * (unresolved) is deliberately absent — see file header. */
export const TERMINAL_STATUSES = Object.freeze(['resolved', 'dismissed']);

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function toEpochMs(value) {
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * True when `item.status` is one of `TERMINAL_STATUSES`, or when another
 * machine resolved or dropped the item (`remote_state`, see state.mjs).
 * Without the second case a report closed elsewhere would stay in this
 * machine's live ledger forever.
 */
export function isTerminal(item) {
  return !!item && (TERMINAL_STATUSES.includes(item.status) || REMOTE_TERMINAL.has(item.remote_state?.state));
}

const REMOTE_TERMINAL = new Set(['resolved', 'dropped']);

/**
 * The timestamp the 30-day retention clock runs from. See file header for
 * why the fallback chain is safe (can only undercount age, never overcount).
 */
export function terminalSince(item) {
  if (!TERMINAL_STATUSES.includes(item?.status) && REMOTE_TERMINAL.has(item?.remote_state?.state)) {
    return item.remote_state.checked_at ?? item.created_at;
  }
  return item?.resolved_at ?? item?.updated_at ?? item?.created_at;
}

/**
 * Pure decision function — no I/O, no `Date.now()` inside. `now` is always
 * caller-supplied (`Date` instance or ISO string) so tests never depend on
 * the wall clock. This is the single source of truth for "is this item
 * archivable"; both `partitionForArchive()` and `archiveExpired()` below
 * route through it.
 *
 * @param {object} item - a parsed ledger item (see ledger.mjs schema)
 * @param {Date | string} now - current time, caller-supplied
 * @param {number} [retentionDays] - defaults to DEFAULT_RETENTION_DAYS
 * @returns {boolean}
 */
export function isArchivable(item, now, retentionDays = DEFAULT_RETENTION_DAYS) {
  // Core invariant (R11 / Q1): unresolved items are NEVER archived, at any
  // age. This check alone is what keeps a 300-day-old `delivered` item safe.
  if (!isTerminal(item)) return false;

  const sinceMs = toEpochMs(terminalSince(item));
  if (!Number.isFinite(sinceMs)) return false; // missing/malformed timestamp -> never auto-archive; stay visible rather than silently vanish

  const nowMs = toEpochMs(now);
  if (!Number.isFinite(nowMs)) return false;

  const thresholdMs = retentionDays * MS_PER_DAY;
  // Inclusive at the boundary: "30 days after" means archivable AT 30 days
  // elapsed, not only strictly past it. 29 days -> kept, 30 -> archived, 31 -> archived.
  return nowMs - sinceMs >= thresholdMs;
}

/**
 * Split a list of ledger items into `keep` (stays in the live ledger) and
 * `archive` (eligible for relocation). Pure — same caller-supplied-`now`
 * contract as `isArchivable()`.
 */
export function partitionForArchive(items, now, retentionDays = DEFAULT_RETENTION_DAYS) {
  const keep = [];
  const archive = [];
  for (const item of items ?? []) {
    (isArchivable(item, now, retentionDays) ? archive : keep).push(item);
  }
  return { keep, archive };
}

/** The archive subdirectory for a given ledger dir (e.g. `.xm/inbox` ->
 * `.xm/inbox/archive`). Exported so callers/tests can locate archived items
 * without duplicating the path convention. */
export function archiveDirFor(ledgerDir) {
  return join(ledgerDir, 'archive');
}

/**
 * Read back everything previously archived for `ledgerDir` — the recovery
 * path. Reuses `readLedger()` verbatim (same schema, same corrupt-file
 * skip-don't-throw behavior), just pointed at the archive subdirectory.
 */
export function readArchive(ledgerDir) {
  return readLedger(archiveDirFor(ledgerDir));
}

/** How a terminal item was closed, here or on another machine; null while it is open. */
export function closedState(item) {
  if (TERMINAL_STATUSES.includes(item?.status)) return item.status;
  return isTerminal(item) ? item.remote_state.state : null;
}

/** One sentence that says how and when the archived item `id` was closed; null when it is not archived. */
export function describeArchived(ledgerDir, id) {
  const item = readArchive(ledgerDir).find((entry) => entry.id === id);
  return item ? `${id} was already ${closedState(item) ?? 'closed'} (${terminalSince(item)}) and archived` : null;
}

/**
 * True when `item` is a second life of the archived report. A live copy that
 * carries the same receipt was restored, or written while a sweep moved the
 * item; the next sweep merges it.
 */
export function isReopened(item, archived) {
  return Boolean(archived) && !(item.receipt && item.receipt.id === archived.receipt?.id);
}

/**
 * Live items that reopened an archived report, as xm 2.61.0 and older did. A
 * second transition of such a copy contradicts the first receipt.
 *
 * @returns {Array<{ item: object, archived: object }>}
 */
export function archivedDuplicates(ledgerDir) {
  const archive = new Map(readArchive(ledgerDir).map((item) => [item.id, item]));
  return readLedger(ledgerDir)
    .filter((item) => isReopened(item, archive.get(item.id)))
    .map((item) => ({ item, archived: archive.get(item.id) }));
}

/** Remove the live copy of these items. The archived copies and all receipts stay. */
export function removeLiveCopies(ledgerDir, ids, opts = {}) {
  const dir = assertOwnedLedgerDir(ledgerDir, opts.cwd ?? process.cwd());
  for (const id of ids) rmSync(join(dir, `${id}.json`), { force: true });
}

/**
 * Opportunistic sweep: read `ledgerDir`, move every archivable item into
 * `archiveDirFor(ledgerDir)`, and return the surviving (kept) items so the
 * caller doesn't need to re-read the ledger. Meant to be called by every
 * `/xm:inbox` subcommand before it acts on the ledger — see file header for
 * why this can't live inside `readLedger()` itself.
 *
 * Each item is moved by one rename: a crash mid-sweep leaves it in exactly
 * one place, and a parallel sweep that loses the rename cannot write its
 * older snapshot over a receipt delivery recorded in the archive meanwhile.
 * A reopened copy stays live, because the move would replace the first report
 * and its receipt with the second life of it. An older copy of the same
 * receipt is removed, because the move would undo its recorded delivery.
 *
 * @param {string} ledgerDir - e.g. `.xm/inbox` (absolute or cwd-relative)
 * @param {object} [opts]
 * @param {Date | string} [opts.now] - defaults to `new Date()`
 * @param {number} [opts.retentionDays] - defaults to DEFAULT_RETENTION_DAYS
 * @param {string} [opts.cwd] - ownership-check cwd, forwarded to moveLedgerItem
 *   (see ledger.mjs assertOwnedLedgerDir); defaults to process.cwd()
 * @returns {{ archivedIds: string[], keptItems: object[] }}
 */
export function archiveExpired(ledgerDir, opts = {}) {
  const now = opts.now ?? new Date();
  const retentionDays = opts.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const cwd = opts.cwd ?? process.cwd();

  const items = readLedger(ledgerDir);
  const { keep, archive } = partitionForArchive(items, now, retentionDays);
  if (archive.length === 0) return { archivedIds: [], keptItems: keep };

  const archived = new Map(readArchive(ledgerDir).map((item) => [item.id, item]));
  const archivedIds = [];
  for (const item of archive) {
    const earlier = archived.get(item.id);
    if (isReopened(item, earlier)) {
      keep.push(item);
      continue;
    }
    if (earlier?.receipt?.transport === 'delivered' && item.receipt.transport !== 'delivered') {
      removeLiveCopies(ledgerDir, [item.id], { cwd });
      continue;
    }
    if (moveLedgerItem(ledgerDir, archiveDirFor(ledgerDir), item.id, { cwd })) archivedIds.push(item.id);
  }
  return { archivedIds, keptItems: keep };
}
