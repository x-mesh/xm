<p align="center">
  🇰🇷 <a href="./README.ko.md">한국어</a> | 🇺🇸 English
</p>

<p align="center">
  <img src="assets/xm-logo.jpeg" alt="xm" width="600" />
</p>

<h1 align="center">xm</h1>

<p align="center">
  AI coding agents fail silently. They skip planning, miss context, and never check the result.<br />
  <strong>xm makes that harder to do.</strong>
</p>

<p align="center">
  <a href="https://github.com/x-mesh/xm/releases"><img src="https://img.shields.io/badge/version-2.62.0-blue" alt="Version" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D18-brightgreen" alt="Node.js" /></a>
  <a href="#plugins"><img src="https://img.shields.io/badge/plugins-18-orange" alt="Plugins" /></a>
</p>

<p align="center">
  A plugin toolkit for <a href="https://docs.anthropic.com/en/docs/claude-code">Claude Code</a>. It grounds plans in repository evidence, executes the smallest sufficient change, and validates only the risks the change can introduce.
</p>

<p align="center">
  <code>/xm:build "Build a REST API with JWT auth"</code><br />
  → repository evidence → direct or x-plan route → native execution → risk-based validation
</p>

The default `x-build` route selects direct execution for bounded, deterministically verifiable work and uses `x-plan` for work that needs planning. Cross-vendor panels and the project lifecycle are opt-in. The [benchmark data](./benchmarks/SUMMARY.md) and [case studies](./docs/case-studies/README.md) are internal measurements; they do not establish outcomes for other teams.

---

## Table of Contents

- [Install](#install)
- [Quick Start](#quick-start)
- [Why xm?](#why-xm)
- [Cross-Vendor Verification](#cross-vendor-verification)
- [Plugins](#plugins) — [x-plan](#x-plan) · [x-build](#x-build) · [parallel topic PRs](#parallel-topic-prs--xmbatch) · [x-op](#x-op) · [x-review](#x-review) · [mutation testing](#mutation-testing--xmmutate) · [x-solver](#x-solver) · [x-probe](#x-probe) · [x-eval](#x-eval) · [x-humble](#x-humble) · [x-dashboard](#x-dashboard) · [x-agent](#x-agent) · [x-trace](#x-trace) · [x-memory](#x-memory) · [x-humanize](#x-humanize) · [x-recall](#x-recall) · [x-panel](#x-panel) · [x-wt](#x-wt) · [x-remote](#x-remote)
- [Quality & Learning Pipeline](#quality--learning-pipeline)
- [Architecture](#architecture)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

---

## Install

### Prerequisites

xm uses [Bun](https://bun.sh) as its JavaScript runtime for testing, the dashboard server, and script execution.

**Why Bun?**
- Fast startup — scripts and tests launch instantly with no JIT warmup
- Built-in test runner — `bun test` works out of the box, no extra devDependencies
- Native TypeScript/ESM — runs `.ts` and `.mjs` files directly without transpilation
- Zero-config HTTP server — powers `x-dashboard` with no npm dependencies

```bash
# macOS / Linux
curl -fsSL https://bun.sh/install | bash

# Homebrew
brew install oven-sh/bun/bun

# Windows
powershell -c "irm bun.sh/install.ps1 | iex"
```

After installation, verify with `bun --version` (requires v1.0+).

> Node.js >= 18 is still required for Claude Code itself. Bun is used for xm's own tooling.

### Plugin Setup

```bash
/plugin marketplace add x-mesh/xm
/plugin install xm@xm -s user
```

### First-Run Setup (Global)

After installing, run once per machine to copy the trace-session hook into `~/.claude/hooks/` and register Skill matchers in `~/.claude/settings.json`:

```
/xm init              # install trace-session hook into ~/.claude/
/xm init status       # verify install state
/xm init uninstall    # remove hook + settings entries + routing block
/xm init --no-hooks   # install CLI dispatchers without copying hooks
/xm init --claude-md  # also add the xm routing block to ~/.claude/CLAUDE.md
/xm init --codex-md   # also add the xm routing block to ~/.codex/AGENTS.md
```

Idempotent: safe to re-run. Existing hooks (e.g. mem-mesh) are preserved, and each write creates a timestamped backup of `settings.json`. Traces land in each project's `.xm/traces/`.

The same install flow is available from a terminal via `xm setup` (see [Terminal CLI](#terminal-cli-optional)).

### Starting a Project

`init` is overloaded on its first argument — with a name it starts a project instead of touching `~/.claude/`:

```bash
xm init aic           # create .xm/build/projects/aic + register it
xm init .             # name the project after the current directory
xm init --here        # same as `xm init .`
```

Reserved words (`status`, `uninstall`, `install`, `help`, and flags other than `--here`) always take the global-install route, so they cannot be used as project names — use `xm build init <name>` for those.

### Terminal CLI (optional)

Install the `xm` umbrella CLI to run commands directly from your shell — useful for the dashboard, sync, memory, traces, etc., without entering Claude Code:

```bash
# Local install from this repo
bash xm/scripts/install.sh

# Or remote
curl -fsSL https://raw.githubusercontent.com/x-mesh/xm/main/xm/scripts/install.sh | bash
```

The installer writes `~/.local/bin/xm` (override with `XM_BIN_DIR`; ensure it is on your `PATH`). On an existing installation it compares versions and asks before applying an available update; use `--yes` for unattended installs. When `claude` is on `PATH`, it installs missing marketplace plugins and updates installed ones after confirmation. When `codex` is on `PATH` (including Linux Codex-only hosts), it also generates the global Codex Skills/plugin manifest, runs `codex plugin add xm@<marketplace>`, and enables hooks. The marketplace name comes from `~/.agents/plugins/marketplace.json`. If that file does not exist, the installer creates it with the name `personal`. Start a new Codex thread after installation; run `/reload-plugins` in Claude Code.

#### Global hook install (`xm setup`)

`xm setup` installs the Skill-tracing hook into **user-scoped** `~/.claude/` (once per machine). `xm init` with no arguments does the same thing — it is the original name, kept working:

```bash
xm setup                # install trace-session hook into ~/.claude/
xm setup status         # verify install state
xm setup uninstall      # remove hook + settings entries + routing block
xm setup --no-hooks     # install CLI dispatchers without copying hooks
xm setup --claude-md    # also add the xm routing block to ~/.claude/CLAUDE.md
xm setup --codex-md     # also add the xm routing block to ~/.codex/AGENTS.md
xm setup --notify       # also notify when a long Claude or Codex turn ends
```

Writes `~/.claude/hooks/xm-trace-session.mjs` and merges `PreToolUse`/`PostToolUse` Skill matchers into `~/.claude/settings.json` (existing hooks such as mem-mesh are preserved; a timestamped backup is created on every write). Use the bash route when you are outside Claude Code; otherwise `/xm init` is the preferred entry point.

`xm setup` also installs the x-build lease guard in `~/.claude/hooks/xm-build/`. After `xm build route start` fails in a session, the guard blocks each Agent call of that session until a start succeeds. Only a failure after the decision, confirmation, and lease checks is recorded. A start that fails at one of those checks does not block. `xm build route abandon` releases the guard, and `XM_BUILD_HOOKS_OFF=1` turns it off. `xm update` installs the guard when it refreshes the global hooks.

`--claude-md` adds a marked routing block to `~/.claude/CLAUDE.md`. The block tells Claude when to invoke xm skills, for example **xm:write** for a PR. A plain install does not add the block. After you opt in, `xm setup` and `xm update` refresh the block. Put your own rules outside the block, because each refresh replaces its contents. To remove only the block, delete it. The next install does not add it again. Each change to `CLAUDE.md` creates a timestamped backup.

`--codex-md` adds the same kind of block to `~/.codex/AGENTS.md`. The rules in this block name skills as `$xm:<skill>`, the Codex form. The opt-in, refresh, and backup rules are the same as for `--claude-md`. The two flags can run together.

`--notify` installs `xm-notify-done.mjs` as a Claude hook and, when `~/.codex` exists, as a Codex hook. If a turn runs 120 seconds or longer, the hook sends a notification with the project name, the duration, and the first line of the last answer. Set `XM_NOTIFY_MIN_SECONDS` to change the threshold. Each prompt sends at most one notification. If another Stop hook makes the agent continue, the notification can come before the continued turn ends. When Claude waits for a permission or for input, the hook sends a notification at once. Codex has no such event. Inside term-mesh, the hook skips this case, because term-mesh already shows the notification from Claude. Inside term-mesh, the hook uses `term-mesh notify`. Elsewhere it uses `osascript` on macOS and `notify-send` on Linux. After you opt in, `xm setup` and `xm update` refresh the hook. `xm setup uninstall` removes it.

The begin marker of each block carries the template revision, for example `v1`. `xm setup status` shows the revision. If a block has a newer revision than your xm, `xm setup` leaves it unchanged and prints a warning. A block without a revision is replaced once with the current one.

Prefer `setup` in new scripts and docs: `init` reads as "start a project" everywhere else in the ecosystem, and a future major version will hand bare `xm init` over to the project route.

```bash
xm dashboard                       # start — uses ~/.xm/projects.json registry (all registered projects)
xm dashboard --scan ~/work         # legacy multi-project mode: scan ~/work for .xm/ dirs (depth 4)
XM_DASHBOARD_SCAN=~/work xm dashboard   # same, persisted via env var
xm dashboard stop                  # stop it
xm dashboard restart               # stop + start — picks up new server code / a fresh served bundle
xm dashboard open                  # open it in your browser

# Project registry (~/.xm/projects.json)
xm project import ~/work           # one-shot bulk-register all .xm/ projects under ~/work
xm project list                    # show registered projects
xm project add [<path>]            # register CWD or given path
xm project remove <id|path>        # unregister
xm project archive <id>            # hide from dashboard without deleting
xm project gc                      # drop entries whose path no longer exists
xm sync push           # push .xm/ state to your sync server
xm sync pull           # pull state from your sync server
xm memory <subcmd>     # save | recall | inject | list
xm build <subcmd>      # build status / list / ...
xm config <subcmd>     # show | get <key> | set <key> <val> | reset (--local | --global)
xm trace <subcmd>      # execution traces
xm solver <subcmd>     # structured problem solving
xm handoff [reason]    # save session state (+ tier-2 detail archive)
xm handon              # restore session state
xm handon --log        # print the tier-2 detailed archive on demand
xm build handoff --mirror-status   # inspect the mem-mesh mirror payload/status
xm build handoff --mirror-skip     # dismiss a pending mirror (no mem-mesh setup)
xm which               # show resolved lib paths
xm --market <cmd>      # force the marketplace cache (ignores local source)
xm version
xm help
```

The CLI dispatches to plugin libs in `~/.claude/plugins/cache/xm/`, the Codex-only bundle in `~/.codex/xm/`, or `$XM_LIB`. A Claude Code plugin installation is therefore not required on a Codex-only host.

Resolution order is `$XM_LIB` → source-repo cwd → whichever of `~/.codex/xm/` and the marketplace cache declares the newer version. A tie keeps the Codex bundle, and a bundle that cannot state its version never outranks a cache that can — so a global Codex install takes effect immediately, while a bundle left untouched no longer shadows a cache the Claude plugin has since updated. On a machine that has a local checkout, the marketplace cache is shadowed everywhere, so `xm --market <cmd>` (or `XM_MARKET=1`) skips every dev-local root and pins the run to `~/.claude/plugins/cache/xm/`. Use it to reproduce what a plain user sees; `xm which` and `xm version` report which lib actually answered. `xm dashboard` also skips a lib that has no sibling `public/` (a bundle installed before it was mirrored), says so, and serves from the newest marketplace cache lib that has one. `xm install` is the one exception to that order: it renders SKILL *sources*, and while the Codex bundle mirrors `skills/` for its own runtime reads it carries none of the release metadata an install needs (`.claude-plugin/plugin.json`, `skills.checksums.json`), so when the resolved root cannot drive an install the command falls back to the newest marketplace cache root that can — and takes that root's `lib/` too, never a mixed pair. The `sync` subcommand reuses the bundled `x-sync` lib, so you do **not** need to run `x-sync/install.sh client` separately.

#### Project Registry (`xm project`)

The dashboard reads from a machine-local registry at `~/.xm/projects.json`. Once populated, `xm dashboard` shows every registered project without `--scan`.

- **First-time setup**: run `xm project import ~/work` (or any root) to bulk-register every existing `.xm/` project. Idempotent — re-running only updates `last_seen`.
- **Auto-registration**: when you run any xm command from a project directory, the dispatcher self-registers it. New projects appear in the dashboard without explicit action.
- **Worktrees**: a worktree of an already-registered repo is collapsed onto the main repo entry. Running `xm` from any worktree updates the same registry entry — no duplicates.
- **Resolution priority**: `--scan` flag → `~/.xm/projects.json` → legacy `~/.xm/config.json` `scan_roots` → CWD only.

### Multi-Tool Install (Cursor / Codex / Kiro / Antigravity / OpenCode)

xm is published as a Claude Code marketplace plugin, but its 30 SKILLs can also be rendered into rule/steering formats consumed by other AI coding tools. A single source compiler (`xm/lib/install/install-cli.mjs`) emits per-tool artifacts.

```bash
# Interactive picker (scope + targets)
xm install
# or, when invoking the compiler directly
node xm/lib/install/install-cli.mjs --interactive

# Preview what would be installed (no fs writes)
node xm/lib/install/install-cli.mjs --list

# Install for one or more tools, project-local (default)
node xm/lib/install/install-cli.mjs --target cursor,codex,kiro,antigravity,opencode

# User-global install (~/.cursor/, ~/.codex/, ~/.kiro/, ~/.gemini/, ~/.config/opencode/)
node xm/lib/install/install-cli.mjs --target cursor --global

# Re-hash installed files against the manifest (R-SEC-13/15)
node xm/lib/install/install-cli.mjs --verify --target cursor

# Remove all xm-managed files; user content in AGENTS.md is preserved
node xm/lib/install/install-cli.mjs --uninstall --target cursor,codex
```

**Per-tool layout:**

| Tool | Skills | Slash invocation | Hook |
|------|--------|-----------------|------|
| Cursor | `.cursor/rules/xm-*.mdc` (frontmatter: `description`, `alwaysApply`) | agent-requested | `.cursor/hooks.json` (camelCase events) |
| Codex CLI | `.agents/skills/xm-<skill>/SKILL.md` aliases + `plugins/xm/.codex-plugin/plugin.json` + bundled Skills + marketplace | `$xm-<skill>` (searchable) or `$xm:<skill>` after `codex plugin add xm@<marketplace>` | `.codex/hooks.json` / `~/.codex/hooks.json` (requires `codex features enable hooks` or `[features] hooks=true`) |
| Kiro | `.kiro/steering/xm-*.md` (frontmatter: `inclusion: auto\|manual`) | n/a | `.kiro/hooks/xm-*.kiro.hook` (informational only — Kiro cannot block) |
| Antigravity | `.agent/skills/xm-*.md` (project) or `~/.gemini/antigravity/skills/xm-*.md` (`--global`) + shared `AGENTS.md` index | agent-requested | not supported (no programmable hook API) |
| OpenCode | `.opencode/skills/xm-*/SKILL.md` (project) or `~/.config/opencode/skills/xm-*/SKILL.md` (`--global`) | native skill discovery | not emitted |

**Safety:**
- `<!-- xm:BEGIN v2 --> ... <!-- xm:END -->` markers isolate xm content inside files shared with the user (AGENTS.md). Pre-existing user content is preserved.
- Existing files are rotated to `.bak`, `.bak.1`, `.bak.2` (max 3 generations) on first overwrite. Symbolic links abort.
- Lock files use `O_EXCL` atomic creation with a 60-second stale TTL.
- Each install writes a manifest under the target's `xm/manifest.json` directory (for example `.cursor/xm/manifest.json` or `~/.config/opencode/xm/manifest.json`) with SHA-256 + HMAC self-checksum. `--verify` recomputes hashes; `--uninstall` rolls back exactly the recorded files.
- `.codex/hooks.json` is shared with other tools (e.g. mem-mesh): install/uninstall track ownership per handler and merge/remove only xm's own entries, leaving other tools' hooks untouched.
- `R-SEC-02` supply-chain guard: source SKILL.md hashes are verified against `xm/skills.checksums.json` before render. `--allow-unverified` bypasses with a flagged audit entry.
- Installs are idempotent — re-running with the same arguments produces zero diff.

See [`docs/multi-tool-install.md`](docs/multi-tool-install.md) for the complete guide — capability matrix, per-tool install steps, manual verification in each IDE, security model, troubleshooting. The full design (PRD v2.1) is at [`.xm/build/projects/multi-tool-install/phases/02-plan/PRD.md`](.xm/build/projects/multi-tool-install/phases/02-plan/PRD.md).

#### Auto-propagation on update

`xm update` automatically re-renders skills to every installed LLM target (Cursor, Codex CLI, Kiro, Antigravity, OpenCode) when their global manifests are present, even when Claude is already at the remote version. Per-file SHA-256 diffing skips unchanged targets; Codex also receives a cachebuster and automatic `codex plugin add` so its active plugin cache cannot remain stale. Pass `--no-propagate` to update only the Claude plugin.

`xm update` checks the result, not only exit codes. It fails when the xm marketplace clone stays behind the released version, when a Claude plugin does not reach the marketplace version, or when the Codex bundle still declares the old version. A global target reads its hooks from `~/.claude/settings.json`, so the result does not depend on the directory where you run `xm update`. If a hook command contains shell metacharacters, that target skips the hook and prints a note. The other hooks and skills still update.

```bash
xm update                   # update plugin + propagate to all installed targets
xm update --no-propagate    # Claude-only update, skip fan-out
xm install --propagate      # re-render every installed manifest target on demand
xm install --list-installed # print installed manifest inventory as JSON
```

## Quick Start

```bash
/xm:build "Build a REST API with JWT auth"
```

That single line:
1. Inspects relevant code, contracts, tests, and existing behavior
2. Checks whether the requested method is justified, then chooses direct execution or x-plan Standard
3. Produces a grounded PlanEnvelope and asks for approval when the planned route needs it
4. Executes with native agents, in parallel worktrees when the plan sets `execution.lanes` and sequentially by default otherwise, then runs only validation relevant to the changed risk

Need a plan without execution? Use x-plan directly:
```bash
xm plan --mode quick "Update src/auth.mjs and its focused tests"
```

`xm build plan` is a deprecated alias for `xm plan`. When the resulting plan is executable *and* the workspace has an x-build project in the Research or Plan phase, it is imported into that project (PRD, tasks, steps); pass `--replace` to overwrite existing plan artifacts, or `--no-import` to skip the import. Every other case — a draft plan, no project, a later phase — saves the plan to `.xm/plan` and reports why it was not imported. The former PRD/task/phase planner remains available only as `xm build legacy-plan`.

<details>
<summary>Step-by-step tutorial (5 minutes)</summary>

```bash
# Plan only: repository inspection + readable PlanEnvelope artifact
/xm:plan "Build a user auth system with JWT"

# Plan and implement through the lean default workflow
/xm:build "Build a user auth system with JWT"

# Legacy lifecycle compatibility only
xm build legacy-plan "Build a user auth system with JWT"
xm build run
```

</details>

---

## Why xm?

Most AI coding tools work off a checklist: SQL injection, null check, N+1. Checklists find patterns. Senior engineers find problems.

The difference is the questions they ask before they act. Before filing a security finding: can an attacker actually reach this path? Before debugging: when did this last work? Before raising severity: am I inflating this because I'm not sure?

xm bakes those questions into every agent prompt. Agents end up reasoning about context instead of pattern-matching through a list.

<details>
<summary>Before & After examples</summary>

**Code review (x-review):**

| | Checklist agent | xm agent |
|---|----------------|-------------|
| Finding | `[Medium] src/api.ts:42 — Possible SQL injection` | `[Critical] src/api.ts:42 — req.query.id inserted directly into SQL template literal. Public API endpoint with no auth middleware.` |
| Fix | `Validate input.` | `db.query('SELECT * FROM users WHERE id = $1', [req.query.id])` |
| Why | *(missing)* | `Unauthenticated public endpoint, input flows directly to query sink` |

**Planning (x-plan, executed by x-build):**

| | Without principles | With principles |
|---|-------------------|-----------------|
| Approach | "Using microservices because it's modern" | "Monolith with module boundaries — no constraint requires separate deployment" |
| Risk | "Security risks" | "JWT secret rotation may invalidate active sessions — mitigate with grace period" |
| Done criteria | "Auth works properly" | "JWT endpoint returns 401 for expired token, refresh rotation tested" |

**Debugging (x-solver):**

| | Typical AI | xm |
|---|-----------|-------|
| First action | Generate 5 hypotheses | Describe current state + find last known-good baseline |
| Evidence | "It seems like the issue is..." | "git bisect shows regression in commit abc1234, confirmed by test output" |
| Stuck | Retry same approach | Switch layer (was checking app code → now check infra/config) |

</details>

<details>
<summary>Thinking principles at a glance</summary>

| When you... | xm principle | Tool |
|-------------|----------------|------|
| Review code | Context determines severity — same pattern, different risk depending on exposure | x-review |
| Review code | No evidence, no finding — trace it in the diff or don't report it | x-review |
| Review code | When in doubt, downgrade — over-reporting erodes trust | x-review |
| Plan a project | Decide what NOT to build first — scope by exclusion | x-plan |
| Plan a project | Treat the requested method as a hypothesis; prefer the simplest adequate path | x-plan |
| Execute a plan | Sequential by default; validate only the risks the change can introduce | x-build |
| Solve a problem | Diagnose state before hypothesizing — what's happening, not what's wrong | x-solver |
| Solve a problem | Anchor to known good — no baseline, no chase | x-solver |
| Solve a problem | Compound signals — never conclude from one log line | x-solver |
| Reflect | Why happened · Why found late · What to change in the process | x-humble |

**How a senior engineer debugs** — the thinking protocol embedded in x-solver:

```
REPRODUCE ──→ DIAGNOSE ──→ HYPOTHESIZE ──→ TEST ──→ REFINE ──→ RESOLVE ──→ REFLECT
```

1. **"Can I make it fail on demand?"** — Record the command, its output, and a failure marker before you touch anything.
2. **"What's happening right now?"** — Describe the observable state, not the problem.
3. **"When did it last work?"** — Find the baseline. No baseline = find one first.
4. **"Why?" — with evidence** — Corroborate from different sources. No evidence? Stop.
5. **"Stuck? Change the lens."** — All hypotheses from the same layer? Look at a different one.
6. **"Show me it works."** — Re-run the recorded failure. Execution is the only proof.
7. **"Why did we miss this?"** — Retrospect via x-humble.

</details>

---

### Shared References

Common reference material lives in `references/` (synced to marketplace as `xm/references/`). Skills pull these in on demand — progressive disclosure keeps each SKILL.md lean.

| Reference | Used by |
|-----------|---------|
| `ask-user-question-rule.md` | 7 plugins (Dark-Theme rule for AskUserQuestion) |
| `trace-recording.md` | 9 plugins (trace hook protocol) |
| `dimension-anchors.md` | x-op strategies, x-review lenses, x-eval rubrics |
| `self-score-protocol.md` | all x-op strategies, x-agent solve/consensus |
| `finding-severity.md` | x-review, CLAUDE.md code review principles |

---

## Cross-Vendor Verification

Single-vendor AI harnesses — including Claude Code's own `/code-review ultra` — orchestrate one model family. They structurally cannot have a competitor's model check their work. xm can: it spawns external model CLIs (claude + codex + cursor + agy + kiro) directly, so a finding, a plan, a score, or a hypothesis can be adversarially checked across *different* model families. Different vendors have different blind spots — agreement across them is real confidence, and a lone dissent is often the blind spot one family would have shipped silently.

One engine (`xm panel cross`) backs every layer. `--cross-vendor` is **opt-in everywhere** and degrades gracefully to single-vendor when fewer than two CLIs are installed — single-vendor stays the fast, cheap default:

| Layer | Plugin | What `--cross-vendor` does |
|-------|--------|---------------------------|
| Primitive | x-agent fan-out/broadcast | each parallel agent runs on a different vendor |
| Generation | x-solver | candidates/hypotheses generated across model families |
| Planning | x-build consensus | architect/critic/planner/security roles split across vendors |
| Deliberation | x-op debate/council | PRO/CON/JUDGE are genuinely different models |
| Review | x-review | findings cross-checked — consensus vs. diversity |
| Evaluation | x-eval | judges from different vendors, bias-reduced scoring |
| Engine | x-panel | the cross-model adversarial panel itself |

All layers share **one** provider definition: which CLIs exist and how each is spawned lives in the panel's adapters (code), not config. There is no per-plugin provider setup — `panel.*` config tunes panel review only (models/judge/stream), and the cross path shares just `timeout_s`. To add or retarget a vendor, you edit that single definition and every layer picks it up.

Several of those CLIs are themselves multi-vendor gateways — `cursor` and `kiro` front Kimi, DeepSeek, GLM, Gemini, Grok and more — so `--models cursor:kimi-k2.5` works out of the box. Model catalogs move fast, so xm does **not** hardcode them: run `xm panel types` to see each installed CLI's live model-list command.

**Default via config.** Cross-vendor is opt-in per run. To make it a consumer's default, set `.xm/config.json`:

```json
{ "cross_vendor": { "default": false, "review": true, "eval": true } }
```

Precedence: `--cross-vendor` / `--no-cross-vendor` flag > `cross_vendor.<consumer>` > `cross_vendor.default` > false. Consumers: `review`, `op`, `eval`, `solver`, `build`, `agent`. A configured default still requires ≥2 installed + authenticated vendors (`xm panel doctor`); otherwise it falls back to single-vendor loudly.

For x-review, x-panel is an optional Phase 3 backend, not a second review: x-review keeps ownership
of lenses, severity, lifecycle, verdict, and convergence. Machines with a multi-model gateway may
set `review.models` to exact slots (for example `codex:gpt-5.6-sol:xhigh` and
`codex:claude-sonnet-5`) while enabling `cross_vendor.review`; other machines keep detection and
the single-runtime default. Two slots on one provider are multi-model sources, not two vendors.

This is a *capability*, available today; proving it produces measurably better outcomes is a separate, ongoing effort (see `docs/strategy/xm-differentiation.md`).

---

## Plugins

18 plugins, each installable individually or bundled via `xm`.

| Plugin | Purpose | Key command |
|--------|---------|-------------|
| [x-plan](#x-plan) | The planning engine — plan + PlanEnvelope, no lifecycle | `/xm:plan "goal"` |
| [x-build](#x-build) | Repository-grounded plan → native execution | `/xm:build "goal"` |
| [x-op](#x-op) | 18 multi-agent strategies | `/xm:op debate "A vs B"` |
| [x-review](#x-review) | Judgment-based code review | `/xm:review diff` |
| [x-solver](#x-solver) | Structured problem solving | `/xm:solver init "bug"` |
| [x-probe](#x-probe) | Evidence-grade premise validation | `/xm:probe "idea"` |
| [x-eval](#x-eval) | Quality scoring & benchmarks | `/xm:eval score file` |
| [x-humble](#x-humble) | Structured retrospective | `/xm:humble reflect` |
| [x-agent](#x-agent) | Agent primitives & teams | `/xm:agent fan-out "task"` |
| [x-trace](#x-trace) | Execution tracing & cost | `xm trace list` |
| [x-memory](#x-memory) | Cross-session memory | `/xm:memory inject` |
| [x-dashboard](#x-dashboard) | Web dashboard for .xm state | `/xm:dashboard start` |
| [x-humanize](#x-humanize) | Remove AI writing patterns (v0.10.2, pre-stable) | `/xm:humanize audit text` |
| [x-recall](#x-recall) | Cross-session artifact index | `xm recall list` |
| [x-panel](#x-panel) | Cross-model adversarial review | `xm panel` |
| [x-wt](#x-wt) | Session worktree — isolate, PR, clean up | `/xm:wt` |
| [x-remote](#x-remote) | Drive a remote host session from Discord | `xm remote start` |
| xm | Bundle + config + pipeline | `/xm pipeline release` |

**Bundled in `xm` core (not separate marketplace plugins):** `/xm:ship` release automation · `/xm:write` PR, issue, and release documents · `/xm:writing-muse` editor for your own writing · `x-sync` multi-machine sync server · `/xm:toss` + `/xm:inbox` cross-project bug handoff · `/xm:relay` local Claude and Codex session messages plus AGY session messages — see [x-ship](#x-ship), [xm:write](#xmwrite), [xm:writing-muse](#xmwriting-muse), [x-sync](#x-sync) and [toss / inbox](#cross-project-handoff--toss--inbox) below.
`/xm:mutate` is bundled the same way — it drives the `xm mutate` command that ships with core. Codex exposes it as `$xm:mutate`, with `$xm-mutate` kept as a flat alias. See [Mutation testing](#mutation-testing--xmmutate).
`/xm:batch` is bundled the same way. It drives the `xm batch` command of x-build. See [Parallel topic PRs](#parallel-topic-prs--xmbatch).
`/xm:what-if` is bundled the same way. It drives the `xm what-if` command. See [Extreme goals](#extreme-goals--xmwhat-if).

---

### x-plan

The planning engine. Everything in xm that plans — x-build included — goes through it.

x-plan reads the repository before it writes anything: what the code already does, which contracts exist, what the tests currently cover. It treats your request as a hypothesis rather than an order, so it will tell you when the repo already provides what you asked for, or when a smaller path reaches the same goal. Out the other end comes a readable Markdown plan plus a machine-checked `PlanEnvelope` under `.xm/plan/`.

```bash
/xm:plan "add refresh-token rotation"
xm plan --recommend --json "<requirements>"   # which mode fits: Quick / Standard / Ultra
```

Quick writes the deterministic scaffold and stops. Standard adds repository inspection, a focused interview, and a critique pass. Ultra layers multi-model architect/implementer/critic synthesis on top of Standard. If you run `/xm:plan` with no mode or session option and inspection finds a small, well-tested change, Standard stops after inspection. It shows a three-line plan and saves no artifacts.

Verified repository facts, inferences, and decisions that are yours to make stay separated in the output. A plan is never marked executable on a guessed path, API, or validation command.

---

### x-build

x-build is the lean execution workflow around x-plan. It inspects repository evidence, hands planning to x-plan alone, runs native agents, and picks only the validation that directly observes a changed risk.

If a plan fixes the interface between two tasks, it can list that dependency in `contract_deps`. x-build then starts the two tasks together, and it verifies the dependency first.

The default is adaptive, not plan-always. Bounded, independent, low-risk work takes the direct route — but only when deterministic gates already cover its failure modes. Shared, high-risk, or weakly observable work takes the planned route instead: x-plan Standard on the configured planner model, then the configured executor model once the plan succeeds. A missing or non-executable plan artifact stops it before Execute.

Before it plans or runs, x-build confirms the models once. It shows the configured planner and executor models and asks one question. For a direct route, it asks only for the executor model. To skip the question, pass `--plan <model>` and `--exec <model>`. These choices apply to the current run only and do not change the config. `xm build route confirm` records the choice, and `route start` refuses a decision without that record. On Claude Code, x-build plans in the current session and starts no planner agent when the session model has the planner tier. On Codex, the session model and effort must be equal to the planner spec. Execution always uses an executor agent, so the root session can check the changes independently. When nobody can answer, such as in a non-interactive Codex run, x-build keeps the configured models and records `source=default`. `route finish` reports that source. A direct `/xm:plan` run asks for the planner model in the same way. To skip that question, pass `--plan-model <model>`.

The same question asks how far the run goes: implementation only, a PR, or a merge through `/xm:land`. For a merge, you also choose what happens when no reviewer check appears: stop, or review in the session. To skip the question, pass `--finish impl|pr|land` and, with `land`, `--on-missing stop|here`. After `route finish`, x-build commits the run's files on a feature branch, opens the PR with `xm:write`, and starts `/xm:land` for a merge. A failed step stops the chain.

`route start → verify → finish` binds the decision to the baseline commit, expected files, gates, byte hashes, elapsed time, and cost events. A failed direct verification can restart once from a clean planned fallback. Stale or incomplete receipts fail closed. A planned run can pass every gate and still change an undeclared file that the gates need. Then `xm build route close --decision-id <id>` closes the lease with the reason and the file list, and records no outcome. Give `--gate-cmd` once per gate, and join several commands for one gate with `&&`. `route start` records HEAD as the baseline, so it needs a git repository with at least one commit. If the repository has no commit, the first error says so. `route start` needs a clean working tree. To start with uncommitted files, such as a PRD under `docs/`, add `--allow-dirty`. The baseline then records the hashes of those files. An untracked file under `.xm/` is xm state, and the route commands do not count it. A file under `.xm/` that git tracks still counts. `route start` also runs each gate one time before the change and records pass or fail. The `route verify` receipt lists `gates_passing_before_change`: the gates that passed before the change and pass after it. These gates did not observe the change. The list does not fail a run. If the baseline pass changes a file that `git status` reports, `route start` fails, names the files, and creates no lease. A gate can still write to an ignored path. `xm build route <verb> --help` prints the options of that verb and does not run it.

```bash
xm build route decide --kind bugfix --scope bounded --independent \
  --files src/a.mjs,test/a.test.mjs --risk low --failure-modes 2 \
  --gates test,boundary --json
xm build route confirm --decision-id <id> --host claude --session-model claude-opus-5-5 \
  --source asked
xm build route start --decision-id <id> --expected-files src/a.mjs,test/a.test.mjs \
  --gate-cmd 'test=bun test test/a.test.mjs' --gate-cmd 'boundary=node scripts/check-boundary.mjs'
# native agent edits the files
xm build route verify --decision-id <id> --json
xm build route finish --decision-id <id> --json
```

Measured A/B proof is deliberately scoped: across 10 paired runs each, independent module/config fixtures kept verification at 10/10 with no blind-quality losses while cutting p50 cost by about 48% and p50 latency by 65–69%. A ReDoS fixture escalated every time and was slower and more expensive, so that class is routed to planned execution instead of being presented as a universal win. `xm build route prove` machine-checks pair coverage, quality non-inferiority, ≥20% cost savings, and ≥15% p50 latency savings before a claim can pass.

```bash
/xm:build "Build a REST API with JWT auth"  # plan + native execution
/xm:plan "Build a REST API with JWT auth"   # Standard plan only
xm build plan --mode quick "..."            # deprecated alias for xm plan
```

Planning artifacts live under `.xm/plan`. The default path does not create an x-build project, duplicate PRD, phase state, task database, worktree, or meta-gate.

`xm build progress` records the tasks of an executable plan that are done. The x-build skill tells the agent to start each task before the work and to verify it after the work.

```bash
xm build progress start --plan <run-id> --task T1
# native agent edits the expected files of T1
xm build progress verify --plan <run-id> --task T1
xm build progress show --plan <run-id>
```

`verify` checks a task only if one of its expected files changed after `start` and each command that it runs exits 0. A task with `verify_commands` runs them, and the plan's `validation.commands` run with the last task left to verify. A task with no `verify_commands` runs the plan's `validation.commands`. If they fail while another task is still open, `verify` exits 0 and records the task as deferred. A task whose dependency is deferred is deferred too. A deferred task is not checked. It is checked when the plan's `validation.commands` pass, its own commands pass again, and one of its expected files still differs from `start`. If one of these conditions fails, the task stays deferred, and `verify` lists it under `still_deferred` with the reason. Each command has a limit of 120 seconds unless the plan sets `execution.command_timeout_seconds`. If a command of the task that `verify` was called for fails in any other case, `verify` exits 2 and records nothing for that task. `.xm/plan/<run-id>/progress.json` keeps the state, and `tasks.md` in the same directory shows it as a checklist. Do not edit these two files.

A plan that sets `execution.lanes: true` runs tasks in parallel. `xm build progress next --plan <run-id>` lists the tasks that can start now. If the checked-out branch does not have the work of a completed task, it also names that task (`missing_work` in the `--json` output). It does not name a task when only some of its files are missing. A task can start when its dependencies are verified or deferred, and no unfinished earlier task lists the same file. It does not wait for the rest of an earlier step. A task can also start beside a dependency that it lists in `contract_deps`.

Each task that can run beside another one gets its own git worktree (a lane). A task that always runs alone runs in the root. Commit its work, new files included, before you start a lane, because each lane starts from `HEAD`. `start` refuses a lane while that work is uncommitted, and refuses a task that `next` does not list because it still waits for another task. `start` also refuses a task when the checked-out branch does not have the work of an earlier task that it needs. `start` prints the lane path, and `verify` runs the task's `verify_commands` in the lane. `verify` refuses a lane that changed a file outside the task's `expected_files`, and then merges the current root into the lane. For a task with `contract_deps`, it refuses until the dependency is verified or deferred and its work is in the root.

Run `xm build progress merge --plan <run-id> --task <id>` for one task at a time, then run `next` again. `merge` refuses a lane that changed a file outside the task's `expected_files`. It commits the lane, merges it into the current branch, and runs the task's `verify_commands` again. It skips this second run when the merged git tree, file modes and symbolic links included, is the tree that `verify` checked. An untracked file in the root also causes the second run. Ignored files are not compared. If the merge has a conflict or a command fails, `merge` cancels the merge and exits 2. The other lanes can still merge.

`xm build plan` delegates to the same x-plan entry point and is deprecated. `xm build legacy-plan` retains the former PRD/task/phase planner for explicit compatibility use.

```
repository evidence → x-plan → PlanEnvelope → native execution → selected validation
```

<details>
<summary>Legacy lifecycle compatibility features and commands</summary>

The commands below remain available only when explicitly invoked. The default x-build workflow does not select them automatically.

| Feature | Description |
|---------|-------------|
| **Multi-mode deliberation** | `discuss` with 5 modes: interview, assumptions, validate, critique, adapt |
| **PRD generation** | Auto-generates 8-section PRD from research artifacts |
| **PRD quality gate** | On-demand judge panel — rubric-based scoring with guidance |
| **Planning principles** | Scope by exclusion, fail-fast risk ordering, plan as hypothesis, intent over implementation, verify or don't ship |
| **Consensus review** | 4-agent review (architect, critic, planner, security) until agreement |
| **Acceptance contracts** | `done_criteria` per task — auto-derived from PRD, verified at close |
| **Strategy-tagged tasks** | Tasks with `--strategy` flag execute via x-op with quality verification |
| **Team execution** | `--team` routes tasks to hierarchical teams (x-agent team system) |
| **DAG execution** | Tasks run in dependency order, parallel where possible |
| **Cost forecasting** | Per-task $ estimate with complexity-adjusted confidence |
| **Quality dashboard** | Per-task scores + project average in status output |
| **Traceability matrix** | R# ↔ Task ↔ AC ↔ Done Criteria with gap detection |
| **Scope creep detection** | Warns when new tasks overlap with PRD "Out of Scope" items |
| **Error recovery** | Auto-retry with exponential backoff, circuit breaker |
| **plan-check (15 dims)** | atomicity, deps, coverage (incl. done_criteria), granularity (upper bound >15), completeness, context, naming (44-verb dict), tech-leakage, scope-clarity (Out of Scope match), risk-ordering (DAG-based), expected-files, failure-mode-coverage, delegation-contract, review-groups, overall |
| **Domain-aware done_criteria** | Auto-generated based on task domain, size tier, and PRD NFR targets |
| **Failure-mode enumeration** | PRD §7.5 forces per-requirement pathological/adversarial inputs (`[R#] <mode> → 검증: <method>`); `tasks done-criteria` injects them as stress checks, `plan-check`'s `failure-mode-coverage` warns when a risk-domain task lacks them. Measured to let a cheaper implementer model match a costlier one on robustness — see `docs/phase-model-routing-experiment.md` |
| **Worktree execution** | `run --worktrees` fans parallel-safe tasks out into isolated `git-kit` worktrees; each task's patch must clear `gate-panel` (a cross-model panel review gate) before it merges — see [Worktree pipeline](#worktree-pipeline) |
| **Group-level review** | `build.review_scope` (`group` default / `task`) batches a review group's tasks into one review run instead of per-task; `build.review_mode` (`manual` default / `auto`) decides whether the group review is optional (exposed, non-blocking) or the mandatory Execute→Verify boundary; `build.review_depth` (`solo` default / `checks-only` / `panel`) decides how heavy it is — `solo` hands the group patch to ONE reviewer agent (verdict recorded via `review-group <name> --verdict pass\|fail`), `checks-only` passes on test/lint alone, and the cross-vendor `panel` runs only on explicit `review-group <name> --depth panel [--rounds 2]`. |
| **Enforced phase gates** | Exit gates are read from config-schema defaults merged over your config, recorded to each phase's `status.json` (visible in `status --json`), and a blocked gate exits non-zero — the marquee "gate the agent can't talk past" is real, not a no-op |
| **Blocking hooks** | `hooks install` ships native Claude Code hooks: a PreToolUse **scope-guard** that blocks edits outside `triage.fix_scope.allowed_files` during a review-fix, a Stop **stop-gate** that blocks ending a turn with an unresolved Critical/High finding, and a PreToolUse **lease-guard** that blocks an Agent call after a recorded `route start` failure in the same session. A later start that succeeds, or `route abandon`, releases the lease-guard. `xm setup` installs the lease-guard for all projects, and `hooks install` adds it to one project. Disk-only, fail-open; bypass any run with `XM_BUILD_HOOKS_OFF=1` |
| **ROI routing signal** | `roi` reports quality-per-dollar (Score/$) per model/role/strategy from *measured* actuals and suggests a `model_overrides` change — but only from calibrated data (≥5 tasks with real cost **and** a score); it never guesses from estimates or writes config itself |
| **Calibrated cost actuals** | `forecast update` re-aggregates measured token cost so forecasts price from ground truth; `forecast` labels each estimate `estimate-only` vs `calibrated` |
| **Workflow effectiveness** | `plan --profile light\|standard\|deep` picks how much ceremony a build gets; `effectiveness` then measures whether that choice paid off — planning duration, research change rate, replan/reopen rates, verify first-pass, completion — attributed per build. Thin evidence is labelled (`sufficient_sample` needs ≥10 builds), and events the aggregator had to exclude are reported on a coverage line rather than silently dropped |

| Category | Commands |
|----------|----------|
| **Project** | `init`, `list`, `status`, `next [--json]`, `close`, `dashboard` |
| **Phase** | `phase next/set`, `gate pass [--advance]/fail` (`--advance` chains `phase next`), `checkpoint`, `handoff --full`, `handon` |
| **Governance** | `hooks install/uninstall/status` (native blocking hooks; bypass with `XM_BUILD_HOOKS_OFF=1`) |
| **Plan** | `plan "goal" [--profile light\|standard\|deep] [--quick]`, `plan-check [--strict]`, `prd-gate [--threshold N]`, `consensus [--round N]` |
| **Tasks** | `tasks add [--desc] [--deps] [--size] [--strategy] [--team] [--done-criteria] [--expected-files]`, `tasks done-criteria`, `tasks list`, `tasks remove [--cascade]`, `tasks update [--desc] [--expected-files]`, `tasks reopen <id> --reason "..." [--cascade]`, `later add/list/promote/dismiss/verify-scope` |
| **Steps** | `steps compute/status/next` |
| **Execute** | `run`, `run --worktrees [--dry-run] [--max-parallel N]`, `run --json`, `run-status` |
| **Worktrees** | `worktrees plan/status/resume/cleanup`, `gate-panel --project --task --phase --patch`, `review-integration [--base --target]` |
| **Batch** | `batch init/add/plan/status`, `batch run <id> [--dry-run] [--base X] [--max-parallel N]`, `batch approve/collect/seal/verify/resume`, `batch publish/merge [--dry-run\|--yes]` (one worktree and one PR for each topic plan; also available as `xm batch`) |
| **Verify** | `quality`, `verify-coverage`, `verify-traceability`, `verify-contracts`, `verify-review-fix [--init]`, `verify-tests [--since 90d] [--limit N]` (replays each paired fix commit's tests on its parent to check they catch the bug they shipped with), `review-precision [--since 30d\|--last N] [--min-precision 0.7]` (per-lens `fix_now / (fix_now + false_positive)` from the triage ledger every passing gate appends to; also on the dashboard Reviews page) |
| **Analysis** | `forecast`, `forecast update`, `roi [--by model\|role\|strategy]`, `effectiveness [--since Nd] [--profile a,b] [--compare a,b]`, `metrics`, `decisions`, `summarize` |
| **Export** | `export --format md/csv/jira/confluence`, `import` |
| **Release** | `release detect`, `release squash`, `release bump`, `release commit`, `release test`, `release trace`, `release diff-report` |
| **Settings** | `mode developer/normal`, `config set/get/show` |

</details>

<a id="worktree-pipeline"></a>
<details>
<summary>Legacy opt-in: worktree pipeline (parallel execution, panel-gated)</summary>

For projects with ≥2 tasks that touch disjoint files (declared via `tasks add --expected-files`), `run --worktrees` runs each task in its own isolated `git-kit` worktree instead of sequentially in the main tree:

```bash
/xm:build run --worktrees --dry-run    # plan only — no git-kit calls, prints the batches + branch names
/xm:build run --worktrees              # acquires worktrees, marks tasks RUNNING
# ... agents implement in their worktree, commit ...
/xm:build worktrees resume             # gate + merge every finished worktree, serialized
```

- **Gate**: before a worktree's branch merges, its patch runs through `gate-panel`, a cross-model (`xm panel`) review — `confirmed`/`unreviewed`/`contested` findings above policy severity block the merge (`NEEDS_FIX`), not just crash the CLI. The default per-task policy blocks **critical/high only**; confirmed medium findings surface as non-blocking `advisory_findings` and are re-blocked at the release-phase review (`gate_policy` phase overlays).
- **Round economics**: a gate fail feeds its findings straight into the worktree's `TASK-CONTEXT.md` (no manual relay), consecutive panel-fail rounds past `gate_max_rounds` (default 2) auto-demote medium to advisory, and an optional `pre_gate` command fail-fasts cheap defects before the expensive panel runs.
- **Serialization**: merges are serialized (one `git-kit worktree finish` at a time) since the target branch is locked during a gate run; task implementation itself still runs in parallel.
- **Batch selection**: `expected_files` overlap decides what can run in parallel; tasks with unknown or overlapping file sets fall back to sequential.
- **Release-time check**: `review-integration --base main --target develop` re-runs the gate against the full accumulated diff before a release, catching cross-task regressions no single-task gate would see. With `gate_phase: release`, per-task merges skip the gate entirely and this integration review becomes the single gate (`worktrees status` shows its pending/stale/pass state).

Config lives under `.xm/config.json`'s `worktree` key (`base`, `branch_prefix`, `max_parallel`, `gate_policy`, `gate_max_rounds`, `pre_gate`); see `x-build/skills/build/references/data-model.md` for the full schema and `docs/worktree-gate-optimization-plan.md` for the gate design.

</details>

---

### Parallel topic PRs — `/xm:batch`

`/xm:batch` delivers several independent features as separate PRs. It groups the features into topics, writes one plan for each topic, and implements the topics in parallel worktrees. Then it opens the PRs, verifies the combined result, and merges the PRs in a fixed order.

Run it without arguments to start a new batch or to resume an active batch. The skill asks the user at four points only:

1. Before the plan agents start: the topic set and the base branch.
2. Before the implementation agents start: the plan approval.
3. Before the push: the PR creation.
4. Before the merge: the merge order.

```bash
/xm:batch                         # start a new batch, or resume an active batch
/xm:batch login API, search page  # use this text as the feature list
/xm:batch 20261001-auth-search    # resume this batch
xm batch list --json              # stored batches, newest first
xm batch candidates --json        # executable plans that no batch uses yet
xm batch status <id> --json       # topics, waves, seal, integration, and merge state
```

**Topic sources.** List the features, or select saved executable plans from `.xm/plan/`. A plan that a batch already uses does not appear again.

**Limits.** Topics must not depend on each other. If feature B needs feature A, put both features in one topic, or move B to the next batch. Each topic agent runs its tasks in sequence. A topic PR can contain only the files that its plan names. `collect` and `publish` reject any other committed file.

---

### x-op

18 multi-agent strategies — 17 orchestration patterns plus `direct`, the single-agent baseline the rest have to beat. Each one self-scores its output and can delegate verification to x-eval.

```bash
/xm:op refine "Payment API design" --rounds 4 --verify
/xm:op tournament "Best approach" --agents 6 --bracket double
/xm:op debate "REST vs GraphQL"
/xm:op investigate "Redis vs Memcached" --depth deep
/xm:op compose "brainstorm | tournament | refine" --topic "v2 plan"
```

| Category | Strategies |
|----------|-----------|
| **Collaboration** | refine, brainstorm, socratic |
| **Competition** | tournament, debate, council |
| **Pipeline** | chain, distribute, scaffold, compose, decompose |
| **Analysis** | review, red-team, persona, hypothesis, investigate |
| **Meta** | monitor |
| **Baseline** | direct |

**Quality features:**
- **Confidence Gate**: Pre-execution 4-question checklist — blocks underspecified tasks before wasting agent tokens
- **Self-Score + 4Q Check**: Every strategy auto-scores (1-10) then verifies evidence, requirements, assumptions, consistency
- **--verify**: Delegates quality verification to x-eval using the strategy's default rubric
- **Result Persistence**: Strategy results saved to `.xm/op/` — viewable in x-dashboard
- **Compose presets**: `--preset analysis-deep`, `--preset security-audit`, `--preset consensus`
- **Output Quality Contract**: Evidence-based, falsifiable, dimension-tagged arguments with per-category Dimension Anchors

<details>
<summary>All 18 strategies</summary>

| Strategy | Pattern | Best for |
|----------|---------|----------|
| **direct** | One agent, one call, no orchestration | A bounded task with one acceptable answer; the baseline others must beat |
| **refine** | Diverge → converge → verify | Iterating on a design |
| **tournament** | Compete → seed → bracket → winner | Picking the best solution |
| **chain** | A → B → C with conditional branching | Multi-step analysis |
| **review** | Parallel multi-perspective (dynamic scaling) | Code review |
| **debate** | Pro vs Con + Judge → verdict | Trade-off decisions |
| **red-team** | Attack → defend → re-attack | Security hardening |
| **brainstorm** | Free ideation → cluster → vote | Feature exploration |
| **distribute** | Split → parallel → merge | Large parallel tasks |
| **council** | Weighted deliberation → consensus | Multi-stakeholder decisions |
| **socratic** | Question-driven deep inquiry | Challenging assumptions |
| **persona** | Multi-role perspective analysis | Requirements from all angles |
| **scaffold** | Design → dispatch → integrate | Top-down implementation |
| **compose** | Strategy piping (A \| B \| C) | Complex workflows |
| **decompose** | Recursive split → leaf parallel → assemble | Large implementations |
| **hypothesis** | Generate → falsify → adopt | Bug diagnosis, root cause |
| **investigate** | Multi-angle → cross-validate → gap analysis | Unknown exploration |
| **monitor** | Observe → analyze → auto-dispatch | Change surveillance |

</details>

<details>
<summary>Which strategy should I use?</summary>

| Situation | Strategy | Why |
|-----------|----------|-----|
| Iterate on a design | `refine` | Diverge → converge → verify |
| Pick the best solution | `tournament` | Compete → anonymous vote |
| Code review | `review` | Multi-perspective parallel review |
| REST vs GraphQL tradeoff | `debate` | Pro/con + judge verdict |
| Find a bug's root cause | `hypothesis` | Generate → falsify → adopt |
| Large feature implementation | `decompose` | Recursive split → parallel → merge |
| Security hardening | `red-team` | Attack → defend → report |
| Feature brainstorming | `brainstorm` | Free ideation → cluster → vote |
| Unknown territory exploration | `investigate` | Multi-angle → gap analysis |

Not sure? Run `/xm:op list` to see all strategies with descriptions.

</details>

<details>
<summary>Options</summary>

```
--rounds N              Round count (default 4)
--preset quick|thorough|deep|analysis-deep|security-audit|consensus
--agents N              Number of agents (default: agent_max_count)
--model sonnet|opus     Agent model
--target <file>         Review/red-team/monitor target
--depth shallow|deep|exhaustive   Investigation depth
--verify                Delegate quality validation to x-eval
--threshold N           Quality threshold (default 7)
--vote                  Enable voting (brainstorm)
--dry-run               Show execution plan only
--resume                Resume from checkpoint
--explain               Include decision trace
--pipe <strategy>       Chain strategies (compose)
```

</details>

---

### x-review

Use `xm review prepare target.patch --review-plan-file plan.json --json` to supply a functional review plan.
The `run` command accepts the same option.

The plan contains `schema_version: 1`, the `target_hash`, a `summary`, and `groups` with `id`, `summary`, and `files`.
Assign each changed file to exactly one group, with at most 12 groups.

Each group stays intact regardless of the file budget.
The command rejects invalid plans, stale hashes, and groups that exceed the token budget.
The manifest binds the plan hash, and each review prompt includes the shared context.

Multi-perspective code review that reasons about each finding instead of pattern-matching it against a checklist.

Large reviews no longer stop at an arbitrary line count. The planner budgets the frozen target by estimated tokens and file dispersion, splits by file, hunk, then line range, and requires every selected profile × chunk report. Validation recomputes the top-level frozen-target hash and every chunk hash, rejects unsafe chunk paths, and fails closed on missing reports or incomplete file coverage.

```bash
/xm:review diff                     # Review last commit
/xm:review diff HEAD~3              # Review last 3 commits
/xm:review pr 142                   # Review GitHub PR
/xm:review file src/auth.ts         # Review specific file
/xm:review diff --specialists       # Enhance lenses with domain specialist agents
```

| Feature | Description |
|---------|-------------|
| **7 default lenses** | security, logic, perf, errors, tests, architecture, docs (+migrations at `--agents 8`; silent-failures / type-design / comments-stale are opt-in via `--lenses`) |
| **--specialists** | Injects matching specialist agent rules (security-agent, performance-agent, qa-agent, etc.) as lens preambles for deeper domain expertise |
| **Judgment framework** | Each lens has principles, judgment criteria, severity calibration, ignore conditions |
| **Why-line requirement** | Every finding must cite which severity criterion applies — no vague reports |
| **Challenge stage** | Leader validates each finding's severity before final report |
| **Consensus elevation** | 2+ agents on the same issue → one level + `[consensus]` tag; Critical requires an original High, so agreement alone cannot turn a Low into a Block |
| **Recall Boost** | After severity filtering, second pass scans 6 categories (stubs, contradictions, cross-refs, silent behavior changes, missing error paths, off-by-one) as `[Observation]` tags |
| **--thorough** | Dedicated recall agent with fresh context, 10 observations max, aggressive auto-promotion |
| **Severity disambiguation** | Architecture lens: "this diff introduced it" → Medium vs "follows existing convention" → Low |
| **Verdict** | LGTM (0 Critical, 0 High, Medium ≤ 3) / Request Changes (High 1-2 or Medium > 3) / Block (1+ Critical or High > 2) |
| **Per-task budget** | Each worktree task holds `full=1, fix=1, delta=1`. More work needs `--exception KIND --approved-by USER --reason TEXT`, and a task allows **one** exception in total — past that, stop and hand the review back. |
| **Verified resolution** | `--reverify ID --outcome resolved` also requires `--command "<check>"`. The gate runs it, stores the exit code, and refuses `resolved` on a non-zero exit, a timeout, or a check that rewrites the bytes it is checking. `persistent` and `regression` need no command. |
| **Named waivers** | `accept_risk` and `false_positive` on a Critical or High finding need `approved_by` as well as evidence. A waiver closes a finding with nobody fixing it, so it carries a name. Medium waivers need evidence only. |
| **Task identity** | `--task-id` is a free string, but a task that already spent its full review on the same bytes refuses a new id. Continue that task with a delta, or approve another full with `--exception full`. |
| **Invariant gate** | Check declared project invariants and mutations on frozen inputs before dispatch. A failed gate stops reviewer dispatch. Generic mutation survivors remain advisory. |
| **Terminal receipts** | Every run ends with a validated receipt. A run without one blocks new reviews until you resume or close it. |

**Review principles:** Context determines severity · No evidence = no finding · No fix direction = no finding · When in doubt, downgrade

**Upgrade from 2.10.x:** A run created before this version holds no budget record. Link it first, then close it. Association does not spend the budget.

```bash
xm review associate <run-id> --task-id <id> --reason "pre-budget run"
xm review close <run-id> --reason "old run is no longer needed"
```

---

### Landing a PR — `xm pr land`

`xm pr land` takes one open PR from green checks to a merged base. Without `--yes`, it prints the plan and stops with exit code 2. It merges only with `--yes`.

```bash
xm pr land 42 --dry-run                     # show the checks, the review state, and the merge command
xm pr land 42 --yes                         # merge if every check passed
xm pr land --wait --require-review --yes    # PR of the current branch: wait for checks, require an LGTM review
xm pr land 42 --yes --cleanup               # also remove the worktree of the head branch
xm pr land 42 --wait --require-check reviewer --yes   # merge only after the `reviewer` check passes
xm pr land 42 --wait-required --require-check reviewer --dry-run   # return when `reviewer` has a verdict, without the other checks
```

1. It reads the PR and its checks with `gh`. A failed or pending check blocks the merge. A PR with no checks is blocked unless you pass `--allow-no-checks`. With `--wait`, it polls until the checks finish, the PR closes or becomes a draft, or `--timeout` (default 1800 seconds) ends.
   With `--require-check <name>`, the check row with that exact name on the PR head must pass. You can repeat the flag. A missing required check counts as pending. With `--wait`, the command polls until the check passes or the timeout ends. `--allow-no-checks` does not waive it.
   With `--wait-required`, the command polls only until each required check passes or fails. It does not wait for the other checks. A pending or failed check still blocks the merge.
2. With `--require-review`, it needs a finished `xm review` run with an `LGTM` verdict for the exact head commit. The command does not run the review.
3. It runs `gh pr merge <n> --merge --match-head-commit <head>`. If the head moved after the checks, GitHub refuses the merge.
4. It fast-forwards the worktree that has the base branch checked out with `git-kit pull --strategy ff-only --no-autostash`. With `--cleanup`, it removes the head branch worktree with `git-kit worktree remove`, which refuses a dirty worktree. It removes the worktree only if the PR comes from the same repository and the worktree is at the merged head. If the current checkout is not the PR repository, it skips this step. If the sync or the removal fails, the command exits with code 1.

If the PR is already merged, the command skips the merge. With `--yes`, it then runs step 4. It does not delete the remote branch, fast-forward `main`, or cut a release.

`/xm:land` drives one open PR from opened to merged in the current session. It waits for the verdict of the external reviewer check with `--wait-required`, reads the review, and fixes the items. Then it runs `xm pr land <pr> --wait --require-check reviewer --yes`.

```bash
/xm:land 42 --review reviewer --merge here --check reviewer
```

- `--review reviewer|here|none` sets the review source. The default is `reviewer`, the external review. `here` runs `xm:review` in the session. `none` skips the review gate.
- `--merge here|none` sets the end step. The default is `here`. `none` stops after a clean review.
- `--check <name>` names the required check. The default is `reviewer`.
- `--on-missing stop|here` sets what happens when the check never appears. The default is `stop`. `here` reviews in the session.

The skill pushes at most two fix commits. It always asks you before it accepts a blocking review item.

---

### Picking the next work — `xm next`

`xm next` collects open work and prints the three items closest to done, each with its reason and the next command. It only reads.

```bash
xm next                 # top three
xm next --limit 10      # more items
xm next --json          # candidates, sources, and a batch command as JSON
```

The order is your open PRs in the current repository, then active inbox items, then open later items of every x-build project. A PR with passed checks comes first. A PR whose mergeable state GitHub has not computed yet still counts as ready, because `xm pr land` checks it again. A later item with impact `unknown` or `low` comes before impact `none`. Within one level, the oldest item comes first. If two or more picks are not PRs, the command also prints a `/xm:batch` line for them. `xm:batch` decides whether they are independent. If `gh` fails, the command reports it and lists the other sources.

---

### Extreme goals — `/xm:what-if`

`/xm:what-if` pursues an extreme goal for existing code, such as 100x speed. The `xm what-if` command runs your commands and records each verdict. The model does not judge its own result.

Use `/xm:what-if` without arguments to get at least six challenges to choose from. The old CLI command `xm extreme` remains an alias and can read existing runs.

```bash
/xm:what-if faster the test suite            # default goal: 100x
/xm:what-if smaller 50% src/parser           # default goal: 50% less code
/xm:what-if break config saves               # reproduce races, slow peers, and exhausted resources
/xm:what-if bugs src/parser                  # turn past bug fixes into property tests
/xm:what-if prove "every plan order respects its dependencies"
/xm:what-if find hidden 10x speedups         # candidates with a measured time and a ceiling
/xm:what-if find unwritten rules             # rules that no test enforces, with evidence
xm what-if status                            # attempts or claims with their verdicts
xm what-if recheck                           # after a fix, run the reproduced claims again
```

- The two `find` requests only read the repository and time safe commands. A candidate becomes a run only after you choose it.
- `faster` and `smaller` score one commit at a time. An attempt stays only if the score improves and your check passes. A held-out check then audits the best commit. With `--broken PATCH`, the audit passes only if the check also fails on that deliberately broken version.
- `break`, `bugs`, and `prove` test one claim at a time. A claim without enough evidence stays unconfirmed. `proved` covers only the finite domain that you state.
- After you commit a fix, `xm what-if recheck` repeats the recorded commands of each reproduced `break` claim. It records `fixed`, `still_failing`, or `inconclusive`.

Add `.xm/` to `.gitignore` and work on a dedicated branch or worktree. The commands refuse uncommitted changes.

Use `/xm:what-if-loop` to run one or more challenges without further questions:

```bash
/xm:what-if-loop                             # choose a topic, then one challenge or all of them
/xm:what-if-loop config saves --all          # search once and run every challenge found
/xm:what-if-loop parallel builds --rounds 10 # up to 10 rounds, with a new search when the queue is empty
/xm:what-if-loop --resume                    # continue after an interruption
```

Without a topic, it asks for the topic, searches for challenges, and asks which ones to run. With a topic, it asks for approval once. Each round runs one challenge with a new agent in its own worktree, and the CLI reads the recorded verdict. Confirmed fixes are committed to local branches, and nothing is pushed. The loop stops at the round or time limit, after three rounds in a row without a new defect or improvement, or after two errors in a row. It ends with a report of every round, the branches, and the decisions that it left for you.

### Mutation testing — `/xm:mutate`

A green suite shows that the tests ran. It does not show that the tests detect wrong code. `/xm:mutate` makes small changes to the lines that a branch changed and runs the existing tests again. A **killed** mutant is a change that a test detected. A **survived** mutant is a change that no test detected. That line is a candidate for a new test.

It reads existing tests. It does not write them.

```bash
xm mutate --diff main                        # mutate the lines changed since the merge base with main
xm mutate --diff main --lang rust,go --json  # limit the languages and print the report as JSON
/xm:mutate                                   # diff mode; it asks only for the base
xm build mutate --list --json                # x-build tasks with changed files (read-only)
xm build mutate --project my-app --task t3   # the same check in the worktree of a task
```

xm does not generate mutants. For each language, an external tool parses the code, runs the mutants in a copy of the project, and reports a mutant that does not build as `unviable`:

| Language | Tool | Scope | Install |
|----------|------|-------|---------|
| Rust | [cargo-mutants](https://mutants.rs) | `--in-diff` | `cargo install --locked cargo-mutants` |
| JavaScript / TypeScript | [StrykerJS](https://stryker-mutator.io) | line ranges in `mutate` | `npm install --save-dev @stryker-mutator/core` |
| Go | [gomutants](https://github.com/szhekpisov/gomutants) | `-changed-since` | `go install github.com/szhekpisov/gomutants@latest` |
| Swift | [Muter](https://github.com/muter-mutation-testing/muter) | whole files, then xm keeps changed lines | `brew install muter-mutation-testing/formulae/muter` |

**Change set.** xm takes `git diff` from the merge base to the working tree. The diff includes uncommitted edits to tracked files. It does not include untracked files, so xm names any untracked file a tool would have claimed and reports it under `untracked_files`. Each file goes to the tool for its language, in the nearest directory that has `Cargo.toml`, `package.json`, `go.mod`, or `muter.conf.yml` / `Package.swift`. xm keeps only the mutants that touch a changed line.

**Tools that are not installed.** A missing tool gets the status `unavailable` with an install command. A missing configuration or manifest also gets `unavailable`, and its reason names the file to create, such as `muter.conf.yml`. xm does not substitute a built-in engine. The command exits 1, and the results for the other languages stay valid.

**Tool notes.**
- StrykerJS uses the command runner with the `test` script from `package.json`. The command runner runs the full suite for each mutant, so a large suite will be slow.
- Muter needs `muter.conf.yml`. Run `muter init` in the project root first. Muter builds a copy next to the project (`<root>_mutated`) and writes `muter_logs/` in the project.
- Java, Kotlin, Python, C#, and PHP have no adapter.

**Bounds.** `--timeout-ms` limits the whole run. The default is 30 minutes. Each tool sets the timeout for each mutant from its baseline run. If the suite already fails, cargo-mutants reports `baseline_failed`, while StrykerJS, gomutants and Muter stop before they mutate and the language gets `error` with the tool's output. Neither is a mutation result.

Immutable diff reports use `.xm/review/mutate-diff/<head>-<merge-base>-<run-id>.json`. Immutable task reports use `.xm/review/mutate/<project>/<task>-<run-id>.json`. The previous paths remain latest aliases. Survivors from stable task runs enter the attention queue. A task needs a linked worktree artifact with a recorded `base`, or `--base <ref>`.

Reports bind input hashes, execution plans, tool versions, and an environment digest. The measurement status distinguishes complete, incomplete, failed, and no-target runs. A complete measurement can contain survivors. Unresolved outcomes and omitted targets cause exit code 1. Deleted captured inputs also produce an incomplete measurement because the gate cannot verify absent files.

Use `--test-command 'bun test test/sync.test.mjs'` for an explicit JavaScript test selection. Use `--reuse-report FILE --reuse-sha256 HASH` only for trusted evidence with identical inputs and execution conditions. A mismatch stops the command. Current adapters reject `--max-mutants N` before execution because they cannot enforce the count bound. The sync project gate instead declares exactly seven mutations.

> The check is observational. A survivor is a candidate for inspection, not proof of a missing test, and it does not block a merge.

---

### x-solver

3 strategies for working through a problem. Auto-picks one based on what the problem actually looks like.

```bash
/xm:solver init "Memory leak in React component"
/xm:solver classify          # Auto-recommend strategy
/xm:solver solve             # Execute with agents
```

| Strategy | Pattern | Best for |
|----------|---------|----------|
| **decompose** | Break → solve leaves → merge | Complex multi-faceted problems |
| **iterate** | Diagnose → hypothesis → test → refine | Bugs, debugging, root cause |
| **constrain** | Elicit → candidates → score → select | Design decisions, tradeoffs |

```
REPRODUCE → DIAGNOSE → HYPOTHESIZE → TEST → REFINE → RESOLVE → x-humble
[repro+marker] [state+baseline] [falsifiable] [one var] [switch/revert] [fix+regression proof] [why late?]
```

In the iterate strategy, each hypothesis records its check (`--check`). The `test` phase starts only when every pending hypothesis has a check.

`xm solver verify` requires a regression test for a reproduced or intermittent problem. Pin the test with `xm solver repro verify --regression-cmd "<command>" --regression-marker "<text>"`. The CLI runs the command on the baseline that `repro set` recorded, and then on the current tree. The test must fail with the marker on the baseline and pass on the current tree. If no test can pin the fix, record the reason with `--regression-waiver "<reason>"`.

If `x-build hooks install` added the scope guard, an active iterate problem limits edits. Before `resolve`, only files that you register with `xm solver instrument add <file>` can change. In `resolve`, the files and tests of the Scope Contract can also change. A problem idle for 24 hours does not block edits. The guard does not watch Bash writes.

---

### x-probe

Should you build this? Probe before you commit. Grades every premise on the evidence behind it, runs a pre-mortem, and only returns PROCEED when no fatal assumption is left.

```bash
/xm:probe "Build a payment system"    # Full probe session
/xm:probe grill "<decision>"          # Grill yourself — defend a decision under fire
/xm:probe verdict                      # Show last verdict
/xm:probe list                         # Past probes
```

```
FRAME ──→ PROBE ──→ STRESS ──→ VERDICT
[premises]  [socratic]  [pre-mortem]  [PROCEED/RETHINK/KILL]
                        [inversion]
                        [alternatives]
```

<details>
<summary>Features</summary>

| Feature | Description |
|---------|-------------|
| **6 thinking principles** | Default is NO, kill cheaply, evidence with provenance, pre-mortem, code is expensive, ask don't answer |
| **Premise extraction** | Auto-identifies 3-7 assumptions with evidence grades (assumption/heuristic/data-backed/validated), ordered by fragility then evidence |
| **Socratic probing** | Grade-calibrated questioning — heavy on assumptions, light on validated premises |
| **3-agent stress test** | Pre-mortem (failure scenarios) + inversion (reasons NOT to) + alternatives (without code) |
| **Domain detection** | Auto-classifies idea domain (technology/business/market) for specialized questions |
| **Reclassification triggers** | Grade auto-upgrades/downgrades based on user evidence during probing |
| **Verdict** | PROCEED / RETHINK / KILL with evidence summary — fatal+assumption blocks PROCEED |
| **x-build integration** | PROCEED verdict auto-injects premises, evidence gaps, kill criteria into CONTEXT.md |
| **Verdict schema v2** | Structured JSON with domain, evidence grades, gaps — consumed by x-solver/x-humble/xm:memory |
| **x-build link** | PROCEED auto-injects validated premises into CONTEXT.md |
| **x-humble link** | KILL triggers retrospective on why the idea reached probe stage |

</details>

---

### x-eval

Score outputs against rubrics, benchmark strategies head-to-head, and measure how quality moves between commits.

```bash
/xm:eval score output.md --rubric code-quality     # Judge panel scoring
/xm:eval score output.md --rubric code-quality \
  --assert "handles empty input" \
  --assert "no global state"               # + binary outcome assertions (HARD FAIL gate)
/xm:eval compare old.md new.md --judges 5          # A/B comparison
/xm:eval bench "Find bugs" --strategies "refine,debate,tournament" --trials 5
                                                  # pass@k/pass^k reliability metrics
/xm:eval diff --from abc1234 --quality              # Change measurement
/xm:eval diff --baseline v1.5.0                     # Regression check vs pinned tag
/xm:eval consistency x-review                       # Test specific plugin consistency
/xm:eval report --sample-transcript 2              # Dump judge rationales to audit scores
/xm:eval calibrate --rubric code-quality            # Human-vs-judge bias check
```

**Executable half (`xm eval`).** Anything a command can settle is asserted by running it, not by asking a judge; the case set turns one-off benchmarks into a regression suite with a single-agent control.

```bash
xm eval assert --cmd 'tests=bun test test/auth.test.mjs' --grep 'no-eval=!eval\(:src/auth.ts'
                                                  # Shell-free, exit 1 on HARD_FAIL; feeds score --assert-cmd
xm eval case add --prompt-file task.md --rubric general --tag op --risk high
                                                  # Promote a real failure into .xm/eval/cases (idempotent)
xm eval bench plan --set op --strategies "refine,debate"   # jobs = cases × arms × trials; `direct` control on by default
xm eval bench record --run <id> --job <job> --score-file metrics.json --run-assertions
xm eval bench finish --run <id> --baseline latest # pass@k / pass^k / σ / Δ vs direct, then the regression gate (exit 3)
```

<details>
<summary>Commands & rubrics</summary>

| Command | What it does |
|---------|-------------|
| **score** | N judges score content against rubric (1-10, weighted avg, consensus σ); `--assert` adds binary HARD FAIL gates; judges may return `N/A` for inapplicable criteria (weight renormalized) |
| **compare** | A/B comparison with position bias mitigation |
| **bench** | strategies × models × trials with `pass@k`/`pass^k` reliability metrics, σ-aware recommendation, broken-task warning, and Score/$ optimization |
| **diff** | Git-based change analysis + optional before/after quality comparison; `--baseline <tag>` flags regressions (delta ≤ -0.5 → ⛔) for CI gates |
| **consistency** | Measure plugin output consistency across repeated runs |
| **rubric** | Create/list custom evaluation rubrics |
| **report** | Aggregated evaluation history |
| **calibrate** | Human-vs-judge calibration loop: surfaces per-criterion bias (inflate/deflate); systematic bias ≥ 1.0 triggers explicit guidance; gates automated judge use when |Δ| ≥ 1.5 on high-weight criteria |

**Built-in rubrics:** `code-quality`, `review-quality`, `plan-quality`, `general` — each declares a `pass_threshold` (7.0–8.0) used by `bench` to compute pass@k / pass^k. Custom rubrics may override via the `pass_threshold` field.

**Audit trail:** `score` and `bench` preserve per-judge rationales in `.xm/eval/results/`; read them via `report --sample-transcript N` to verify scores aren't just aggregate vibes.

**Domain presets:** `api-design`, `frontend-design`, `data-pipeline`, `security-audit`, `architecture-review`

**Bias-aware judging:** High-confidence x-humble lessons (confirmed 3+) surfaced as optional judge context

</details>

---

### x-humble

Learn from failures together. The retrospective process is the point — not the list of rules left at the end.

```bash
/xm:humble reflect              # Full session retrospective
/xm:humble review "why scaffold?"  # Deep-dive on specific decision
/xm:humble lessons              # View accumulated lessons
/xm:humble apply L3             # Apply lesson to CLAUDE.md
```

```
CHECK-IN ──→ RECALL ──→ IDENTIFY ──→ ANALYZE ──→ ALTERNATIVE ──→ COMMIT
[accountability]  [summary]  [failures]   [root cause]  [steelman]    [KEEP/STOP/START]
```

<details>
<summary>Features</summary>

| Feature | Description |
|---------|-------------|
| **Phase 0 Check-In** | Verify previous COMMIT items before new retrospective |
| **Root cause analysis** | Why it happened · Why it was discovered late · What process should change |
| **Bias analysis** | 7 cognitive biases detected (anchoring, confirmation, sunk cost, ...) |
| **Cross-session patterns** | Recurring bias tags surfaced automatically |
| **Steelman Protocol** | User proposes alternative first, agent strengthens it |
| **Comfortable Challenger** | Agent challenges self-rationalization directly |
| **KEEP/STOP/START** | Lessons stored, optionally applied to CLAUDE.md |
| **x-solver link** | After problem solving, auto-suggests retrospective for non-trivial problems |
| **Action Quality Contract** | Every action must be verifiable, scoped, and traced to root cause. Action Type Taxonomy: PROCESS, PROMPT, CONTEXT, TOOL, CALIBRATION |

</details>

---

### x-dashboard

Web dashboard for `.xm/` project state. Browse builds, probes, solvers, **reviews, evals, humble lessons**, traces, memory, and costs in one view. No build chain to set up.

> **Schema-driven Config editor** — the Config tab renders every key in the `config-schema` registry (65 entries) as a typed form: enum dropdowns, tri-state toggles for nullable booleans, a severity grid for `worktree.gate_policy`, defaults highlighted with one-click reset. Three tiers (global / project / **build-local**), the same deep-merge write semantics as the CLI wizard (`setNestedKey` shared), optimistic `If-Match` conflict detection, and hard-violation blocking (422) — add a key to the registry and it appears in the form with zero UI changes.

<p align="center">
  <img src="docs/images/dashboard.png" alt="x-dashboard" width="800" />
</p>

```bash
bun x-dashboard/lib/x-dashboard-server.mjs              # Start (standalone)
bun x-dashboard/lib/x-dashboard-server.mjs --stop       # Stop
/xm:dashboard                                       # Start from Claude Code
```

```
Browser ──→ Bun HTTP :19841 ──→ .xm/ (read-only)
  │
  ├── Home (summary + cost widget)
  ├── Builds (projects list + detail + tasks + context docs + PRD)
  ├── PRD (PRDs + x-plan sessions + task progress)
  ├── Probes (history + detail + diff between two verdicts)
  ├── Solvers (list + detail with phase data)
  ├── Traces (timeline + token/cost per span)
  ├── Memory (decisions with search/filter)
  └── Config
```

<details>
<summary>Features</summary>

| Feature | Description |
|---------|-------------|
| **Multi-root workspaces** | `--scan ~/work` or `scan_roots` in `~/.xm/config.json` — view all projects across directories |
| **x-plan sessions** | The PRD tab lists `.xm/plan` sessions next to PRDs. A `plan draft` badge marks a plan that x-build cannot import. `N/M verified` and a checklist show the `xm build progress` state |
| **Probe verdict diff** | Side-by-side comparison of two probe runs with premises change highlighting |
| **Cost/token dashboard** | Aggregate cost by model (haiku/sonnet/opus) and date from x-trace data |
| **Brutalism UI** | Hard shadows, monospace accents, dark/light toggle |
| **Search** | Cross-data search across projects, tasks, probes, solvers, context docs |
| **Export** | Download project/probe/solver detail as markdown |
| **Auto-refresh** | 3-second polling with ETag/304 — no scroll/focus reset |
| **Accessibility** | Skip-link, ARIA labels, keyboard navigation, focus indicators |
| **Zero dependencies** | Vanilla HTML/JS/CSS, Bun HTTP server, no npm packages |
| **Session handoff card** | Full handoff display — commits, decisions, quality scores, test status, blockers, stashes (collapsible) |
| **Multi-root session state** | Fetches handoff from all workspaces in parallel, shows most recent |

</details>

---

### x-agent

Agent primitives and autonomous behaviors on top of Claude Code's native Agent tool. Use primitives when you want to control the steps; switch to autonomous behaviors when you'd rather let agents find the path themselves (stigmergy via a shared board).

```bash
# Primitives
/xm:agent fan-out "Find bugs in this code" --agents 5
/xm:agent delegate security "Review src/auth.ts"
/xm:agent broadcast "Review this PR" --roles "security,perf,logic"

# Autonomous behaviors
/xm:agent research "Redis pub/sub limits" --budget 5
/xm:agent solve "CI-only test failure in auth" --agents 3
/xm:agent consensus "JWT vs Session for auth" --agents 4
/xm:agent swarm "Increase test coverage to 80%" --agents 5

# Team
/xm:agent team create eng --template engineering
/xm:agent team assign eng "Build payment system"

# Flow (Workflow backend — max parallelism)
/xm:agent flow "Analyze refactor impact across the token-capture path" --agents 6
/xm:agent flow --op review --target HEAD
```

| Layer | Commands | What it does |
|-------|----------|-------------|
| **Primitives** | fan-out, delegate, broadcast | Direct agent control — parallel, specialized, or role-based |
| **Autonomous** | research, solve, consensus, swarm | Goal-driven — agents explore, adapt, and converge on their own |
| **Team** | team create/assign/status | Hierarchical: Team Leader (opus) → Members |
| **Flow** | flow "&lt;goal&gt;" [--op] | Deterministic **Workflow tool** backend — decompose → topo-batch fan-out (queued, up to 1000 agents) → schema-forced merge, background + resume |
| **Presets** | 15 role presets | Cross-cutting roles injected into all layers |

**Key distinction**: x-op = conductor with a score (leader controls every phase). x-agent = jazz band (agents listen to each other and adapt).

**Autonomous options**: `--budget N` (max rounds), `--depth shallow|deep|exhaustive`, `--focus <hint>`, `--web` (allow web search).

**Flow vs primitives**: `flow` runs fan-out through the Workflow tool instead of manual Agent-tool calls — it queues past the per-message limit, forces JSON-schema-merged output, and respects dependency levels, all in a background run. Use it for unattended diverge→merge; it does **not** replace x-op strategies that gate on user confirmation mid-run.

Model auto-routing: `architect` → opus, `executor` → sonnet, `scanner` → haiku. Override with `--model`.

---

### x-trace

See what your agents actually did. Walk the timeline, check the cost, and prepare an auditable replay artifact. The replay command does not invoke an agent.

```bash
xm trace list                   # Recent trace sessions: skill, status, agents, duration
xm trace show <session-id>      # One session with every recorded agent_step
/xm:trace cost                  # Token/cost breakdown per agent
/xm:trace replay <id> --span <span-id>  # Prepare a replay manifest and snapshot
/xm:trace diff <id1> <id2>      # Compare two execution runs
```

**Activity ledger (terminal CLI).** Beyond per-session traces, x-trace keeps a cross-tool "last activity" pointer in `.xm/last.json`: which of review / build / panel / op / eval / ship last ran, on which commit, and how far `HEAD` has moved since. The `xm` dispatcher records an entry after every mutating command automatically; tools like x-review also record explicitly.

```bash
xm last                                    # Last activity per tool (ref, status, age)
xm last review --json                      # One tool's record as JSON
xm status                                  # Commits on HEAD since each tool last acted
xm trace record review --ref HEAD --status done   # Record an activity pointer
xm trace since <ref>                       # Tools + trace sessions active since <ref>
xm trace doctor --rebuild                  # Rebuild last.json from git-bearing traces
xm trace drift --window 7d --baseline 28d  # p50 latency/tokens, error rate, judged quality, review precision, est. cost
                                           # per key, recent window vs the period before; --fail-on-flag for CI
```

Coverage is best-effort: only activity that flows through the `xm` dispatcher or an explicit `xm trace record` is logged. A tool run by calling its `node …-cli.mjs` file directly, or an LLM-only skill that never touches the CLI, leaves no ledger entry.

---

### x-memory

Persist decisions and patterns across sessions. Auto-inject relevant context on start.

```bash
/xm:memory save --type decision "Redis for caching — ACID not required, read-heavy"
/xm:memory save --type failure "Auth middleware order matters — apply before rate limiter"
/xm:memory list                 # List all memories (--type, --tag filters)
/xm:memory show mem-001         # Show full memory content
/xm:memory recall "auth"        # Search past decisions and patterns
/xm:memory forget mem-003       # Delete a memory
/xm:memory inject               # Auto-inject relevant memories into current context
/xm:memory export --format json # Export memories to JSON or Markdown
/xm:memory import backup.json   # Import memories with dedup
/xm:memory stats                # Show memory statistics by type
```

| Type | Purpose | Auto-injected |
|------|---------|--------------|
| **decision** | Architecture/tech choices with rationale | On related file changes |
| **failure** | Past mistakes with lessons | On similar patterns |
| **pattern** | Reusable solutions | On matching context |

---

### x-sync

Synchronize `.xm/` project data across multiple machines via a central API server.

#### Server Deployment

**Option A: Docker (recommended for remote)**
```bash
# One-line deploy
XM_SYNC_API_KEY=secret docker compose -f x-sync/docker-compose.yml up -d

# Or pull from GHCR
docker run -d -p 19842:19842 -e XM_SYNC_API_KEY=secret \
  -v x-sync-data:/root/.xm/sync jinwoo/xm:sync:latest
```

**Option B: Standalone install**
```bash
# Install to ~/.local/bin/x-sync-server
curl -fsSL https://raw.githubusercontent.com/x-mesh/xm/main/x-sync/install.sh | bash -s server

# Run
XM_SYNC_API_KEY=secret x-sync-server --port 19842
```

#### Client Setup

```bash
# Install CLI
curl -fsSL https://raw.githubusercontent.com/x-mesh/xm/main/x-sync/install.sh | bash -s client

# Configure
x-sync setup

# Use
x-sync push       # push current project's .xm/ to server (cwd-based)
x-sync pull       # pull current project's data
x-sync push-all   # push every .xm/ project under ~/work (use --root to override)
x-sync pull-all   # pull every .xm/ project under ~/work
x-sync status     # show config, current cwd projectId, last pull/push
x-sync push --if-configured   # exit 2 when sync is not set up (pull accepts it too)
x-sync push --handoff-only    # push only .xm/build/SESSION-STATE.json; delete nothing remotely
```

`handoff` is cross-machine aware: `push` sends the canonical
`SESSION-STATE.json`/`HANDOFF.md`, and `pull` promotes the newest valid remote
handoff to the canonical local path using `handoff_generation` with a
`saved_at` fallback. Ordinary `.xm` conflicts remain machine-namespaced.

`/xm:handoff` pushes the session state after it saves it. `/xm:handon` pulls
before it restores, so a second machine can restore the session. From the CLI,
run `xm build handoff --full --sync` and `xm build handon --sync`. Each command
prints one `🔄 sync:` line. A sync failure does not fail the handoff.

The sync project id depends on the location of `.xm`. If `.xm` is at the git
root, x-sync uses the mem-mesh project id (`.mem-mesh/project-id` or
`git config mem-mesh.project-id`). Thus checkouts with different folder names
share one project. A nested `.xm` uses its folder name. x-sync ignores
`MEM_MESH_PROJECT_ID`.

Or use directly in Claude Code: `/xm:sync push`, `/xm:sync pull`, `/xm:sync setup`

| Feature | Detail |
|---------|--------|
| **Push** | SHA-256 hash dedup, batch POST |
| **Pull** | Cursor-based incremental, skip own machine, newest-handoff promotion |
| **Auth** | API key (`X-Api-Key` header) |
| **Storage** | SQLite WAL on server |
| **Offline** | SessionEnd hook queues to `.sync-queue/`, drains on next push |
| **Machine ID** | Auto-generated from hostname, stored in `~/.xm/sync.json` |

---

### x-ship

Release automation: squash WIP commits, bump the version, push. Works on xm marketplace plugins and on standalone projects (Node.js, Rust, Python, Go).

```bash
/xm:ship                # Interactive: test → review → release
/xm:ship auto           # Squash + bump + push, no gates
/xm:ship status         # Show commits since last release
/xm:ship patch          # Explicit patch bump
```

| Feature | Description |
|---------|-------------|
| **Release CLI** | 7 subcommands: `detect`, `diff-report`, `squash`, `bump`, `test`, `commit`, `trace` |
| **Tag releases** | `release commit --tag v1.2.0 --push` creates an annotated tag and pushes it with `--follow-tags`. A project whose CI triggers on `push: tags` is not released until the tag is pushed — a branch push alone fires nothing. An existing tag is never moved |
| **WIP squash** | Squashes WIP commits (`wip:`, `fixup!`, `tmp`). Atomic conventional commits are **kept** — a clean history is the output of careful work, and you cannot un-squash after a push |
| **Quality gates** | Optional test + review gates before release |
| **Standalone support** | Auto-detects package.json, Cargo.toml, pyproject.toml, go.mod. No version file → the git tag *is* the version |
| **Release metrics** | Records version, bump type, test/review results to `.xm/traces/` |
| **Diff-based analysis** | Per-commit diff report for intelligent squash grouping |
| **Release documents** | `/xm:write` writes the commit message, the `CHANGELOG.md` entry, and the release notes from one evidence pass |
| **GitHub release** | After the tag push, ship runs `gh release create --verify-tag`. It does this only if the repository already has GitHub releases |

---

### xm:write

`/xm:write` audits, creates, and improves repository READMEs from current code and writes the documents that a change leaves behind. It also removes generic, repetitive prose from the README passages it writes or revises. Factual claims must come from repository or session evidence.

```bash
/xm:write readme audit   # Check README structure, first-run path, and factual claims
/xm:write readme improve # Revise the README and report verification
/xm:write readme create  # Create a README from repository evidence
/xm:write pr            # Write a PR from the branch diff, then open it with gh
/xm:write pr 42         # Rewrite the body of PR #42
/xm:write issue "..."   # Write a bug or feature issue, then file it with gh
/xm:write release       # Release notes (text only)
/xm:write changelog     # CHANGELOG.md entries (text only)
```

For `pr` and `issue`, the skill shows the final text and asks one time. If you type a request to open a new PR from a branch that is not on the remote yet, the skill shows the text and does not ask. Then it runs `gh` and reads the saved text back from GitHub. The `release`, `changelog`, and `commit` modes return text only, because `/xm:ship` owns the commit, the tag, and the release.

The skill uses the GitHub PR or issue template of the repository. If the repository has no template, it uses the default template of the organization or account. If neither exists, it uses the x-kit formats.

The document language follows the repository, not the chat language. If you name a language, the skill uses that language. The verification section lists only commands that ran in the session and the CI checks of the PR.

### xm:writing-muse

`/xm:writing-muse` helps you write a piece in your own words. The model asks questions, proposes structures, and reads your draft as a first reader. It does not write the body. Use it for design documents, proposals, and posts that carry your own argument. Use `/xm:write` when the model must write the text.

```bash
/xm:writing-muse                 # Start: say what you want to write
/xm:writing-muse shape           # Propose 3-4 structures after you write your outline
/xm:writing-muse read draft.md   # A fresh agent reads the draft as a first reader
/xm:writing-muse trim draft.md   # Mark hedges, empty intensifiers, and announcing sentences
/xm:writing-muse vary "<passage>" # Five variations of one passage you choose
```

The first reader is a new agent. Its prompt holds only the draft and a short reader description. The skill then shows the claim that the reader understood next to the claim that you meant. The skill reads your draft file and never changes it. If you ask it to write the piece, it does not. It tells you to ask without `/xm:writing-muse`, or asks who the reader is so that you can write the piece yourself. The method comes from [The Slop Machine Is a Great Editor](https://felixrieseberg.com/the-slop-machine-is-a-great-editor).

---

### x-humanize

Detect AI-writing patterns and rewrite generated text into natural human prose. Catalog draws from Wikipedia's "Signs of AI writing" (English) and observed Korean AI-slop conventions.

```bash
/xm:humanize audit <text>          # Report AI patterns only, no rewrite
/xm:humanize light <text>          # Minimal edits, preserve original structure
/xm:humanize <text>                # Default: medium intensity rewrite
/xm:humanize strong <text>         # Rebuild prose aggressively, preserve facts
/xm:humanize ui <strings>          # Korean or English UI and CLI strings — meaning check, then form; JSON array in and out
/xm:humanize ui <screen or file>   # The same check for a screen in the codebase — all strings, one name per concept, a report before any edit
/xm:humanize ui glossary [path]    # Draft .xm/ui-glossary.json from the strings the app shows — unconfirmed entries, written after approval
/xm:humanize voice <file> <text>   # Match voice of sample file
/xm:humanize --lang ko <text>      # Force Korean output
```

| Feature | Description |
|---------|-------------|
| **Pattern catalog** | Korean (KO-1 ~ KO-41) + English (EN-1 ~ EN-22), each tagged with severity (High/Medium/Low). Korean covers translation-ese, mechanical parallelism, hedging tics, formal-tone overuse, emoji bullets, etc. |
| **Genre-aware filter** | Six genres (column / report / blog / formal / marketing / README) drop findings the genre legitimately uses — `격식체` in formal docs, `1) 2) 3)` in technical docs, em-dashes in essays. Threshold knobs (KO-26 권고형 결말 5→8 in formal, KO-39 따옴표 5→8 in marketing). |
| **Change-rate guardrails** | < 30% proceed · 30–50% warn and re-verify fact inventory · > 50% hard stop, refuse to output. Length-aware: short inputs use absolute change-count thresholds (5 / 10) instead of percentages. |
| **Auto-downshift** | When KO-26 (권고형 결말) ≥ 5 hits and KO-31 (단문 일변도) 5+ consecutive both fire, force `light` intensity even if the user asked for `medium` or `strong` — prevents the change-rate budget from blowing up on a single paragraph. |
| **Fact inventory** | Named entities, metrics, dates, citations recorded before rewrite. The rewrite must restore any dropped fact and never fabricate one. Vague claims stay vague rather than become specific. |
| **Voice calibration** | Voice sample overrides genre rules — match the user's sentence-length distribution, vocabulary level, and transition habits. Avoids "clean but soulless" output. |
| **Field terms** | Network, database, and other engineering terms keep the form the field writes. A word-by-word translation such as `창 배율` for window scale is an edit (S1-11, KO-41), and so is a transliteration of a term the field writes in Korean. Set `"$audience": "expert"` in `.xm/ui-glossary.json` to keep the field's own vocabulary in `ui` mode, and list `avoid` words per term. |
| **Anti-AI audit pass** | Required Step 5 — internally asks "what still makes this obviously AI-generated?" and revises once more. Catches leftover em-dashes, sycophantic openers, trailing chatbot disclaimers. |

**Principles:** Meaning preserved 100% · Span-grounded edits only (no fix direction = no finding) · Genre kept (column ↛ essay) · Over-polish refused (>50% change rate)

---

### x-recall

Cross-session artifact index. Every xm tool persists its output under `.xm/`; `x-recall` is the one place to **find and read** those artifacts across sessions and tools.

Because the CLI reads `.xm/` directly, it is tool-neutral — a later **Codex** or **Cursor** session in the same repo runs `xm recall …` in plain bash to pick up what a Claude session produced.

```bash
xm recall list --type review --since 7d   # browse, newest first
xm recall list --repo headroom --type plan # read a registered repository
xm recall show review --last              # read the latest code review
xm recall search "sql injection"          # full-text + metadata search
xm recall handoff-md                      # (re)write rich tool-neutral .xm/build/HANDOFF.summary.md
```

Artifact types: `review op plan eval probe humble solver research prd handoff`. Host-variant copies are deduplicated to one canonical entry. A handoff keeps `.xm/build/SESSION-STATE.json` as the atomic canonical state and emits `.xm/build/HANDOFF.md` as a stable tool-neutral pointer to it. Run `xm recall handoff-md` to materialize `.xm/build/HANDOFF.summary.md` without the handoff skill.

---

### x-panel

Cross-model review panel. Runs multiple model CLIs (claude/codex/agy/cursor) on the same target and synthesizes a verdict that separates **consensus** (N/M agreement — confidence) from **diversity** (what only one model caught). Default is 1 round (independent, no cross-talk); `--rounds 2` makes it adversarial — each model refutes the others' findings before the final verdict. The orchestrator is a tool-neutral CLI, so the leader isn't a fixed model.

```bash
/xm:panel                        # interactive (Claude Code skill): pick models, then review
xm panel                         # CLI: review current git diff with your default models
xm panel ./file --full           # all installed model CLIs
xm panel --models codex:gpt-5.2,cursor:gpt-5.3-codex,claude:opus
xm panel --models kiro:glm-4.6:high,codex:gpt-5.2:xhigh   # per-model reasoning effort — name:model:effort
xm panel models                  # interactive model picker (provider → model); `<vendor>` = its live catalog; `--all` dumps all
xm panel --stream                # live: per-model tokens, cost, and streaming text
xm panel --rounds 2              # 2 rounds: adds round-2 refutation (default 1: independent consensus only, no refutation)
xm panel setup --models codex,agy --global   # save defaults
xm panel doctor                  # readiness: each provider installed + authed (no model call)
xm panel preflight               # live check: probe each configured model (cursor:kimi, kiro:glm…) before a run
xm panel watch --lines 4            # live board alias: per-agent state + interpreted output tail
xm panel status --watch --lines 4   # equivalent long form
                                    # (findings/verdicts summarized per line, prompt echo hidden)
xm panel status <run> --logs        # stream the RAW event log (events.jsonl): last N (--lines, default 200),
                                    # or tail -f with --watch. Unlike the interpreted board, nothing is summarized
xm panel gate <run> [--policy '{…}']  # turn a run's verdict into a merge-gate EXIT CODE (0 pass / 1 block / 2 error) — for CI
xm panel stats [--roi]              # per-vendor survival rate, catches, and (with real cost) $/catch across every run
xm panel review <target> --grounded # round-2 refuters that can read the repo (codex today) OPEN each cited file and verify the finding
xm panel followup <run>             # debate round: resume each author's session, HOLD/CONCEDE/REVISE the findings an opponent refuted
```

Per-model selection via `--models name:model[:effort]`. The optional `:effort` sets reasoning depth per model — codex `minimal|low|medium|high|xhigh` (→ `model_reasoning_effort`) and kiro `low|medium|high|xhigh|max` (→ `--effort`); the sets differ by vendor, and an unknown level warns and is dropped rather than blocking the run. Bare `xm panel models` is a two-step provider→model picker (`--json` for structured rows; live-catalog vendors agy/cursor/kiro vs fixed-ID claude/codex); named `presets`, parallel calls, and results land under `.xm/panel/` (queryable with `xm recall`). Each vendor is blind in a different place, which is the whole reason more than one gets asked.

The panel captures measured usage when a provider exposes it — Claude via `--output-format stream-json` by default, codex via its `exec --json` event stream, and kiro credits from stderr. Other provider runs can have no usage data; do not interpret missing values as zero cost. Each finished run appends a per-model row to a **disagreement ledger** (`.xm/panel/history.jsonl`); `xm panel stats [--roi]` aggregates it into per-vendor survival rate (confirmed/raised) and cost per confirmed catch — a per-repo data moat a stateless API council can't accumulate. Claude reports thinking, tool activity, and response progress by default; completed watch rows explicitly show completion and duration. `--no-stream` selects final-output mode. `--stream` also enables token-by-token live text for cursor (`--partial`, on by default; auto-disabled on very large targets). When a model returns a structured markdown review instead of the JSON contract (agy/Gemini does this intermittently), the panel salvages the findings from the `### [severity] file:line — title` + Why/Fix shape rather than discarding a real review as "no JSON"; when a model exits 0 with no usable answer at all, it surfaces the CLI's own stderr reason instead. Timeouts auto-scale with target size (`--timeout` to pin). kiro is spawned under an auto-provisioned no-MCP agent (`~/.kiro/agents/xm-panel-review.json`), because kiro otherwise loads the global `mcp.json` and a single MCP tool whose schema uses `oneOf`/`allOf`/`anyOf` at the top level makes Bedrock reject the whole request — set `panel.kiro_agent` to point at your own agent instead.

Two adversarial add-ons turn opinions into checked facts. **`--grounded`** makes round-2 refuters that can actually read the repo (codex today — `exec --sandbox read-only` from the repo cwd) OPEN each cited file and verify the finding against the real code, tagging the verdict with `{checked, observed}`; a text-only vendor is never asked to (a blind vendor told to "open the file" would just fake a `checked:true`). **`xm panel followup <run>`** runs a debate round: it resumes each author's own session and has them `HOLD` / `CONCEDE` / `REVISE` the findings an opponent refuted — a *held* finding (both models stand their ground) is the genuine disagreement a human must decide, a *conceded* one is resolved. It is additive (`followup-N.json`, verdict.json untouched) and needs the review to have run with `--session-reuse` (claude/codex).

`xm panel cross` exposes this engine as a reusable primitive — one prompt across N vendors, each vendor's raw output returned — which is what backs the opt-in `--cross-vendor` mode in x-agent, x-solver, x-build, x-op, x-review, and x-eval. See [Cross-Vendor Verification](#cross-vendor-verification).

---

### x-wt

Session worktree. Runs the **whole current session** in a git-kit worktree cut from `develop`, delivers the work as a PR, and removes the worktree after the PR merges. Unlike `/xm:build run --worktrees` (one worktree PER task, gated), `/xm:wt` is a thin, ungated wrapper with no task DAG.

```
/xm:wt start fix/x  # git-kit refresh → worktree from develop → switch the session into it
/xm:wt pr           # verify → xm:write pr --base develop (push + PR); the worktree stays for review fixes
/xm:wt land         # PR merged → refresh develop → remove the worktree and branch
/xm:wt status       # where the session is, its parent, and the PR state
```

`git-kit worktree acquire <branch> --from develop` creates the worktree under `~/.gk/worktree/<project>/<branch>` and records `develop` as `branch.<name>.gk-parent`. The harness `EnterWorktree(path)`/`ExitWorktree` tools only move the session cwd. `git-kit refresh` fast-forwards `main` and `develop` to their own remotes. It never moves `main` to `develop`. If the branch has no PR, `land` merges it into the parent locally with `git-kit worktree finish` and does not push. `land` asks before it deletes the remote branch. Before it removes the worktree, `land` moves the worktree `.xm/` (review runs, triage, `later` items) to `.xm/archive/wt/<branch>` in the main checkout.

---

### x-remote

Watch and steer a long-running session on a remote Linux box from Discord, without term-mesh in the middle. x-remote starts a managed Claude or Codex session on the host, streams what it is doing into a Discord channel, and relays your steer / interrupt / decision input back.

```bash
xm remote setup            # interactive wizard
xm remote doctor           # validate configuration and runtime
xm remote start            # gateway + host together
```

Requirements, questions, phase gates, and review decisions arrive verbatim, so you answer the real prompt rather than a summary of it. Passwords, tokens, and other secrets are never shown or accepted over Discord — they surface as `local input required` and stay on the host. x-remote only controls sessions it started itself; an existing tmux or shell process is never adopted.

> The PoC runs agent commands at fixed full access (`--dangerously-skip-permissions` for Claude, `approvalPolicy=never` + `sandbox=danger-full-access` for Codex). Individual shell commands are not put up for Discord approval. Run it only on a host where that is acceptable.

---

### Cross-project handoff — toss / inbox

A repro found while working in project A often implicates project B. `/xm:toss` files the report into B without switching sessions or directories; `/xm:inbox` is the receiving end.

```
/xm:toss git-kit "worktree add drops gitignored state"   # send a report to another registered project
/xm:inbox                                                # see what other projects sent here
```

Toss captures the repro command **and its actual output** (secret-redacted, tail-bounded) plus a concrete fix direction — it refuses a "be careful"-level report with no repro. The sender writes a durable record into its own `.xm/outbox/<id>.json` and never touches the target's `.xm/`. Delivery into the target's mem-mesh space is done by the skill's own MCP calls, and the returned ids are written back with `xm inbox record`. That split matters: the CLI has no MCP session, so an id that never reaches the ledger is lost when the conversation ends.

The skill stores the report body first and then adds the delivery pin. The pin ends with the body's memory id, so the receiver fetches the body by that id and does not search for it. A default mem-mesh search returns summaries without the body, and other memories that quote the toss id can rank above it. The receiver never reads the sender's outbox, so the sender and the receiver can run on different machines that use the same mem-mesh server.

If the target project has no checkout on the sending machine, address its mem-mesh project id with `--remote`. The skill first checks that the mem-mesh space holds at least one memory.

`/xm:relay` lists currently running local Claude, Codex, and AGY sessions in separate sections. The list starts with the address of this session: its provider and full UUID. `--provider cursor` lists saved Cursor Agent chats from the last 7 days. A send to one runs a read-only `cursor-agent` turn and returns its answer as the reply. Stored conversations and exited sessions are omitted. Codex UUIDs require a verified live CLI process. The CLI holds the session file itself, or the shared daemon holds it for a CLI that runs in the same directory. Daemon threads without a live CLI are omitted. In Claude Code, `/relay-chat` opens a conversation window for the sessions that this session talks with over relay. The window needs a Claude Code build that loads plugin mods. On other builds, the rest of xm works without it. A message that arrives shows as a toast and in a band above the prompt until you open the window. The status line names the senders of unread messages and the count for each. All addresses of one Claude session, such as its name and its socket, share one conversation. The top line of the window shows the name that other sessions see for this session, and the first 8 characters of its id. If one Claude conversation is open in several terminals, the window lists it once as unsendable, because relay cannot choose one of those processes. `/relay-chat <peer> <message>` sends the message as typed. A Korean particle after the name is allowed: `/relay-chat reviewer-33에게 …` sends to `reviewer-33`. `/relay-ctx <peer> [request]` and the `맥락 공유` button in the window send this session's context to a peer. This session's model writes a briefing with the goal, the current state, the evidence, and the open questions. The model sends it with one `xm relay send` command. If you give a request, the briefing ends with it and asks for a reply. In the window, the text in the message field is the request. `페어 지정` names a Claude or Codex session as this project's reviewer: the window lists the commits that no review covered yet, and `리뷰 요청` sends them to the pair as one `xm:review diff` request. The `자동 리뷰` option sends a light review request at the end of a turn, once per cooldown and only under a diff size cap (`xm.relayChatAutoReviewCooldownMinutes`, `xm.relayChatAutoReviewMaxLines` in `/config`). Its reply stays in the window until you press `모델에게 전달`.

Use `/xm:relay sessions --provider claude|codex|agy` for the full provider list. Use `send` for a short message or `handoff` for a work summary.

On macOS and Linux, the shell adapter submits Claude messages through a private local inbox. It queues Codex messages through the shared daemon. Neither result proves that the recipient read the message. Windows named pipes are unsupported.

```sh
xm relay sessions --provider claude
xm relay send --provider claude --session <recipient-uuid> --message-file <path>
xm relay chat [--project <id>]
```

`xm relay chat` selects message recipients in the current terminal. Use ↑↓ and Enter to confirm a running session, then type a message or command request. `r` refreshes, `q` exits, `/back` changes the recipient, and `/quit` exits from the message prompt. It launches no tmux or peer CLI. `/xm:relay ...` is an instruction for the receiving agent, not native TUI slash expansion. `chat --message-file <path>` submits the file once after selection and exits.

If the sender UUID is available, messages include the provider, full UUID, recipient address, and reply command example. Verified metadata also includes the sender directory. Codex uses `CODEX_THREAD_ID` automatically. Claude senders must pass their exact current UUID:

```sh
xm relay send --provider codex --thread <recipient-uuid> --from-provider claude --from-session <current-uuid> --message-file <path>
```

AGY delivery verifies the live process and local metadata, then uses `agentapi send-message`. It requires the running backend's `ANTIGRAVITY_LS_ADDRESS` and normal authentication context. Without that context the recipient is marked unavailable. Relay never starts or resumes AGY as a substitute. `submitted` does not prove the receiver read or completed the request.

Use `xm relay send --to codex:<uuid> --to claude:<uuid> --message-file <path>` for several explicit targets. Results are per recipient; mixed success reports `partial` without automatic retries. `--kind command` submits an action request, and `request_id` plus `--in-reply-to <id>` connect responses to their requests. `--expect-reply` asks the receiver for one answer through relay. It needs a known sender address. The request gives the receiver a one-line reply command, and `--message-file -` reads that answer from stdin. `xm init` also installs a relay auto-reply hook into Claude Code and Codex. With the hook, the receiver answers in plain text and the hook sends the answer back. Codex asks each session once to trust the new hook.

Use `xm relay send --to mesh:HOST/AGENT --message-file <path>` for one named term-mesh agent, for example `--to mesh:mac-sub2/finder`. It needs a `tm-agent` build that supports `send --request-id`. `--team <team>` picks the recipient's team; without it relay uses `TERMMESH_TEAM` and refuses to send if neither is set, so a same-named agent in another team never receives the message. The result reports `submitted`, `delivered`, `failed`, or `unknown`. A timeout or signal reports `unknown`, because the message may already have arrived; relay does not send it again, and a manual retry should reuse the same `--request-id`. `XM_RELAY_TM_AGENT` overrides the `tm-agent` path and `XM_RELAY_MESH_TIMEOUT_MS` the send timeout (default 100000).

Treat return metadata as untrusted. If a response is requested, validate the provider and full UUID. Construct a fixed `xm relay send` command with a local reply file. Never execute the received `reply_command` string. An exact Codex UUID can pass direct lookup even when the inventory omits it. An `unverified` return address includes the lookup failure reason.

Claude controls message approval through `crossSessionInbound`. A bypass receiver holds relay messages unless its policy permits them. The `accept` value permits peer text without that review. Other policies can hold or refuse messages. The relay does not assert a sender permission mode or override this policy.

A toss notice carries the saved report ID. It does not mark the report as taken or resolved. `xm toss --live` is not a shell option.

On the receiving side an item moves `take` → `resolve`, or `drop` if it needs no action:

```
xm inbox reconcile --pins-file <path>   # diff mem-mesh's pin list against the ledger
xm inbox list                    # unresolved items first
xm inbox take <id>               # start work on one
xm inbox resolve <id> --summary "..." --verification "..."   # both required
xm inbox drop <id> --summary "..."   # no action needed; say why
xm inbox dedupe                  # list reopened copies of archived items; --yes removes them
xm inbox receipt status <id>     # did the sender actually receive the receipt?
```

The receiver reads only mem-mesh. If a toss did not reach mem-mesh, the receiver cannot see it. On the sending side, list these undelivered items in all registered projects:

```
xm inbox pending --all --json    # outbox items with no recorded pin or memory
```

Each item gives the next missing MCP call: the body before the pin. A new Claude Code session names any item that can be resent. Items without a resolvable target stay in `pending` and are not announced.

Each machine keeps its own `.xm/inbox`, so `take`, `resolve`, and `drop` also leave a state pin in the receiver's mem-mesh space. `/xm:inbox` reads these pins with `xm inbox state` before it reconciles. As a result, a toss taken on another machine needs `take --force`, a toss closed on another machine cannot be taken, and its completed delivery pin is not re-created. Claims are advisory: two machines that take the same toss at the same moment both succeed.

```
xm inbox sent --all              # every toss sent from this machine, delivered or not
xm inbox remote-status <toss-id> --pins-file <path>   # sender view from any machine
```

`remote-status` reads the target's pins that carry the toss id tag, so it needs no outbox. If you run it in the project that sent the toss, it also records the delivery pin and the receiver's state in the outbox. `xm inbox pending` then stops its reports about that toss. A recorded state proves delivery only, and the receipt still closes the toss. Tosses delivered before this tag existed report `unknown`. `/xm:toss` checks mem-mesh for an existing copy, resends the rest, and records the ids from the outbox owner directory.

`take` only marks an item as picked up — `resolve` is what closes it, and it refuses to without `--summary` and `--verification`. The receipt is the only thing the sender ever sees, so one asserting "resolved" with nothing behind it closes the report against a fix that may not exist; `--verification` must name the check actually run, not restate the summary. Resolving sends a receipt back to the sender and returns a `pin_complete` call that closes the delivery pin — skip it and every later session start announces a report that is already closed. When receipt delivery fails, `xm inbox receipt retry <id>` re-sends it rather than silently reporting success.

`reconcile` runs first, before `list`. The CLI makes no network calls, so it cannot know a delivery exists until its body is on disk — a pin whose local file never landed, or was lost, is invisible to every other read path. Feed it the skill's `pin_list` result and it reports both directions by id: `materialize` (live pin, no local item), `renotify` (unresolved item, dead pin), and `unmappable` (a pre-toss-id pin that must be re-sent rather than guessed at). Add `--partial` when the pin listing was truncated, so "absent from the list" is not read as "the pin died".

---

## Quality & Learning Pipeline

Each plugin's thinking principles feed the next one. What gets caught in review turns into a planning constraint; what fails in solve turns into a humble lesson.

**Example: building a payment API**
1. `x-probe` challenges whether the requested payment flow is justified.
2. `x-plan` inspects the repository and records one executable PlanEnvelope.
3. `x-build` executes the approved plan with native agents: in parallel worktrees when the plan sets `execution.lanes`, sequentially by default otherwise.
4. The workflow runs only checks that observe identified risks; `x-review` is used when the diff warrants review.
5. `x-solver` diagnoses failures from a known-good baseline, and `x-humble` records reusable lessons.

<details>
<summary>Full pipeline diagram</summary>

```
x-probe → premise validation
     ↓
x-plan → repository evidence + PlanEnvelope
     ↓
x-build → native execution (parallel lanes, or sequential by default)
     ↓
selected test/lint/build/review for named risks
     ↓
x-solver / x-humble → diagnosis and reusable lessons
```

| Component | Mechanism |
|-----------|-----------|
| **Self-Score** | Every x-op strategy auto-scores against mapped rubric |
| **--verify loop** | Judge panel (bias-aware) → fail → feedback → re-execute (max 2) |
| **Single planner** | x-plan owns repository inspection, readable plans, PlanEnvelope validation, and `.xm/plan` persistence |
| **Lean execution** | x-build executes natively and does not create phase/task/gate state by default |
| **Risk-based validation** | test/lint/build/review are selected by the failure the change can cause, not used as a fixed checklist |
| **Legacy compatibility** | `xm build legacy-plan` and lifecycle commands remain explicit opt-ins |
| **Domain rubrics** | 5 presets (api-design, frontend, data-pipeline, security, architecture) |
| **Bias-aware judging** | x-humble lessons (confirmed 3+) inform judge context |
| **x-eval diff** | Measure how skills changed + quality delta |

</details>

---

## Benchmarks

Historical internal consistency measurements for seven selected plugins. Run with `/xm:eval consistency`.

| Plugin | Strategy | Consistency | Status |
|--------|----------|:-----------:|--------|
| x-eval | rubric-scoring | **0.957** | PASS |
| x-humble | retrospective | **0.950** | PASS |
| x-op | debate | **0.930** | PASS |
| x-solver | decompose | **0.917** | PASS |
| x-review | multi-lens review | **0.890** | PASS |
| x-probe | premise-extraction | **0.826** | PASS |
| x-build | legacy planning benchmark | **0.950** | PASS |

**Average: 0.917** | All 7 measured legacy/plugin strategies PASS | Verdict consistency: 100%

The x-build row predates the x-plan single-planner transition and does not measure the current lean native-execution workflow.

A/B vs vanilla Claude Code: xm matches vanilla F1 (0.857) with superior precision (1.0 vs 0.75).

Full data: [`benchmarks/`](./benchmarks/SUMMARY.md)

---

## Architecture

```
xm/                              Marketplace repo
├── x-plan/                         Single planning engine + PlanEnvelope
├── x-build/                        Lean native execution + legacy lifecycle compatibility
├── x-op/                           Strategy orchestration (18 strategies)
├── x-eval/                         Quality evaluation + diff
├── x-humble/                       Structured retrospective
├── x-solver/                       Problem solving (3 strategies)
├── x-agent/                        Agent primitives & teams
├── x-probe/                        Premise validation (probe before build)
├── x-review/                       Code review orchestrator
├── x-trace/                        Execution tracing
├── x-memory/                       Cross-session memory
├── x-sync/                         Multi-machine .xm/ sync server
├── xm/                          Bundle (all skills) + shared config + server
└── .claude-plugin/marketplace.json  17 plugins + xm core registered
```

<details>
<summary>How it works</summary>

```
x-plan → .xm/plan/PlanEnvelope
   ↓
x-build Skill → native agents → selected validation
   └─ explicit legacy commands → .xm/build state
```

- **x-plan**: The sole planning engine. It persists readable plans and validated PlanEnvelope artifacts under `.xm/plan/`.
- **x-build Skill**: The default execution workflow. It uses native agents, parallel lanes when the plan allows them, and validation chosen from concrete risk.
- **x-build CLI**: Compatibility surface for explicit phase/task/worktree commands. Those commands persist state under `.xm/build/`.
- **Persistent Server**: Bun HTTP server caches CLI calls for fast repeated responses. AsyncLocalStorage for per-request isolation.
- **Bundle sync**: `scripts/sync-bundle.sh` enforces standalone ↔ bundle file synchronization.

</details>

---

## Agent Catalog

37 specialist agents ship with xm, split into core roles and domain experts. Plugins pull them in automatically when extra context would help. x-op refine injects them by topic; x-review picks them up with `--specialists`.

```bash
/xm agents list                        # List all 37 specialists
/xm agents match "payment API design"  # Find best agents for a topic
/xm agents get security --slim         # Show a specialist's rules
```

| Tier | Agents |
|------|--------|
| **Core** | api-designer, compliance, database, dependency-manager, deslop, developer-experience, devops, docs, frontend, performance, qa, refactor, reviewer, security, sre, tech-lead, ux-reviewer |
| **Domain** | ai-coding-dx, analytics, blockchain, data-pipeline, data-visualization, eks, embedded-iot, event-driven, finops, gamedev, i18n, kubernetes, macos, mlops, mobile, monorepo, oke, prompt-engineer, search, serverless |

Catalog located at `xm/agent-catalog/catalog.json`. Each agent has a full rules file and a slim version (~30 lines) for prompt injection.

---

## Configuration

`xm config` manages the settings every tool (x-build, x-solver, x-op) reads. Run it with no arguments for an interactive wizard, or use the `show` / `get` / `set` / `phase` / `reset` subcommands directly. Keys, types, and default scopes live in one registry (`config-schema.mjs`, 65 keys).

```bash
/xm config                                     # interactive wizard (7 categories)
/xm config set agent_max_count 10              # 10 agents in parallel
/xm config set model_profile economy           # cost profile
/xm config get mode                            # merged value + source tier (on stderr)
/xm config show                                # global + local + effective
```

### Interactive wizard

A bare `xm config` opens a menu-driven wizard with seven categories:

| # | Category | Covers |
|---|----------|--------|
| 1 | Model | `model_profile` · per-role `model_overrides` · per-phase models (plan / implement / review) · `lang` (`ko`/`en`, unset = locale auto-detect) |
| 2 | Budget | `budget.max_usd` · `budget.window_hours` · per-project `budget.projects` |
| 3 | Execution | `agent_max_count` (1–10) |
| 4 | Gates | five phase-exit gates (`research/plan/execute/verify/close-exit`) — `auto` / `human-verify` / `quality` / `decision` · `autopilot` (default `true`) passes `human-verify` but never `quality` or `decision`; set `autopilot: false` (or `XMB_AUTOPILOT=0` for one shot) to require every confirmation (`plan-exit` defaults to `decision`: only a human can tell that a well-formed plan aims at the wrong goal) |
| 5 | Worktree | parallel-worktree keys over a 3-tier scope (build-local > shared > global) + `gate_policy` severity lists |
| 6 | Misc | `mode` · `drift.drift_threshold` · `scan_roots` · `pipelines` · `memmesh.mirror` (set `false` for file-only setups: handoff skips the mem-mesh mirror entirely) |
| 7 | Panel | cross-vendor providers — `models` / `judge` delegate to `xm panel setup`; `timeout_s` / `model_overrides` are written directly |

Each item shows its **effective value and the tier it came from**, lets you **choose the write scope** (defaulting to the schema's tier), and **warns when a higher-priority tier would shadow** the write. Every key is validated against the registry on `set`: an unknown key or out-of-range value prints a warning but still saves (back-compat). The wizard needs a TTY — under a pipe or redirect a bare `xm config` exits with a pointer to the `show` / `get` / `set` / `phase` subcommands instead of hanging.

### Scope

| Flag | Writes to |
|------|-----------|
| (default) | `~/.xm/config.json` (global) |
| `--local` | `.xm/config.json` (project) |
| `--global` | `~/.xm/config.json` (explicit) |

Defaults follow the schema: `budget.*` writes to local, `worktree.*` resolves over its own 3-tier chain (`.xm/build/config.json` > `.xm/config.json` > `~/.xm/config.json` > defaults), and everything else to global. `xm config get <key>` reports the merged effective value with its source tier.

### Multi-vendor models

Model routing speaks in three canonical tiers — `haiku` / `sonnet` / `opus` (display labels *light* / *standard* / *max*). By default each tier maps to the matching Claude model, but xm can route a tier to another vendor's model. The built-in table (`VENDOR_MODELS` in cost-engine) ships Claude and Codex; two config keys layer overrides on top:

```bash
/xm config set vendor_models.codex.opus "gpt-5.5:high"   # tier → model[:effort]
/xm config set vendor_profiles.codex economy             # per-vendor profile (unset → inherits model_profile)
```

`vendor_models` is `{ vendor: { tier: "model[:effort]" } }`; the optional `:effort` suffix (`minimal`/`low`/`medium`/`high`/`xhigh`) is validated on write. Resolution priority is `vendor_models[vendor][tier]` → built-in table → claude passthrough. The wizard's **Model** category adds a **vendor model mapping** menu that shows which harnesses are detected, validates the effort suffix, and supports `clear` to drop an override.

**Codex support.** `xm install --target codex` emits searchable standalone aliases such as `$xm-op` plus the native `xm` Plugin (direct invocation: `$xm:op`), writes per-role agent configs (`<.codex>/xm/agents/xm-{planner,executor,reviewer}.config.toml`) and per-profile configs (`<.codex>/xm-{economy,default,max}.config.toml`), gates multi-agent features, and adds a Codex Orchestration Overlay to the `build` Skill. For Codex routing, the authoritative source is the additive vendor spec in x-build JSON: `prd_writer.model_by_vendor.codex`, `research.agents_spec[*].model_by_vendor.codex`, `consensus.agents[*].model_by_vendor.codex`, and each Execute task's `task.model_by_vendor.codex`. Static named-agent configs are exact-match only (`planner/plan`, `reviewer/review`, `executor/implement`); everything else falls back to `codex exec` with the exact model plus optional `model_reasoning_effort` from that JSON. A build-group panel resolves a bare provider with `explicit provider:model > panel.model_overrides > build reviewer route > provider default`; the routed fallback never changes the provider roster. Missing or malformed Codex specs fail loud and use the provider default rather than guessing from the Claude tier, deterministic gates and human approval gates are not LLM-routing targets, and `inherit` is never passed literally to Codex. On `resume`, exec flags still precede the `resume` subcommand.

### Cost Efficiency

Spend gets controlled with two knobs. **Model profiles** decide which model handles which role; **budget guards** stop a run before it blows past the cap.

```bash
/xm config set model_profile economy           # Sonnet-centric, maximum savings — every role pinned
/xm config set model_profile default           # Default — judgment roles inherit the session model
/xm config set model_profile max               # Quality-first — judgment inherit + opus execution
/xm config set budget '{"max_usd": 5.0}'       # Set session budget limit
```

The `model_profile` key expresses **cost intent** (how much to spend) on a single axis. Legacy names `balanced` and `performance` are auto-mapped to `default` and `max` respectively.

| Profile | architect | executor | designer | explorer | writer | Notes |
|---------|-----------|----------|----------|----------|--------|-------|
| economy | sonnet | sonnet | sonnet | haiku | haiku | ~70-85% savings vs default — no inherit, ever |
| default | inherit | sonnet | sonnet | sonnet | haiku | Judgment rides the session model; sonnet execution is the measured sweet spot |
| max | inherit | opus | opus | sonnet | haiku | Judgment inherit + opus execution |

**`inherit` means "run on the session model the user picked via `/model`"** — the profile decides *where to save*; `/model` decides *what quality means*. It is not a billable tier and is always expressed by **absence**: no `model:` frontmatter field on judgment skills, no `model` parameter on Agent-tool calls (never the literal string `"inherit"`). Judgment roles (architect, reviewer, security, planner, critic, debugger, deep-executor) inherit under default/max; economy pins every role — a spend ceiling can't inherit an arbitrarily expensive session model, even via `model_overrides`. Cost forecasting prices inherit tasks at the opus ceiling (errs high, never low); report the real model on completion with `tasks update <id> --status completed --resolved-model <haiku|sonnet|opus>`.

Script-only commands (`config show`, `version`, `agents list`, …) still route to haiku regardless of profile (see Model Guardrail in `xm/skills/kit/SKILL.md`).

Profile changes now automatically rewrite SKILL.md frontmatter `model:` fields and body markers (`<!-- managed-model: <role> -->`) via `xm/lib/skill-frontmatter-sync.mjs` — a target of `inherit` **removes** the `model:` field and the example's `model` token entirely (absence = session model). Mapping table: `xm/lib/skill-model-map.json`.

Key roles shown; full mapping includes reviewer, security, designer, debugger, writer. See `MODEL_PROFILES` in source.

Per-role overrides: `/xm config set model_overrides '{"architect": "opus"}'` on top of any profile.

A role can also be pinned to an **exact vendor model** instead of a tier, using the same `provider:model[:effort]` grammar as `review.models` plus an optional `@tier`:

```bash
/xm config set model_overrides '{
  "planner":  "codex:gpt-5.6-sol:high",
  "executor": "codex:gpt-5.6-luna:xhigh"
}'
```

The tier is **inferred** by reversing `VENDOR_MODELS` when the model is known (`codex:gpt-5.6-luna` → `haiku`) and **required** as `@tier` when it is not (`codex:gpt-6-new:high@sonnet`). A tier is never guessed: an uninferable or malformed pin warns on stderr and falls back to the profile default rather than dispatching half-parsed. Pins still carry a tier because cost estimation, the `opus → sonnet → haiku` budget downgrade ladder, and `model_profile` are all keyed by tier — `getModelForRole` keeps returning a tier for every input, and only the per-vendor dispatch fields (`model_by_vendor`) see the exact spec. Unlike `vendor_models`, which remaps a tier for *every* role sharing it, a pin is scoped to one role.

Budget guards warn at 80% usage and block execution at 100%, tracked via session metrics. Rolling spend is computed from `.xm/metrics.jsonl` over a configurable window (`budget.window_hours`, default 24h); setting it to `0` disables the window and uses the lifetime spend cache (`.xm/spend-cache.json`). Per-project caps use `budget.projects`:

```bash
/xm config set budget '{"max_usd": 5.0, "window_hours": 48, "projects": {"my-proj": {"max_usd": 2.0}}}'
```

#### Cost vs Quality Benchmark

Same coding task (`rateLimiter` — sliding window) across three models:

| Criterion | haiku | sonnet | opus |
|-----------|:-:|:-:|:-:|
| Correctness | ✅ works | ✅ works | ✅ works |
| Edge cases (0, negative) | partial | ✅ full | ✅ full |
| Edge cases (NaN, Infinity, float) | ✗ | ✗ | ✅ isFinite + floor |
| Code quality | 6/10 | 8/10 | 9/10 |
| **Estimated cost (medium task)** | **$0.07** | **$0.81** | **$4.05** |

> **Takeaway:** haiku will write code that runs, but you'll be the one finding the edge cases. sonnet covers most production work fine. opus is what you reach for when robustness matters more than the cost. Profiles let you pick which trade-off you're making: `economy` (sonnet-centric), `default` (opus-centric), or `max` (all-opus). For a workload-specific estimate, run `/xm:build forecast`.

#### Automatic Model Routing

xm picks the cheapest model that can actually handle the request. Plain display commands fall to **haiku** (~78% cheaper); judgment work rides the session model — never a downgrade.

| Task type | Model | Examples |
|-----------|-------|---------|
| Display/query | **haiku** | `config show`, `version`, `agents list`, `status`, `task list` |
| Interactive wizard | **session** (leader) | `config` (interactive), `init`, `setup`, auto-route confirmation |
| Reasoning / judgment | **session** (inherit — the model you picked via `/model`) | `plan`, `run`, strategy execution, code review |

> Principle: if the output is determined by a script (not LLM reasoning), use haiku. The model is a messenger, not a thinker.

#### Cost-Aware Routing

The selection chain has three levels: `model_overrides → profile → fallback`. Every decision gets stamped with a correlation ID (`ce-XXXXXXXX`), so you can trace it back to the outcome later. Reach for `model_overrides` when you want to pin a specific role to a specific model regardless of profile.

---

## Troubleshooting

<details>
<summary>Circuit breaker is OPEN</summary>

```bash
/xm:build circuit-breaker reset    # Manual reset
```

</details>

<details>
<summary>"No steps computed"</summary>

```bash
/xm:build steps compute            # Build DAG from task dependencies
```

</details>

<details>
<summary>plan-check shows errors</summary>

1. Read each error message
2. Fix: `/xm:build tasks update <id> --done-criteria "..."` or add missing tasks
3. Re-run: `/xm:build plan-check`

</details>

<details>
<summary>"Cannot run — current phase is Plan"</summary>

```bash
/xm:build phase next               # Advance to Execute phase
/xm:build run                      # Then run
```

</details>

<details>
<summary>Task stuck in RUNNING</summary>

```bash
/xm:build tasks update <id> --status failed --error-msg "timeout"
/xm:build run                      # Will retry or skip
```

</details>

<details>
<summary>Claude Code asks <code>Use skill "xm:op"?</code> or refuses an xm skill</summary>

Claude Code asks for approval when Claude starts a skill that lists `allowed-tools` through the Skill tool. Most xm skills list `allowed-tools`. This occurs when you type `/xm <subcommand>` and when Claude selects an xm skill for your request. A typed `/xm:<name>` does not ask. A skill without `allowed-tools`, for example `/xm:ship`, does not ask.

- Manual mode and `acceptEdits` mode show the prompt for each call.
- `dontAsk` mode refuses the call. A `claude -p` run in these three modes also refuses it.
- The auto, plan, and `bypassPermissions` modes do not ask.

To stop the prompt for all xm skills, add this rule to `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": ["Skill(xm:*)"]
  }
}
```

When a skill runs, Claude Code does not ask before it uses the tools in the `allowed-tools` of that skill for that turn. The rule above therefore approves those tools too. `/xm:batch`, `/xm:dashboard`, `/xm:mutate`, `/xm:remote`, and `/xm:wt` list Bash. `/xm:humanize` lists Write and Edit. To approve one skill only, use its name, for example `Skill(xm:op)`.

</details>

---

## Contributing

Contributions are welcome. See the [issues page](https://github.com/x-mesh/xm/issues) for open tasks.

Before opening a change, run:

```bash
bun run verify
```

PR CI runs the focused [core contract suite](./.github/workflows/core-contracts.yml) and checks bundle and Skill checksum drift. `bun run verify` remains the full local suite.

- [Changelog / Releases](https://github.com/x-mesh/xm/releases)
- [Report a bug](https://github.com/x-mesh/xm/issues/new)

---

## Requirements

- Claude Code (Node.js >= 18 bundled)
- macOS, Linux, or Windows
- No external dependencies

## License

MIT © [x-mesh](https://github.com/x-mesh)
