#!/usr/bin/env node
/**
 * x-inbox-cli.mjs — CLI surface for cross-project-handoff toss/inbox
 * (cross-project-handoff R1-R11, t9/t11). Wires the `xm/lib/x-inbox/*.mjs`
 * modules (ledger, redact, target, toss, inbox, retention — see their
 * headers for the design rationale) into two dispatcher entry points:
 * `xm toss <project> "<title>" ...` and `xm inbox {list,take,drop,record}`.
 *
 * Subcommands (this file, invoked as `node x-inbox-cli.mjs <sub> ...`):
 *   toss <project> "<title>" --command <cmd> --output <text> --fix <text>
 *        [--why <text>] [--output-file <path>] [--to-files a,b,c]
 *        [--from-commit <hash>] [--remote] [--json]
 *   list [--json]
 *   take <id> [--force] [--json]
 *   resolve|done <id> --summary <text> --verification <text> [--json]
 *   drop <id> --summary <text> [--json]
 *   record <id> [--pin-id <id>] [--memory-id <id> | --search-file <path>] [--scope outbox|inbox] [--json]
 *   materialize --content <memory-json> | --content-file <path>
 *               | --search-file <path> --toss-id <id>
 *               [--memory-id <id>] [--pin-id <id>] [--json]
 *   reconcile --pins <pin_list-json> | --pins-file <path> [--partial] [--json]
 *   pending [--all] [--json] [--session-hook]
 *   sent [--all] [--json]
 *   state --pins-file <path> [--json]
 *   remote-status <toss-id> --pins-file <path> [--json]
 *
 * NO NETWORK CALLS ANYWHERE IN THIS FILE (t11 invariant). This process is a
 * plain `node` subprocess — it shares neither Claude Code's MCP session nor
 * its auth, so it cannot call `pin_add`/`pin_get`/`add` itself. Those calls
 * belong to the SKILL that drives `/xm:toss` / `/xm:inbox` (it runs inside
 * Claude Code and already has a live, authenticated MCP session):
 *   - `toss --json` captures + writes the outbox item, then prints the exact
 *     `add` arguments (`toss.mjs`'s `buildMemMeshPayload()`) for the skill to
 *     pass to `mcp__mem-mesh__add` itself.
 *   - `record` is the write-back half: once the skill's MCP calls resolve,
 *     it hands the returned `pin_id`/`memory_id` back here to persist into
 *     the same ledger item (`ledger.mjs`'s `recordMemMesh()`). After a memory
 *     id it prints the `pin_add` arguments, which name that memory id.
 * See `xm/lib/x-inbox/toss.mjs`'s header for the full rationale (an earlier
 * version of this file called the global fetch API against mem-mesh directly
 * over HTTP; that premise was live-tested and found false — no local
 * listener, remote Bearer auth).
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { toss, describeCapture, pendingDelivery, isDelivered } from './x-inbox/toss.mjs';
import { loadRegistry } from './x-projects-registry.mjs';
import {
  buildStatePinAdd, sharedStateFor, applyRemoteStates, parseStatePin, pinsFromResponse, remoteStatus, machineName,
} from './x-inbox/state.mjs';
import {
  list as listLedger, take, InboxItemNotFoundError, InboxClaimedError,
  materializeMemory, selectTossMemory, InboxMaterializationError,
  pinInventory, INVENTORY_ACTIONS,
} from './x-inbox/inbox.mjs';
import { recordMemMesh, LedgerItemNotFoundError, readLedger } from './x-inbox/ledger.mjs';
import {
  archiveExpired, archivedDuplicates, closedState, removeLiveCopies,
} from './x-inbox/retention.mjs';
import {
  buildReceiptPayload, materializeReceipt,
  receiptHolder, recordReceiptTransport, receiptStatus, transitionWithReceipt, ReceiptError,
} from './x-inbox/receipt.mjs';

/** Every flag this CLI defines. Used to tell "flag with no value" apart from
 *  "flag whose value merely looks like a flag" — see getFlag(). */
const KNOWN_FLAGS = new Set([
  '--command', '--output', '--output-file', '--fix', '--why', '--to-files',
  '--from-commit', '--pin-id', '--memory-id', '--scope', '--json', '--help',
  '--content', '--content-file', '--pins', '--pins-file', '--partial',
  '--summary', '--verification', '--receipt-memory-id', '--search-file', '--toss-id', '--all', '--remote', '--force', '--session-hook', '--yes', '--pin-completed',
]);

/**
 * Read `--name value`, also accepting `--name=value`.
 *
 * The next token counts as "no value" only when it is a KNOWN flag. Rejecting
 * anything merely starting with `--` was wrong for this CLI specifically: the
 * values it carries are captured command output and shell commands, which
 * legitimately begin with `--` or `---` (`--fix "--legacy-peer-deps"`, a diff
 * hunk, a `---BEGIN` line). Those were reported as "required flag missing".
 * `--name=value` is the unambiguous escape when a value collides with a real
 * flag name.
 */
function getFlag(args, name) {
  const eq = args.find((a) => a.startsWith(`${name}=`));
  if (eq !== undefined) return eq.slice(name.length + 1);

  const i = args.indexOf(name);
  if (i < 0) return null;
  const v = args[i + 1];
  if (v === undefined || KNOWN_FLAGS.has(v)) return true;
  return v;
}

function hasFlag(args, name) {
  return args.includes(name);
}

function nonEmptyStr(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function inboxDirFor(cwd) {
  return join(cwd, '.xm', 'inbox');
}

function outboxDirFor(cwd) {
  return join(cwd, '.xm', 'outbox');
}

function tossUsage() {
  return 'Usage: xm toss <project> "<title>" --command <cmd> --output <text> --fix <text> '
    + '[--why <text>] [--output-file <path>] [--to-files a,b,c] [--from-commit <hash>] [--remote] [--json]\n';
}

async function tossCmd(args) {
  const toProject = args[0];
  const title = args[1];
  if (!nonEmptyStr(toProject) || !nonEmptyStr(title)) {
    process.stderr.write(tossUsage());
    return 2;
  }

  const command = getFlag(args, '--command');
  const outputFlag = getFlag(args, '--output');
  const outputFile = getFlag(args, '--output-file');
  const fixDirection = getFlag(args, '--fix');
  const why = getFlag(args, '--why');
  const toFilesRaw = getFlag(args, '--to-files');
  const fromCommitFlag = getFlag(args, '--from-commit');
  const json = hasFlag(args, '--json');

  if (!nonEmptyStr(command)) {
    process.stderr.write('xm toss: --command is required (the reproducible command that shows the problem)\n');
    process.stderr.write(tossUsage());
    return 2;
  }

  let output = typeof outputFlag === 'string' ? outputFlag : null;
  if (output === null && typeof outputFile === 'string') {
    try {
      output = readFileSync(outputFile, 'utf8');
    } catch (err) {
      process.stderr.write(`xm toss: failed to read --output-file ${outputFile}: ${err.message}\n`);
      return 1;
    }
  }
  if (!nonEmptyStr(output)) {
    process.stderr.write('xm toss: --output (or --output-file) is required — capture the actual command output, not a description of it\n');
    process.stderr.write(tossUsage());
    return 2;
  }
  if (!nonEmptyStr(fixDirection)) {
    process.stderr.write('xm toss: --fix is required — a "be careful"-level report is refused, not captured\n');
    process.stderr.write(tossUsage());
    return 2;
  }

  const toFiles = typeof toFilesRaw === 'string'
    ? toFilesRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  const result = await toss({
    toProject,
    title,
    why: typeof why === 'string' ? why : undefined,
    repro: { command, output },
    anchors: {
      to_files: toFiles,
      ...(typeof fromCommitFlag === 'string' ? { from_commit: fromCommitFlag } : {}),
    },
    fixDirection,
    remote: hasFlag(args, '--remote'),
  });

  if (!result.ok) {
    if (json) {
      process.stdout.write(`${JSON.stringify({ ok: false, reason: result.reason, message: result.message, candidates: result.candidates ?? [] }, null, 2)}\n`);
      return 1;
    }
    process.stderr.write(`✋ ${result.message}\n`);
    if (Array.isArray(result.candidates) && result.candidates.length > 0) {
      process.stderr.write(`   candidates: ${result.candidates.join(', ')}\n`);
    }
    return 1;
  }

  if (json) {
    // This IS the transport hand-off, in two steps: the skill passes
    // `mcp_calls.add` verbatim to `mcp__mem-mesh__add`, then records the
    // returned memory id with `xm inbox record`, whose output carries the
    // `pin_add` call. The pin is built second because it names the memory id.
    process.stdout.write(`${JSON.stringify({
      ok: true,
      outbox_path: result.outboxPath,
      item_id: result.item.id,
      mem_mesh_project_id: result.memMeshProjectId,
      mcp_calls: { add: result.payload.add },
    }, null, 2)}\n`);
    return 0;
  }

  process.stdout.write(`${describeCapture(result)}\n`);
  process.stdout.write(`item id: ${result.item.id}\n`);
  process.stdout.write('Re-run with --json to get the MCP call payload for add.\n');
  return 0;
}

/**
 * Outbox items whose mem-mesh delivery never completed. `--all` also scans
 * every registered project, because a toss is recorded in whichever project
 * the sending session ran in. Read-only: the skill resends with the printed
 * `mcp_calls` and records ids from `project_path`, the outbox owner.
 */
async function pendingCmd(args) {
  const json = hasFlag(args, '--json');
  const roots = scanRoots(args);

  const items = [];
  for (const root of roots) {
    for (const item of readLedger(outboxDirFor(root))) {
      const pending = pendingDelivery(item);
      if (pending) items.push({ project_path: root, ...pending });
    }
  }

  if (hasFlag(args, '--session-hook')) {
    // SessionStart context: silent unless something can be resent. Items with
    // no resolvable target need a person's decision, not a reminder per session.
    const resendable = items.filter((item) => item.mcp_calls);
    if (resendable.length > 0) {
      process.stdout.write(`[xm toss] ${resendable.length} toss report(s) never reached the receiver's mem-mesh: `
        + `${resendable.map((i) => i.id).join(', ')}. Run /xm:toss to resend, or \`xm inbox pending --all\` to list them.\n`);
    }
    return 0;
  }
  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: true, projects_scanned: roots.length, items }, null, 2)}\n`);
    return 0;
  }
  if (items.length === 0) {
    process.stdout.write(`No undelivered toss items (${roots.length} project(s) scanned).\n`);
    return 0;
  }
  process.stdout.write(`📤 Undelivered toss items (${items.length})\n\n`);
  for (const item of items) {
    const state = item.error ? `error: ${item.error}` : `missing: ${item.missing.join(', ')}`;
    process.stdout.write(`  ${item.id}  → ${item.to_project}  ${item.title}\n      ${item.project_path}  (${state})\n`);
  }
  process.stdout.write('\nRe-run with --json to get the MCP call payload for the missing calls.\n');
  return 0;
}

function readPinsFile(args, cmd) {
  const path = getFlag(args, '--pins-file');
  if (typeof path !== 'string') {
    process.stderr.write(`xm inbox ${cmd}: --pins-file <path> is required (pin_list output, one envelope or an array of them)\n`);
    return { code: 2 };
  }
  try {
    return { pins: pinsFromResponse(JSON.parse(readFileSync(path, 'utf8'))) };
  } catch (err) {
    process.stderr.write(`xm inbox ${cmd}: cannot read pins from ${path}: ${err.message}\n`);
    return { code: 1 };
  }
}

/**
 * Record other machines' take/resolve/drop of local inbox items from their
 * state pins (`pin_list(tags=["inbox-state", <toss id>])`). Disk-only.
 */
async function stateCmd(args) {
  const { pins, code } = readPinsFile(args, 'state');
  if (code !== undefined) return code;
  const cwd = process.cwd();
  const reports = applyRemoteStates(inboxDirFor(cwd), pins, { cwd });
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify({ ok: true, machine: machineName(), items: reports }, null, 2)}\n`);
    return 0;
  }
  if (reports.length === 0) process.stdout.write('No state pins for any inbox item.\n');
  for (const r of reports) {
    const who = r.closed_by ? `by ${r.closed_by}` : `on ${r.hosts.join(', ')}`;
    process.stdout.write(`  ${r.toss_id}  ${r.state} ${who}  (local: ${r.local_status ?? 'absent'})\n`);
  }
  return 0;
}

/**
 * Sender-side status of one toss, read from the target's pins tagged with
 * the toss id. Needs no outbox, so it works on any machine. When this cwd's
 * outbox holds the toss, a missing delivery pin id and the receiver's state
 * are recorded, or `pending` keeps reporting a delivered toss. Never a receipt.
 */
async function remoteStatusCmd(args) {
  const tossId = args[0];
  if (!nonEmptyStr(tossId) || tossId.startsWith('--')) {
    process.stderr.write('Usage: xm inbox remote-status <toss-id> --pins-file <path> [--json]\n');
    return 2;
  }
  const { pins, code } = readPinsFile(args, 'remote-status');
  if (code !== undefined) return code;
  const status = remoteStatus(tossId, pins);
  const cwd = process.cwd();
  const sent = readLedger(outboxDirFor(cwd)).find((item) => item.id === tossId);
  const seenPinId = status.delivery_pins.find((pin) => pin.pin_id)?.pin_id;
  let recordedPinId;
  let recordedState;
  if (sent && !sent.mem_mesh?.pin_id && seenPinId) {
    try {
      recordMemMesh(outboxDirFor(cwd), tossId, { pin_id: seenPinId }, { cwd });
      recordedPinId = seenPinId;
    } catch (err) {
      // A read-only outbox must not hide the remote status that was asked for.
      process.stderr.write(`xm inbox remote-status: delivery pin ${seenPinId} not recorded in the outbox: ${err.message}\n`);
    }
  }
  if (sent) {
    try {
      const own = pins.filter((pin) => parseStatePin(pin)?.toss_id === tossId);
      recordedState = applyRemoteStates(outboxDirFor(cwd), own, { cwd }).find((report) => report.changed)?.state;
    } catch (err) {
      // Same read-only outbox as above.
      process.stderr.write(`xm inbox remote-status: receiver state ${status.state} not recorded in the outbox: ${err.message}\n`);
    }
  }
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify({ ok: true, ...status, recorded_pin_id: recordedPinId, recorded_state: recordedState }, null, 2)}\n`);
    return 0;
  }
  const who = status.closed_by ? ` by ${status.closed_by}` : status.taken_by.length ? ` on ${status.taken_by.join(', ')}` : '';
  process.stdout.write(`${tossId}: ${status.state}${who}\n`);
  if (recordedPinId) process.stdout.write(`recorded delivery pin: ${recordedPinId}\n`);
  if (recordedState) process.stdout.write(`recorded receiver state: ${recordedState}\n`);
  return 0;
}

/** Project roots to scan: the cwd, plus every registered project with `--all`. */
function scanRoots(args) {
  const roots = [resolve(process.cwd())];
  if (hasFlag(args, '--all')) {
    for (const project of loadRegistry().projects) {
      if (project.archived || typeof project.path !== 'string') continue;
      const path = resolve(project.path);
      if (!roots.includes(path)) roots.push(path);
    }
  }
  return roots;
}

/** Every toss this machine sent, from the outboxes; delivered ones included. */
async function sentCmd(args) {
  const roots = scanRoots(args);
  const items = [];
  for (const root of roots) {
    for (const item of readLedger(outboxDirFor(root))) {
      items.push({
        project_path: root,
        id: item.id,
        title: item.title,
        to_project: item.to_project,
        // remote-status needs the mem-mesh id; legacy items without it name only to_project.
        mem_mesh_project_id: item.delivery_target_project ?? null,
        status: item.status,
        created_at: item.created_at,
        delivered: isDelivered(item),
        receipt: item.receipt?.state ?? null,
      });
    }
  }
  items.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify({ ok: true, projects_scanned: roots.length, items }, null, 2)}\n`);
    return 0;
  }
  if (items.length === 0) {
    process.stdout.write(`No sent toss items (${roots.length} project(s) scanned).\n`);
    return 0;
  }
  process.stdout.write(`📤 Sent (${items.length})\n\n`);
  for (const item of items) {
    const state = item.receipt ? `receipt: ${item.receipt}` : item.delivered ? 'delivered' : 'not delivered';
    process.stdout.write(`  ${item.id}  → ${item.to_project}  [${state}]  ${item.title}\n`);
  }
  return 0;
}

async function listCmd(args) {
  const json = hasFlag(args, '--json');
  const cwd = process.cwd();
  const dir = inboxDirFor(cwd);

  // Opportunistic sweep before every read (retention.mjs header: cannot live
  // inside readLedger() itself, so every call site does it explicitly). This
  // is disk-only — no network, unlike the pin re-notification that used to
  // run here (t9). Renotification is now the SKILL's job: it inspects each
  // item's `mem_mesh.pin_id`, calls `mcp__mem-mesh__pin_get` itself, and
  // (when the pin is gone or completed) `mcp__mem-mesh__pin_add` +
  // `xm inbox record <id> --pin-id <new-id> --scope inbox` — see SKILL.md.
  archiveExpired(dir, { cwd });

  const items = listLedger(dir);

  if (json) {
    process.stdout.write(`${JSON.stringify({ items }, null, 2)}\n`);
    return 0;
  }

  if (items.length === 0) {
    process.stdout.write('Inbox is empty.\n');
    return 0;
  }

  const STATUS_ICON = {
    delivered: '📬', in_progress: '🔧', actioned: '🔧', resolved: '✅', dismissed: '🗑',
  };
  process.stdout.write(`📥 Inbox (${items.length})\n\n`);
  for (const item of items) {
    const icon = STATUS_ICON[item.status] || '  ';
    const remote = item.remote_state;
    const elsewhere = remote?.closed_by ? `, ${remote.state} on ${remote.closed_by}`
      : remote?.hosts?.length ? `, taken on ${remote.hosts.join(', ')}` : '';
    process.stdout.write(`  ${icon} ${item.id}  [${item.status}${elsewhere}]  ${item.title}  (from ${item.from_project})\n`);
  }
  return 0;
}

async function takeCmd(args) {
  const id = args[0];
  if (!nonEmptyStr(id)) {
    process.stderr.write('Usage: xm inbox take <id> [--force] [--json]\n');
    return 2;
  }
  const cwd = process.cwd();
  const dir = inboxDirFor(cwd);
  const json = hasFlag(args, '--json');
  archiveExpired(dir, { cwd });

  try {
    const item = take(dir, id, { cwd, force: hasFlag(args, '--force') });
    const state = sharedStateFor(item.status);
    // The state pin tells other machines this toss is taken; terminal items have theirs already.
    const mcpCalls = state === 'taken' ? { state_pin_add: buildStatePinAdd(item, state, { now: item.updated_at }) } : undefined;
    if (json) {
      process.stdout.write(`${JSON.stringify({ ok: true, item, ...(mcpCalls ? { mcp_calls: mcpCalls } : {}) }, null, 2)}\n`);
      return 0;
    }
    process.stdout.write(`🔧 taken: ${item.id}  ${item.title}\n\n`);
    process.stdout.write(`from: ${item.from_project}\n`);
    if (item.why) process.stdout.write(`why: ${item.why}\n`);
    process.stdout.write(`\nrepro: ${item.repro.command}\n`);
    process.stdout.write(`${item.repro.output}${item.repro.truncated ? '\n...[truncated]' : ''}\n`);
    process.stdout.write(`\nfix direction: ${item.fix_direction}\n`);
    if (mcpCalls) process.stdout.write('\nRe-run with --json to get the state pin call for other machines.\n');
    return 0;
  } catch (err) {
    if (err instanceof InboxClaimedError) {
      if (json) process.stdout.write(`${JSON.stringify({ ok: false, reason: 'claimed', message: err.message, remote_state: err.item?.remote_state ?? null }, null, 2)}\n`);
      else process.stderr.write(`xm inbox take: ${err.message}\n`);
      return 1;
    }
    if (err instanceof InboxItemNotFoundError) {
      process.stderr.write(`xm inbox take: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

/** The receipt calls plus the state pin that tells other machines the toss is closed. */
function terminalCalls(item, receipt) {
  return {
    ...buildReceiptPayload(receipt, { pinId: item.mem_mesh?.pin_id }),
    // The transition time, not now, so a repeated resolve prints the same call.
    state_pin_add: buildStatePinAdd(item, sharedStateFor(item.status), { now: item.resolved_at ?? item.updated_at }),
  };
}

async function resolveCmd(args) {
  const id = args[0];
  const json = hasFlag(args, '--json');
  if (!nonEmptyStr(id)) {
    process.stderr.write('Usage: xm inbox resolve <id> --summary <text> --verification <text> [--json]\n');
    return 2;
  }
  const cwd = process.cwd();
  const dir = inboxDirFor(cwd);
  archiveExpired(dir, { cwd });

  try {
    const result = transitionWithReceipt(dir, id, 'resolved', {
      cwd, summary: getFlag(args, '--summary') || '', verification: getFlag(args, '--verification') || '',
    });
    const { item: withReceipt, receipt } = result;
    if (json) process.stdout.write(`${JSON.stringify({ ok: true, item: withReceipt, mcp_calls: terminalCalls(withReceipt, receipt) }, null, 2)}\n`);
    else process.stdout.write(`✅ resolved: ${withReceipt.id}  ${withReceipt.title}\n`);
    return 0;
  } catch (err) {
    if (err instanceof InboxItemNotFoundError || err instanceof ReceiptError) {
      process.stderr.write(`xm inbox resolve: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

async function dropCmd(args) {
  const id = args[0];
  if (!nonEmptyStr(id)) {
    process.stderr.write('Usage: xm inbox drop <id> --summary <text> [--json]\n');
    return 2;
  }
  const cwd = process.cwd();
  const dir = inboxDirFor(cwd);
  archiveExpired(dir, { cwd });

  try {
    const result = transitionWithReceipt(dir, id, 'dismissed', {
      cwd, summary: getFlag(args, '--summary') || '', verification: getFlag(args, '--verification') || '',
    });
    const { item: withReceipt, receipt } = result;
    if (hasFlag(args, '--json')) process.stdout.write(`${JSON.stringify({ ok: true, item: withReceipt, mcp_calls: terminalCalls(withReceipt, receipt) }, null, 2)}\n`);
    else process.stdout.write(`🗑 dropped: ${withReceipt.id}  ${withReceipt.title}\n`);
    return 0;
  } catch (err) {
    if (err instanceof InboxItemNotFoundError || err instanceof ReceiptError) {
      process.stderr.write(`xm inbox drop: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

/**
 * List live items that the archive already holds as closed, and remove the
 * live copies with `--yes`. Only the live copy knows the id of a pin that was
 * created for it, so a copy with such a pin stays until the caller names the
 * pin with `--pin-completed`.
 */
async function dedupeCmd(args) {
  const cwd = process.cwd();
  const dir = inboxDirFor(cwd);
  const remove = hasFlag(args, '--yes');
  const completed = new Set(args.flatMap((arg, i) => (args[i - 1] === '--pin-completed' ? [arg] : [])));
  const items = archivedDuplicates(dir).map(({ item, archived }) => {
    const pinId = item.mem_mesh?.pin_id;
    const reannounced = pinId && pinId !== archived.mem_mesh?.pin_id;
    return {
      id: item.id, title: item.title, status: item.status, closed_as: closedState(archived),
      removed: remove && (!reannounced || completed.has(pinId)),
      ...(reannounced ? { mcp_calls: { pin_complete: { pin_id: pinId } } } : {}),
    };
  });
  removeLiveCopies(dir, items.filter((item) => item.removed).map((item) => item.id), { cwd });
  const ok = !remove || items.every((item) => item.removed);
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify({ ok, removed: remove && ok, items }, null, 2)}\n`);
    return ok ? 0 : 1;
  }
  if (items.length === 0) {
    process.stdout.write('No reopened copies of archived items.\n');
    return 0;
  }
  process.stdout.write(remove
    ? `Removed ${items.filter((item) => item.removed).length} of ${items.length} reopened copies of archived items\n\n`
    : `Found ${items.length} reopened copies of archived items\n\n`);
  for (const item of items) {
    process.stdout.write(`  ${item.id}  [${item.status}, archived as ${item.closed_as}]  ${item.title}\n`);
    if (item.mcp_calls && !item.removed) process.stdout.write(`      pin to complete: ${item.mcp_calls.pin_complete.pin_id}\n`);
  }
  if (!remove) process.stdout.write('\nRe-run with --yes to remove these copies. The archived items and their receipts stay.\n');
  if (!items.every((item) => item.removed || !item.mcp_calls)) process.stdout.write('\nA copy with its own pin is removed only with --yes --pin-completed <pin-id>, after that pin is completed.\n');
  return ok ? 0 : 1;
}

async function receiptCmd(args) {
  const action = args[0];
  const rest = args.slice(1);
  const cwd = process.cwd();
  const id = rest[0];
  const json = hasFlag(rest, '--json');
  if (!nonEmptyStr(id)) { process.stderr.write('Usage: xm inbox receipt <status|retry|record|materialize> <toss-id> [--content JSON] [--memory-id id] [--json]\n'); return 2; }
  try {
    if (action === 'status') {
      const value = receiptStatus(cwd, id);
      process.stdout.write(json ? `${JSON.stringify({ ok: true, ...value }, null, 2)}\n` : `${value.scope}: ${value.status}; receipt=${value.receipt?.transport ?? 'none'}\n`);
      return 0;
    }
    if (action === 'retry') {
      const item = receiptHolder(inboxDirFor(cwd), id)?.item;
      const saved = readLedger(join(cwd, '.xm', 'receipts')).map((entry) => entry.receipt).filter((entry) => entry?.toss_id === id);
      const receipt = saved.find((entry) => entry.id === item?.receipt?.id) ?? saved[0];
      if (!receipt) throw new ReceiptError(`no local receipt for ${id}`);
      // Same two calls the original terminal transition emitted: a retry
      // re-sends the receipt, and the delivery pin is still open if the
      // first attempt died before completing it.
      const calls = item && (item.status === 'resolved' || item.status === 'dismissed')
        ? terminalCalls(item, receipt)
        : buildReceiptPayload(receipt, { pinId: item?.mem_mesh?.pin_id });
      process.stdout.write(`${JSON.stringify({ ok: true, mcp_calls: calls }, null, 2)}\n`);
      return 0;
    }
    if (action === 'record') {
      const memoryId = getFlag(rest, '--memory-id');
      const item = recordReceiptTransport(inboxDirFor(cwd), id, memoryId, { cwd });
      process.stdout.write(json ? `${JSON.stringify({ ok: true, item }, null, 2)}\n` : `receipt delivery recorded: ${id}\n`);
      return 0;
    }
    if (action === 'materialize') {
      const content = getFlag(rest, '--content');
      if (!nonEmptyStr(content)) throw new ReceiptError('--content is required');
      const result = materializeReceipt(outboxDirFor(cwd), content, { cwd });
      process.stdout.write(json ? `${JSON.stringify({ ok: true, ...result }, null, 2)}\n` : `receipt ${result.applied ? 'applied' : 'already applied'}: ${id}\n`);
      return 0;
    }
    throw new ReceiptError('receipt action must be status, retry, record, or materialize');
  } catch (err) {
    if (err instanceof ReceiptError || err instanceof LedgerItemNotFoundError) {
      if (json) process.stdout.write(`${JSON.stringify({ ok: false, reason: 'receipt_rejected', message: err.message }, null, 2)}\n`);
      else process.stderr.write(`xm inbox receipt: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

function recordUsage() {
  return 'Usage: xm inbox record <id> [--pin-id <id>] [--memory-id <id> | --search-file <path>] [--scope outbox|inbox] [--json]\n';
}

/**
 * Write-back subcommand (t11): persists a `pin_id`/`memory_id` the SKILL
 * obtained from its own `mcp__mem-mesh__pin_add`/`add` (or `pin_add`
 * re-notify) calls into the matching ledger item. This is the ONLY way
 * mem_mesh ids ever land in a ledger file post-capture — this process never
 * calls MCP itself to obtain them.
 *
 * `--scope` picks which ledger dir to write into:
 *   - `outbox` (default) — the sender-side record from `xm toss`.
 *   - `inbox` — a receiving-side re-notification record (new pin after the
 *     original one expired).
 */
async function recordCmd(args) {
  const id = args[0];
  if (!nonEmptyStr(id)) {
    process.stderr.write(recordUsage());
    return 2;
  }

  const pinId = getFlag(args, '--pin-id');
  let memoryId = getFlag(args, '--memory-id');
  const searchFile = getFlag(args, '--search-file');
  const scopeFlag = getFlag(args, '--scope');
  const json = hasFlag(args, '--json');
  const scope = typeof scopeFlag === 'string' ? scopeFlag : 'outbox';

  if (searchFile !== null) {
    if (typeof searchFile !== 'string' || nonEmptyStr(memoryId)) {
      process.stderr.write('xm inbox record: --search-file <path> takes a mem-mesh response and cannot be combined with --memory-id\n');
      return 2;
    }
    let raw;
    try {
      raw = readFileSync(searchFile, 'utf8');
    } catch (err) {
      process.stderr.write(`xm inbox record: failed to read --search-file ${searchFile}: ${err.message}\n`);
      return 1;
    }
    try {
      memoryId = selectTossMemory(raw, id).memoryId;
    } catch (err) {
      if (!(err instanceof InboxMaterializationError)) throw err;
      // Only `no_match` means the body is absent; the skill calls `add` on nothing else.
      if (json) process.stdout.write(`${JSON.stringify({ ok: false, reason: err.code, message: err.message }, null, 2)}\n`);
      else process.stderr.write(`xm inbox record: ${err.message}\n`);
      return 1;
    }
  }

  if (scope !== 'outbox' && scope !== 'inbox') {
    process.stderr.write(`xm inbox record: --scope must be "outbox" or "inbox" (got ${JSON.stringify(scopeFlag)})\n`);
    return 2;
  }
  if (!nonEmptyStr(pinId) && !nonEmptyStr(memoryId)) {
    process.stderr.write('xm inbox record: at least one of --pin-id / --memory-id is required\n');
    process.stderr.write(recordUsage());
    return 2;
  }

  const patch = {};
  if (nonEmptyStr(pinId)) patch.pin_id = pinId;
  if (nonEmptyStr(memoryId)) patch.memory_id = memoryId;

  const cwd = process.cwd();
  const dir = scope === 'inbox' ? inboxDirFor(cwd) : outboxDirFor(cwd);

  try {
    const item = recordMemMesh(dir, id, patch, { cwd });
    // The sender's next transport step: after `add`, this is the `pin_add`
    // call that names the recorded memory id.
    const next = scope === 'outbox' ? pendingDelivery(item) : null;
    if (json) {
      process.stdout.write(`${JSON.stringify({
        ok: true, item, ...(next?.mcp_calls ? { mcp_calls: next.mcp_calls } : {}),
      }, null, 2)}\n`);
    } else {
      process.stdout.write(`recorded: ${item.id}  mem_mesh=${JSON.stringify(item.mem_mesh)}\n`);
      if (next?.mcp_calls) process.stdout.write(`next: ${Object.keys(next.mcp_calls).join(', ')} (re-run with --json for the payload)\n`);
    }
    return 0;
  } catch (err) {
    if (err instanceof LedgerItemNotFoundError) {
      process.stderr.write(`xm inbox record: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

function materializeUsage() {
  return 'Usage: xm inbox materialize --content <memory-json> | --content-file <path> '
    + '| --search-file <path> --toss-id <id> [--memory-id <id>] [--pin-id <id>] [--json]\n';
}

/**
 * Persist a memory body the SKILL already fetched through MCP. This remains
 * disk-only: it neither searches mem-mesh nor writes outside this cwd's
 * `.xm/inbox`. Duplicate ids preserve the local item/status unchanged.
 *
 * `--content-file` exists because a memory body is a whole JSON document
 * carrying an embedded repro command and its captured output — passing that
 * as a shell argument means re-quoting nested escapes by hand, and a single
 * slip corrupts the repro silently. Same fallback shape as toss's
 * `--output-file`: the inline flag wins when both are given.
 *
 * `--search-file` goes one step further: it takes mem-mesh `search`'s whole
 * response and picks the body by `--toss-id` (`selectTossMemory()`), so the
 * agent no longer extracts and un-escapes `content` itself. It is a separate
 * input, so combining it with `--content`/`--content-file` is a usage error.
 */
async function materializeCmd(args) {
  const contentFlag = getFlag(args, '--content');
  const contentFile = getFlag(args, '--content-file');
  const memoryId = getFlag(args, '--memory-id');
  const pinId = getFlag(args, '--pin-id');
  const searchFile = getFlag(args, '--search-file');
  const tossId = getFlag(args, '--toss-id');
  const json = hasFlag(args, '--json');

  if (searchFile !== null) {
    if (contentFlag !== null || contentFile !== null) {
      process.stderr.write('xm inbox materialize: --search-file cannot be combined with --content or --content-file\n');
      return 2;
    }
    if (typeof searchFile !== 'string' || !nonEmptyStr(tossId)) {
      process.stderr.write('xm inbox materialize: --search-file <path> requires --toss-id <id>\n');
      return 2;
    }
  }

  let content = typeof contentFlag === 'string' ? contentFlag : null;
  let selectedMemoryId = null;
  if (typeof searchFile === 'string') {
    let raw;
    try {
      raw = readFileSync(searchFile, 'utf8');
    } catch (err) {
      process.stderr.write(`xm inbox materialize: failed to read --search-file ${searchFile}: ${err.message}\n`);
      return 1;
    }
    try {
      ({ content, memoryId: selectedMemoryId } = selectTossMemory(raw, tossId));
    } catch (err) {
      if (!(err instanceof InboxMaterializationError)) throw err;
      if (json) process.stdout.write(`${JSON.stringify({ ok: false, reason: 'rejected', message: err.message }, null, 2)}\n`);
      else process.stderr.write(`xm inbox materialize: ${err.message}\n`);
      return 1;
    }
  }
  if (content === null && typeof contentFile === 'string') {
    try {
      content = readFileSync(contentFile, 'utf8');
    } catch (err) {
      process.stderr.write(`xm inbox materialize: failed to read --content-file ${contentFile}: ${err.message}\n`);
      return 1;
    }
  }
  if (!nonEmptyStr(content)) {
    process.stderr.write(materializeUsage());
    return 2;
  }
  if (memoryId === true || pinId === true) {
    process.stderr.write('xm inbox materialize: --memory-id and --pin-id require values\n');
    return 2;
  }

  try {
    const result = materializeMemory(inboxDirFor(process.cwd()), content, {
      cwd: process.cwd(),
      ...(typeof memoryId === 'string' ? { memoryId } : selectedMemoryId ? { memoryId: selectedMemoryId } : {}),
      ...(typeof pinId === 'string' ? { pinId } : {}),
    });
    if (json) {
      process.stdout.write(`${JSON.stringify({ ok: true, created: result.created, item: result.item }, null, 2)}\n`);
    } else {
      process.stdout.write(`${result.created ? 'materialized' : 'already materialized'}: ${result.item.id}\n`);
    }
    return 0;
  } catch (err) {
    if (err instanceof InboxMaterializationError) {
      if (json) process.stdout.write(`${JSON.stringify({ ok: false, reason: 'rejected', message: err.message }, null, 2)}\n`);
      else process.stderr.write(`xm inbox materialize: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

function reconcileUsage() {
  return 'Usage: xm inbox reconcile --pins <pin_list-json> | --pins-file <path> [--partial] [--json]\n';
}

/**
 * Diff a mem-mesh pin listing against this ledger and print what the SKILL
 * must do about each side. Still no network here (t11): the skill holds the
 * MCP session, calls `pin_list` itself, and pipes the result in.
 *
 * Accepts either `pin_list`'s whole envelope (`{pins:[...]}`) or a bare
 * array, because the skill copies whichever is at hand.
 */
async function reconcileCmd(args) {
  const pinsFlag = getFlag(args, '--pins');
  const pinsFile = getFlag(args, '--pins-file');
  const json = hasFlag(args, '--json');
  const complete = !hasFlag(args, '--partial');

  let raw = typeof pinsFlag === 'string' ? pinsFlag : null;
  if (raw === null && typeof pinsFile === 'string') {
    try {
      raw = readFileSync(pinsFile, 'utf8');
    } catch (err) {
      process.stderr.write(`xm inbox reconcile: failed to read --pins-file ${pinsFile}: ${err.message}\n`);
      return 1;
    }
  }
  if (!nonEmptyStr(raw)) {
    process.stderr.write(reconcileUsage());
    return 2;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`xm inbox reconcile: pin listing is not valid JSON: ${err.message}\n`);
    return 1;
  }
  const pins = Array.isArray(parsed) ? parsed : parsed?.pins;
  if (!Array.isArray(pins)) {
    process.stderr.write('xm inbox reconcile: expected pin_list\'s `pins` array (or the whole envelope)\n');
    return 1;
  }

  const report = pinInventory(inboxDirFor(process.cwd()), pins, { complete });
  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: true, ...report }, null, 2)}\n`);
    return 0;
  }

  const { summary } = report;
  process.stdout.write(
    `pins ${pins.length} · materialize ${summary.materialize} · renotify ${summary.renotify} · unmappable ${summary.unmappable}\n`,
  );
  for (const pin of report.pins) {
    if (pin.action === INVENTORY_ACTIONS.MATERIALIZE) {
      process.stdout.write(`  📥 materialize ${pin.toss_id} (pin ${pin.pin_id})\n`);
    } else if (pin.action === INVENTORY_ACTIONS.RENOTIFY) {
      process.stdout.write(`  🔁 renotify ${pin.toss_id} (pin ${pin.pin_id} — ${pin.reason})\n`);
    } else if (pin.action === INVENTORY_ACTIONS.UNMAPPABLE) {
      process.stdout.write(`  ❓ unmappable pin ${pin.pin_id} — ${pin.content ?? ''}\n`);
    }
  }
  for (const item of report.items) {
    if (item.action === INVENTORY_ACTIONS.RENOTIFY) {
      process.stdout.write(`  🔁 renotify ${item.id} (${item.status} — ${item.reason})\n`);
    }
  }
  if (summary.materialize + summary.renotify + summary.unmappable === 0) {
    process.stdout.write('  ✅ ledger and pins agree — nothing to do\n');
  }
  return 0;
}

function helpCmd() {
  process.stdout.write(`xm toss / xm inbox — cross-project handoff (PRD cross-project-handoff)

Usage:
  xm toss <project> "<title>" --command <cmd> --output <text> --fix <text>
          [--why <text>] [--output-file <path>] [--to-files a,b,c] [--from-commit <hash>] [--remote] [--json]
          --remote: <project> is a mem-mesh project id with no checkout on this machine
  xm inbox list [--json]
  xm inbox take <id>
  xm inbox resolve <id> --summary <text> --verification <text> [--json]   # alias: done
  xm inbox drop <id> --summary <text> [--json]
  xm inbox dedupe [--yes] [--pin-completed <pin-id>]... [--json]    # reopened copies of archived items; --yes removes them
  xm inbox record <id> [--pin-id <id>] [--memory-id <id> | --search-file <path>] [--scope outbox|inbox] [--json]
  xm inbox materialize --content <memory-json> | --content-file <path>
                       | --search-file <path> --toss-id <id>
                       [--memory-id <id>] [--pin-id <id>] [--json]
  xm inbox reconcile --pins <pin_list-json> | --pins-file <path> [--partial] [--json]
  xm inbox receipt <status|retry|record|materialize> <toss-id> [...]
  xm inbox pending [--all] [--json]   # outbox items not yet delivered to mem-mesh
  xm inbox sent [--all] [--json]      # every toss sent from these outboxes
  xm inbox take <id> [--force] [--json]
  xm inbox state --pins-file <path> [--json]   # other machines' take/resolve/drop
  xm inbox remote-status <toss-id> --pins-file <path> [--json]   # sender view, any machine

This CLI never calls mem-mesh itself — \`toss --json\` prints the MCP call
arguments for the skill to use, and \`record\` writes the resulting ids back.
`);
  return 0;
}

const sub = process.argv[2] || 'help';
const rest = process.argv.slice(3);

let code = 0;
switch (sub) {
  case 'toss': code = await tossCmd(rest); break;
  case 'list': case 'ls': code = await listCmd(rest); break;
  case 'take': code = await takeCmd(rest); break;
  case 'resolve': case 'done': code = await resolveCmd(rest); break;
  case 'drop': code = await dropCmd(rest); break;
  case 'dedupe': code = await dedupeCmd(rest); break;
  case 'record': code = await recordCmd(rest); break;
  case 'materialize': code = await materializeCmd(rest); break;
  case 'reconcile': code = await reconcileCmd(rest); break;
  case 'receipt': code = await receiptCmd(rest); break;
  case 'pending': code = await pendingCmd(rest); break;
  case 'sent': code = await sentCmd(rest); break;
  case 'state': code = await stateCmd(rest); break;
  case 'remote-status': code = await remoteStatusCmd(rest); break;
  case 'help': case '--help': case '-h': code = helpCmd(); break;
  default:
    process.stderr.write(`Unknown subcommand: ${sub}\nRun: xm inbox help\n`);
    code = 2;
}

process.exit(code);
