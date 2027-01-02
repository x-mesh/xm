---
name: toss
description: File a reproducible bug report directly into another registered x-kit project's inbox — captures a repro command + output (secret-redacted), a fix direction, writes a durable local outbox record, and best-effort notifies the target via mem-mesh. Use when a repro found while working in project A actually implicates project B's code, or the user says "toss this to <project>" / "이거 다른 프로젝트 버그같은데 던져줘".
---

# x-toss — Cross-Project Bug Handoff

## Overview

When work in project A surfaces a bug that actually belongs to project B, `/xm:toss`
files the report directly into B without switching sessions or directories. It:

1. Captures the repro command + its actual output (redacted for secrets, tail-bounded)
2. Writes a durable record into the SENDER's own `.xm/outbox/<id>.json` via the CLI —
   this succeeds even if step 3 never happens
3. **You (the skill), not the CLI, deliver a memory and then a pin into the TARGET
   project's mem-mesh space** by calling `mcp__mem-mesh__add` with the arguments the CLI
   printed in step 2, and then `mcp__mem-mesh__pin_add` with the arguments that
   `xm inbox record --memory-id` prints
4. You record each returned id back into the same outbox item via `xm inbox record`

Toss never touches the target project's `.xm/` directly (ownership invariant) — only its
own outbox. **The CLI itself makes zero network calls** — it has no MCP session and no
auth, so it cannot call mem-mesh. Delivery only happens when the Skill runs in Claude
Code or Codex with live mem-mesh MCP tools and makes the calls itself.

## When to Use

- "이거 우리 프로젝트 버그가 아니라 git-kit 버그 같은데 던져줘" / "toss this to git-kit"
- A repro command's output implicates another **registered** project's code, not this one
- You want the other project to see the report next session without opening this repo
- The user explicitly asks to notify a Claude session or queue a Codex session about that same durable report

## Do NOT Use When

- The bug is in THIS project — just fix it, or file it with `/xm:later` instead.
- The target isn't a registered x-kit project (`xm project list`) and has no mem-mesh
  space either. Toss refuses to guess an unregistered name. A project checked out only on
  another machine is addressed with `--remote` (see Core Process step 1).
- You don't have a concrete repro command + actually-captured output yet — get that
  first. Toss refuses a "be careful"-level report with no repro/fix direction.

## CLI Invocation

> **⚠ Call `xm toss` directly. Claude Code's Bash tool starts a fresh shell on every invocation — shell functions (`xtoss()`) defined in one call do NOT persist to the next, causing `command not found: xtoss`. Never define a helper across calls; always use the dispatcher.**
>
> **Fallback** (only when `xm` is not in PATH — rare; `${CLAUDE_PLUGIN_ROOT}` is NOT exported to Bash subprocesses, so don't rely on it bare):
> ```bash
> XTOSS_CLI=$(ls -d ~/.claude/plugins/cache/xm/xm/*/lib/x-inbox-cli.mjs 2>/dev/null | sort -V | tail -1)
> node "$XTOSS_CLI" toss <project> "<title>" --command "<cmd>" --output "<text>" --fix "<text>"
> ```
>
> **Forbidden:** `XTOSS="node ..."; $XTOSS toss ...` — zsh treats the quoted string as a single command and fails.

## Core Process

1. **Confirm the target is registered.** If unsure, run `xm project list` first (or let
   the CLI's own `resolveTarget()` reject an unregistered/ambiguous name) — never guess
   a project id that "looks close enough."
   When the project is checked out only on another machine, use its exact mem-mesh project
   id with `--remote`. Before that, confirm the space exists:
   `mcp__mem-mesh__search(query="", project_id=<id>, limit=1, response_format="minimal")`
   should return at least one result. An empty result means a wrong id or a space with no
   memories yet: show the id and ask the user to confirm it. Use `--remote` with that id
   only after the user confirms it, since a new project's space is legitimately empty.
   Never use `--remote` to bypass an `ambiguous` result.
2. **Gather the four required pieces** before calling `xm toss`:

   | Flag | Content |
   |------|---------|
   | `<project>` | exact registry id from `xm project list` |
   | `"<title>"` | one-line problem statement |
   | `--command` | the exact reproducible command |
   | `--output` (or `--output-file <path>`) | actual captured stdout/stderr — never a paraphrase |
   | `--fix` | concrete fix direction — "be careful" is refused |
   | `--why` (optional) | why this matters / context |
   | `--to-files` (optional) | comma-separated files the fix likely touches |

3. **Capture + write the local record, with `--json`:**
   ```bash
   xm toss <project> "<title>" --command "<cmd>" --output "<captured text>" --fix "<fix direction>" [--why "<text>"] [--to-files a.js,b.js] [--remote] --json
   ```
   On success this ONLY writes `.xm/outbox/<id>.json` and prints
   `{ ok, outbox_path, item_id, mem_mesh_project_id, mcp_calls: { add } }`.
   It has not delivered anything to mem-mesh yet — that is your next step.

4. **Deliver it yourself, via MCP, in this order. The body goes first because the pin names it:**
   1. `mcp__mem-mesh__add(**mcp_calls.add)` → capture the returned memory id.
   2. Record it. The output carries the pin call:
      ```bash
      xm inbox record <item_id> --memory-id <returned memory id> --json
      ```
   3. `mcp__mem-mesh__pin_add(**mcp_calls.pin_add)` from that output → capture the pin id.
   4. Record it: `xm inbox record <item_id> --pin-id <returned pin id> --json`.

   - Do not alter `content`, `project_id`, or `tags`. The CLI built them from the captured
     item and the resolved target identity. `tags` MUST stay `["inbox", <toss id>]`: the
     receiver lists delivery pins with `pin_list(tags=["inbox"])`, and anyone reads one
     toss's pins with `pin_list(tags=[<toss id>])`.
   - `pin_add.content` is `<toss id> — <title> · memory <memory id>`. The receiver reads the
     toss id from the start and fetches the body with `context(memory_id)` from the end.
     mem-mesh `search` returns summaries without the body and ranks the body below
     conversations that quote the toss id, so a pin without the memory id is hard to
     materialize. Never call `pin_add` with a payload that lacks the memory id.

5. **Record every id you got, even on a partial outcome.** If `add` failed, stop: no pin,
   and the outbox item stays undelivered for a later resend. If `pin_add` failed after a
   recorded `add`, the item stays pending with only `pin_add` missing.

5a. **Optional live notice, only when the user requested it:** after both the pin and memory
   IDs have been recorded, use `/xm:relay sessions <project>` to find a recipient.
   Claude's native route reaches independent local Claude sessions. On macOS and Linux, Codex
   can target a local Claude session's inbox socket or list saved Codex threads on the shared App Server daemon;
   a listed Codex thread is not proof its UI is open. In Claude Code, use `--provider codex`
   when the user chooses a Codex thread; in Codex, use `--provider claude` for a local Claude
   session. If more than one candidate matches, let the user choose; never guess from a name or
   stale listing. If Claude
   withholds working directories, ask the user to select a specific address and disclose that
   its project affiliation is unverified. Use `/xm:relay send <session> <notice>` with the
   selected provider to send the toss ID, redacted title, source
   and target project IDs, and a pointer to `/xm:inbox`. The receiver's current task and
   permissions remain its own. Claude reports the native delivery result; Codex-to-Codex
   reports only that the message was queued and may run when its thread is next active;
   Codex-to-Claude reports only that message bytes were submitted to the local socket, not that
   Claude received them. Neither is an inbox
   `take` or a fix receipt. If the selected provider is unavailable, no target matches, the
   message is held/refused,
   or either mem-mesh ID is missing, report that separately and keep the durable outbox state.
   Do not send raw reproduction output or write the target project's `.xm/inbox/` directly.
   This is a Skill-only option expressed in the user's request (for example "toss this and
   notify the running session"); do not pass `--live` or `--notify-session` to `xm toss`.

6. **Report the actual outcome, not an assumption:**
   - *Delivered* — relay the outbox path and the pin/memory ids you got back from MCP.
   - *No MCP tools available (plain shell, no Claude Code session)* — this is a DESIGNED
     degraded path, not a tool failure: the local outbox write already succeeded in step
     3. **Say so explicitly to the user** — e.g. "recorded locally at `.xm/outbox/<id>.json`,
     but I have no MCP access here so it was never delivered to mem-mesh; deliver it from
     a session with mem-mesh MCP tools, or the receiving side's `xm inbox list` will not
     show it." Never claim delivery succeeded when you skipped steps 4-5.
   - *An MCP call itself failed (mem-mesh unreachable/error)* — same idea: outbox write
     already succeeded, tell the user it's recorded locally and mem-mesh delivery failed,
     with the specific tool error.
   - *Target unregistered/ambiguous* — relay the exact message and candidate list;
     ask the user to re-run with the exact id. Never silently pick one.
   - *Live notice requested* — report durable delivery and live message outcome on separate
     lines. A successful Claude `SendMessage` or Codex queue does not prove the receiving
     session took the report.

7. **Check terminal receipts when you need to know whether the target acted.** A delivered
   toss is not proof of a fix. The receiving inbox sends an immutable `inbox-receipt`
   memory after resolve/drop. Materialize it only after obtaining the receipt content from
   mem-mesh, then run:
   ```bash
   xm inbox receipt materialize <toss-id> --content '<receipt JSON>' --json
   xm inbox receipt status <toss-id> --json
   ```
   The CLI rejects a receipt for another source project, a receipt whose origin does not
   match this outbox's recorded target mem-mesh identity, and contradictory late receipts.
   Replaying the same receipt is idempotent. Do not infer completion from `take`: only a
   materialized receiver terminal receipt closes the sender outbox lifecycle.

## Check What Happened to a Toss

This works on any machine, with or without the sender's outbox. It needs the toss id and
the target's mem-mesh project id. `xm inbox sent --all --json` lists the tosses sent from
this machine with both, and whether each was delivered.

1. Call `mcp__mem-mesh__pin_list(project_id=<target id>, tags=[<toss id>], status=<s>,
   limit=10)` for each of `open`, `in_progress`, and `completed`. Write the three responses
   to one file as a JSON array.
2. Run `xm inbox remote-status <toss id> --pins-file <path> --json`. It reports
   `delivered`, `state` (`delivered`, `taken`, `resolved`, `dropped`, or `unknown`),
   `taken_by`, and `closed_by` (machine names). If this machine has the sender's outbox,
   run it from that item's `project_path`. It records there a delivery pin that the outbox
   lacks (`recorded_pin_id`) and the receiver's state (`recorded_state`). `pending` drops the
   toss when the outbox holds a receiver state, or both the pin id and the memory id. A
   recorded state proves delivery only: the outcome still needs the receipt (step 7).
3. `unknown` means no pin carries the toss id tag. Tosses delivered before the tag existed
   report `unknown` even when they were delivered. Say that instead of reporting a loss.
   Delivery pins do not name the sender, so pins cannot list "everything I sent" on
   another machine. Use `xm inbox sent` on the sending machine for that.

## Resend Undelivered Items

An outbox item stays undelivered when step 4 never ran (no MCP tools, an MCP error, or a
skipped step). The receiver reads only mem-mesh, so such an item is invisible to it until
it is resent. Run this check at the start of every `/xm:toss`, and when the user asks to
resend ("pending", "못 보낸 toss 다시 보내줘"):

1. List undelivered items in every registered project:
   ```bash
   xm inbox pending --all --json
   ```
   Each entry has `project_path` (the outbox owner), `id`, `missing` (`pin_add`, `add`, or
   both), and `mcp_calls` holding the next call only: `add` while the body is missing,
   then `pin_add`. An entry with `error` and no `mcp_calls` has no resolvable target: show
   the error and ask the user. Never pick a target for it.
2. Run every `record` from the outbox owner's directory (`cd <project_path> && xm inbox
   record ...`), because `record` writes only to the `.xm/outbox` of its cwd.
   Before you resend an item, do steps 1 and 2 of "Check What Happened to a Toss" for it
   from `project_path`. Then run `pending` again and continue only with the items that it
   still lists: the receiver can already hold, or have closed, a toss that looks unsent.
   Never resend an item for which `remote-status` reported `taken`, `resolved`, or
   `dropped`, even when `pending` still lists it: the outbox write failed, so report that.
3. When `add` is next, check whether a previous run stored the body without recording it.
   Call `mcp__mem-mesh__search(query=<id>, project_id=<mem_mesh_project_id>, limit=20,
   read_view="raw", response_format="full")`, write the whole response to a file, and run
   `xm inbox record <id> --search-file <path> --json`. The CLI accepts only a memory whose
   body parses with `id == <id>`. Conversation memories that quote the id never match. On
   success it records that memory id and prints the `pin_add` call. Act on `reason`:
   - `no_match`: the body is absent. Call `add` with `mcp_calls.add` and record the
     returned id with `--memory-id`.
   - `no_content`: the search returned summaries. Repeat it with `read_view="raw"` and
     `response_format="full"`. Never call `add` on this reason.
   - `conflict` or any other reason: stop and show the message to the user. Never call
     `add`, because a second body would be stored.
4. When `pin_add` is next, call `mcp__mem-mesh__pin_list(project_id=<mem_mesh_project_id>,
   tags=["inbox", <id>], status=<s>, limit=10)` for each of `open`, `in_progress`, and
   `completed`. The toss id tag narrows the list to this toss, so the limit cannot hide
   its pin. A pin whose `content` starts with `<id> —` already exists: record its id with
   `--pin-id`. If none matches, repeat the three calls with `tags=["inbox"]` only, because
   pins sent before the toss id tag existed carry only `inbox`. When one of those calls
   returns `count == limit`, the list may be cut: do not call `pin_add`; report the item
   as unconfirmed instead. Otherwise call `pin_add` with the printed arguments and record
   the id.
5. Report each item as resent, already present, or still undelivered with the reason.

## Common Rationalizations

| Excuse | Reality |
|--------|---------|
| "I'll skip --output and just describe what happened." | The CLI refuses an empty `--output` by design — a bug report without real captured output isn't reproducible for the receiving side. |
| "Close-enough project name, I'll just try it." | `resolveTarget()` never guesses; an inexact match returns `ambiguous` with a candidate list. Re-run with the exact id instead of picking one for the user. |
| "The mem-mesh MCP call failed, so the toss failed." | The outbox write (the durable record) already succeeded before you made any MCP call — that IS the Degraded Path by design. Report the local record, not just the transport error. |
| "No MCP tools in this environment, I'll just say 'toss complete' since the CLI exited 0." | The CLI exiting 0 only means the outbox was written and the payload was printed — it never claims delivery. Skipping the MCP calls means nothing reached mem-mesh; say that plainly. |
| "I'll write --fix \"investigate further\"." | `fixDirection` must be a concrete direction; a vague placeholder defeats the "earn the send" bar the tool enforces. |
| "I'll paste the output back to the user as if it were the full raw capture." | The CLI redacts secrets and truncates to the last 2000 chars before storing — say that happened, don't claim it's the untouched original. |
| "No target given, I'll toss to the first project in the list." | An empty/missing `<project>` or `<title>` is refused outright (usage error) — never default to guessing a target. |
| "I'll tweak `mcp_calls.pin_add.tags` before calling MCP, the value looks arbitrary." | It's `["inbox", <toss id>]` on purpose: the receiver lists `inbox` pins, and `remote-status` finds a toss by its id tag. Pass it through unchanged. |
| "`remote-status` says `unknown`, so the toss was lost." | Pins delivered before the toss id tag existed carry only `inbox`. Check `xm inbox sent` on the sending machine before calling it lost. |
| "This pending item has no pin id recorded, so I'll just call pin_add again." | A previous run may have created the pin and skipped `record`. Check `pin_list` and `search` for the toss id first, or the receiver gets the same report twice. |
| "The search result mentions the toss id, so that is the stored body." | Conversation memories quote the toss id and rank above the body. Only `xm inbox record --search-file` decides, by parsing the body's own `id`. |
| "I'll send `pin_add` first, it is the notification the receiver sees." | The pin must name the memory id, which exists only after `add`. A pin without it sends the receiver to `search`, which failed for toss-20261209-ed751aa5. |
| "I'll run `xm inbox record` from the current directory for a `--all` item." | `record` writes only to the cwd's `.xm/outbox`. Run it from the item's `project_path`, or it fails with an unknown id. |
| "I called pin_add/add but skipped `xm inbox record` since the ids are in my chat output anyway." | The ledger file, not your chat transcript, is what the receiving side and future sessions read. Un-recorded ids are lost the moment this conversation ends. |

## Red Flags

- You typed a project name without checking `xm project list` first.
- You used `--remote` without confirming the mem-mesh space returns at least one memory.
- You wrote `--output` from memory/description instead of an actual captured command run.
- You told the user "delivered to mem-mesh" without actually having called `pin_add`/`add` yourself.
- You called `pin_add`/`add` but never ran `xm inbox record` to persist the returned ids.
- You called `pin_add` before `add`, or with a pin content that has no memory id.
- You picked one candidate from an `ambiguous` result yourself instead of asking the user.
- You had no MCP tools available and didn't tell the user delivery never happened.
- You resent a pending item without first checking mem-mesh for a copy that already landed.

## Verification

- `add` ran before `pin_add`, each with the CLI's payload unmodified, and the `pin_add` content ends with `· memory <memory id>`.
- `xm inbox record` was run with whatever id(s) MCP actually returned, even on a partial outcome.
- The reported outcome matches what actually happened: outbox path always shown; MCP delivery reported only if you actually made those calls, with their real result (success, partial, failed, or skipped because no MCP tools were available).
- `--output` reflects real captured text, not a summary.
- `--fix` names a concrete next step, not "investigate further."
- On an unregistered/ambiguous target, the user was asked to confirm rather than a guess being made.
