/**
 * Terminal receipts for cross-project inbox handoffs.
 *
 * Receipts are durable local records first and MCP transport payloads second.
 * A CLI process never sends them; the inbox skill delivers the returned
 * `mcp_calls.add` object and records the resulting memory id afterwards.
 */
import { join } from 'node:path';
import { mkdirSync, openSync, closeSync, unlinkSync, lstatSync } from 'node:fs';
import { readLedger, writeLedger, writeLedgerIfAbsent, validateItem, assertOwnedLedgerDir } from './ledger.mjs';
import { archiveDirFor, describeArchived, isReopened, readArchive } from './retention.mjs';
import { resolveMemMeshProjectId } from './target.mjs';

export const RECEIPT_TAG = 'inbox-receipt';
const TERMINAL = new Set(['resolved', 'dismissed']);

export class ReceiptError extends Error {
  constructor(message) { super(message); this.name = 'ReceiptError'; }
}

function nonEmpty(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new ReceiptError(`${name} must be a non-empty string`);
  return value.trim();
}

function receiptId(tossId, state) { return `receipt-${tossId}-${state}`; }

function receiptDir(cwd) { return join(cwd, '.xm', 'receipts'); }

function waitForLock() {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
}

/**
 * The inbox item and its receipt are one terminal decision. A file lock is
 * deliberately held across both durable writes; otherwise two CLI processes
 * can independently observe `delivered`, choose opposite states, and leave
 * two immutable receipts behind. Lock acquisition is bounded, and a stale
 * lock is never silently removed (doing so could recreate the same split).
 */
function withTerminalLock(dir, tossId, cwd, fn) {
  const owned = assertOwnedLedgerDir(dir, cwd);
  mkdirSync(owned, { recursive: true });
  if (!lstatSync(owned).isDirectory() || lstatSync(owned).isSymbolicLink()) throw new ReceiptError('refusing terminal lock on non-directory inbox');
  const lockDir = join(owned, '.terminal-locks');
  mkdirSync(lockDir, { recursive: true });
  if (!lstatSync(lockDir).isDirectory() || lstatSync(lockDir).isSymbolicLink()) throw new ReceiptError('refusing terminal lock on unsafe lock directory');
  const lockPath = join(lockDir, `${tossId}.lock`);
  let fd;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try { fd = openSync(lockPath, 'wx', 0o600); break; }
    catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      waitForLock();
    }
  }
  if (fd === undefined) throw new ReceiptError(`terminal transition is busy for ${tossId}; retry safely`);
  try { return fn(); }
  finally {
    try { closeSync(fd); unlinkSync(lockPath); } catch { /* leave a fail-closed stale lock */ }
  }
}

/**
 * Build the immutable, receiver-authored receipt body.
 *
 * Evidence is required here rather than in the CLI, for two reasons. It is an
 * invariant of the record — a terminal receipt is the only thing the sender
 * ever sees, and one asserting "resolved" with nothing behind it is worse
 * than no receipt, because it closes the report against a fix that may not
 * exist. And placing it here keeps a REPEAT terminal call idempotent:
 * `transitionWithReceipt` returns an existing receipt before reaching this
 * function, so re-running `resolve <id>` with no flags still succeeds
 * unchanged. Gating on argument parsing instead would have broken that.
 *
 * `validateReceipt` deliberately does NOT enforce this — it reads receipts
 * back, including ones written before the requirement existed.
 *
 * A dismissal needs a reason but not a verification: nothing was fixed.
 */
export function buildTerminalReceipt(item, opts = {}) {
  if (!item || !TERMINAL.has(item.status)) throw new ReceiptError('a receipt requires a terminal inbox item');
  const receiver = opts.receiverProject ?? resolveMemMeshProjectId(opts.cwd ?? process.cwd(), { allowEnvOverride: true });
  const at = new Date(opts.now ?? Date.now()).toISOString();
  const state = item.status;
  const summary = typeof opts.summary === 'string' ? opts.summary.trim() : '';
  const verification = typeof opts.verification === 'string' ? opts.verification.trim() : '';
  if (!summary) {
    throw new ReceiptError(state === 'resolved'
      ? 'resolving requires a summary of what actually changed'
      : 'dismissing requires a summary of why this project is not acting on the report');
  }
  if (state === 'resolved' && !verification) {
    throw new ReceiptError('resolving requires verification — the check that shows the fix works, named concretely (command run, files/lines confirmed). Restating the summary is not verification');
  }
  const tossId = nonEmpty(item.id, 'toss_id');
  const toProject = nonEmpty(item.from_project, 'source_project');
  return {
    schema: 'xm.inbox.receipt.v1',
    id: receiptId(tossId, state),
    toss_id: tossId,
    from_project: receiver,
    to_project: toProject,
    terminal_state: state,
    terminal_at: at,
    summary,
    verification,
  };
}

function receiptLedgerItem(receipt) {
  return {
    id: receipt.id,
    from_project: receipt.from_project,
    to_project: receipt.to_project,
    created_at: receipt.terminal_at,
    status: receipt.terminal_state,
    title: `terminal receipt for ${receipt.toss_id}`,
    mem_mesh: {},
    receipt,
  };
}

/** Persist a receipt once. Existing ids must be byte-for-byte equivalent. */
export function persistReceipt(receipt, opts = {}) {
  validateReceipt(receipt);
  const cwd = opts.cwd ?? process.cwd();
  const dir = receiptDir(cwd);
  // `writeLedgerIfAbsent` is a link-based create-if-absent primitive. It is
  // essential here: a check-then-write would let two terminal transitions
  // race and overwrite what is supposed to be an immutable evidence record.
  const result = writeLedgerIfAbsent(dir, receiptLedgerItem(receipt), { cwd });
  if (!result.created) {
    if (JSON.stringify(result.item.receipt) !== JSON.stringify(receipt)) {
      throw new ReceiptError(`immutable receipt conflict for ${receipt.id}`);
    }
    return { receipt: result.item.receipt, created: false };
  }
  return { receipt, created: true };
}

export function validateReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) throw new ReceiptError('receipt must be an object');
  if (receipt.schema !== 'xm.inbox.receipt.v1') throw new ReceiptError('unsupported receipt schema');
  nonEmpty(receipt.id, 'receipt.id');
  nonEmpty(receipt.toss_id, 'receipt.toss_id');
  nonEmpty(receipt.from_project, 'receipt.from_project');
  nonEmpty(receipt.to_project, 'receipt.to_project');
  nonEmpty(receipt.terminal_at, 'receipt.terminal_at');
  if (!TERMINAL.has(receipt.terminal_state)) throw new ReceiptError('receipt.terminal_state must be resolved or dismissed');
  if (receipt.id !== receiptId(receipt.toss_id, receipt.terminal_state)) throw new ReceiptError('receipt id does not match toss id and terminal state');
  if (typeof receipt.summary !== 'string' || typeof receipt.verification !== 'string') throw new ReceiptError('receipt evidence must be strings');
  return receipt;
}

/**
 * Exact MCP call arguments the skill must pass verbatim to mem-mesh.
 *
 * `pin_complete` is included whenever the terminal item still carries a
 * delivery pin id. Without it the pin stays `in_progress` forever and the
 * receiving project's session context keeps announcing a report that is
 * already closed — the pin outlives the work it was announcing. It is a
 * separate key rather than part of `add` because the skill makes two
 * distinct MCP calls, and the receipt must be delivered even if completing
 * the pin fails.
 *
 * @param {object} receipt
 * @param {{ pinId?: string|null }} [opts]
 */
export function buildReceiptPayload(receipt, opts = {}) {
  validateReceipt(receipt);
  const payload = {
    add: {
      content: JSON.stringify(receipt),
      project_id: receipt.to_project,
      category: 'bug',
      tags: [RECEIPT_TAG],
    },
  };
  const pinId = opts.pinId;
  if (typeof pinId === 'string' && pinId.trim().length > 0) {
    payload.pin_complete = { pin_id: pinId };
  }
  return payload;
}

/** Atomically choose (or reuse) exactly one terminal state and receipt. */
export function transitionWithReceipt(inboxDir, tossId, requestedState, opts = {}) {
  if (!TERMINAL.has(requestedState)) throw new ReceiptError('terminal state must be resolved or dismissed');
  const cwd = opts.cwd ?? process.cwd();
  return withTerminalLock(inboxDir, tossId, cwd, () => {
    const current = readLedger(inboxDir).find((entry) => entry.id === tossId);
    const archived = describeArchived(inboxDir, tossId);
    if (!current) throw new ReceiptError(archived ?? `no inbox item for ${tossId}`);
    if (archived && isReopened(current, readArchive(inboxDir).find((entry) => entry.id === tossId))) {
      throw new ReceiptError(`${archived}; the inbox holds a reopened copy. List such copies with \`xm inbox dedupe\``);
    }
    if (TERMINAL.has(current.status) && current.status !== requestedState) {
      throw new ReceiptError(`cannot ${requestedState === 'resolved' ? 'resolve' : 'dismiss'} an item already terminal as ${current.status}`);
    }
    let receipt;
    if (current.receipt) {
      const { transport: _transport, memory_id: _memoryId, ...body } = current.receipt;
      validateReceipt(body);
      if (body.terminal_state !== requestedState) throw new ReceiptError('existing receipt terminal state conflicts with requested transition');
      return { item: current, receipt: body, changed: false };
    }
    const saved = readLedger(receiptDir(cwd)).map((entry) => entry.receipt).filter((entry) => entry?.toss_id === tossId);
    const opposite = saved.find((entry) => entry.terminal_state !== requestedState);
    if (opposite) {
      throw new ReceiptError(`${tossId} was already ${opposite.terminal_state} (${opposite.terminal_at}), and its receipt says so; cannot record it as ${requestedState}`);
    }
    // A run that stopped between the two writes below left only its receipt.
    // That receipt is immutable, so this run finishes the transition with it.
    const [unfinished] = saved;
    const at = unfinished?.terminal_at ?? new Date(opts.now ?? Date.now()).toISOString();
    const terminalItem = { ...current, status: requestedState, updated_at: at, resolved_at: at };
    receipt = unfinished ?? buildTerminalReceipt(terminalItem, {
      cwd, receiverProject: opts.receiverProject, now: at, summary: opts.summary, verification: opts.verification,
    });
    persistReceipt(receipt, { cwd });
    const updated = { ...terminalItem, receipt: { ...receipt, transport: 'pending' } };
    writeLedger(inboxDir, updated, { cwd });
    return { item: updated, receipt, changed: true };
  });
}

/**
 * Reconcile a receiver receipt in the original sender outbox. It never lets
 * a receipt reopen or replace a previously accepted terminal decision.
 */
export function materializeReceipt(outboxDir, content, opts = {}) {
  let receipt;
  try { receipt = typeof content === 'string' ? JSON.parse(content) : content; }
  catch { throw new ReceiptError('receipt content is not valid JSON'); }
  validateReceipt(receipt);
  const cwd = opts.cwd ?? process.cwd();
  const localProject = opts.projectId ?? resolveMemMeshProjectId(cwd, { allowEnvOverride: true });
  if (receipt.to_project !== localProject) throw new ReceiptError('receipt targets a different source project');
  const item = readLedger(outboxDir).find((entry) => entry.id === receipt.toss_id);
  if (!item) throw new ReceiptError(`no outbox item for receipt toss id ${receipt.toss_id}`);
  if (item.from_project !== receipt.to_project) {
    throw new ReceiptError('receipt source identity does not match this outbox sender');
  }
  // A sender records the registry-independent target identity at capture
  // time. Without it a legacy outbox cannot safely authenticate a receipt.
  if (item.delivery_target_project !== receipt.from_project) {
    throw new ReceiptError('receipt origin does not match this outbox target');
  }
  const prior = item.receipt;
  if (prior) {
    if (prior.id === receipt.id && prior.terminal_state === receipt.terminal_state) return { item, applied: false };
    throw new ReceiptError(`conflicting terminal receipt already recorded for ${item.id}`);
  }
  const updated = {
    ...item,
    status: receipt.terminal_state,
    resolved_at: receipt.terminal_at,
    updated_at: receipt.terminal_at,
    receipt: { ...receipt, transport: 'received' },
  };
  writeLedger(outboxDir, updated, { cwd });
  return { item: updated, applied: true };
}

/**
 * The inbox copy of `tossId` whose receipt counts: the first one closed, live
 * or archived. A reopened copy has no receipt, or a later one. Of two copies
 * of one receipt, the delivered one counts. Without any receipt, the live copy
 * wins.
 *
 * @returns {{ item: object, dir: string } | null}
 */
export function receiptHolder(inboxDir, tossId) {
  const copies = [inboxDir, archiveDirFor(inboxDir)].flatMap((dir) => readLedger(dir)
    .filter((entry) => entry.id === tossId)
    .map((item) => ({ item, dir })));
  const closed = copies.filter(({ item }) => item.receipt)
    .sort((a, b) => String(a.item.receipt.terminal_at).localeCompare(String(b.item.receipt.terminal_at))
      || (b.item.receipt.transport === 'delivered') - (a.item.receipt.transport === 'delivered'));
  return closed[0] ?? copies[0] ?? null;
}

/** Store successful delivery without changing the terminal receipt itself. */
export function recordReceiptTransport(inboxDir, tossId, memoryId, opts = {}) {
  nonEmpty(memoryId, 'memory_id');
  const { item, dir } = receiptHolder(inboxDir, tossId) ?? {};
  if (!item || !item.receipt) throw new ReceiptError(`no pending receipt for ${tossId}`);
  if (item.receipt.transport === 'delivered' && item.receipt.memory_id === memoryId) return item;
  const updated = { ...item, receipt: { ...item.receipt, transport: 'delivered', memory_id: memoryId } };
  writeLedger(dir, updated, { cwd: opts.cwd ?? process.cwd() });
  return updated;
}

export function receiptStatus(cwd, tossId) {
  const inbox = receiptHolder(join(cwd, '.xm', 'inbox'), tossId)?.item;
  const outbox = readLedger(join(cwd, '.xm', 'outbox')).find((item) => item.id === tossId);
  const item = inbox ?? outbox;
  if (!item) throw new ReceiptError(`no inbox or outbox item for ${tossId}`);
  return { scope: inbox ? 'inbox' : 'outbox', item_id: item.id, status: item.status, receipt: item.receipt ?? null };
}
