# xm

Claude Code plugin marketplace for structured multi-agent orchestration.

## Code Review Principles (x-review)

x-review agents must follow these principles when producing findings.

### Universal Principles (apply to all lenses)

1. **Context determines severity** — Same pattern varies by exposure scope, data sensitivity, call frequency. Ask: "Where does this run, with what data, how often?"
2. **No evidence, no finding** — Show "this code does X," not "this could do X." No traceable path in diff = not a finding.
3. **No fix direction, no finding** — If the Fix is "be careful," it is not actionable. Suggest a specific code change or don't report.
4. **Review only changed code** — Don't report pre-existing issues outside the diff. Exception: when a change worsens an existing problem.
5. **One finding, one problem** — Never bundle multiple issues into a single finding.
6. **When in doubt, downgrade** — Hesitating between severities? Choose lower. Over-reporting erodes trust faster than under-reporting.
7. **Settle what you can reach** — No finding left conditional on something you could have opened and checked. If the other side is in this repo, follow it; if it truly is not reachable, say so in the finding.
8. **Intended changes are not findings** — A diff that says it removes a guard or drops a feature, and stays in that scope, is not a defect report. Report it only when the blast radius exceeds the stated scope.

### Per-Lens Principles

| Lens | Core Principles |
|------|----------------|
| security | Validate at trust boundaries only / Read as attacker — trace reachable paths / Recognize existing defense layers (ORM, framework escaping, auth middleware) |
| logic | Boundary + empty values cause 80% of bugs / Compare intent vs implementation in conditionals / Trace state mutation propagation |
| perf | Optimize only at measurable bottlenecks / I/O always trumps CPU / Show evidence, not speculation |
| tests | Verify behavior, not implementation / Riskier paths need tests more / False-confidence tests are worse than none |
| architecture | Blast radius = design quality measure / Abstractions only for current complexity (YAGNI) / Layers enforce dependency direction |
| docs | Code says "how," docs say "why" / Public API contracts must be explicit / False docs worse than no docs |
| errors | All failures must be visible / Recover or fail fast / Error info must be specific enough for caller to respond |

### Severity Calibration

See `references/finding-severity.md` — Critical/High/Medium/Low criteria and Finding Quality Standard (good/bad examples).

### Review-Fix Gate

After x-review returns `Request Changes` or `Block`, do not start a broad second implementation pass.

Required sequence:
1. Run `x-build verify-review-fix --init` to create `.xm/review/triage.json`.
2. Triage every Medium+ finding as `fix_now`, `backlog`, `accept_risk`, or `false_positive`.
3. Never move Critical/High findings to `backlog`; fix them now, or waive them with concrete evidence **and** an `approved_by` naming who accepted the risk — a Critical/High waiver is the one decision that closes a finding with nobody fixing it, so it does not rest on the triage author alone. Medium waivers need evidence only.
4. Limit review-fix edits to `fix_now` findings and files listed in `fix_scope.allowed_files`.
4b. If a `fix_now` finding resists two fix attempts, or the failure reproduces outside `fix_scope.allowed_files`, stop patching and diagnose it: `/xm:solver "review finding {id}: {title}"` (iterate). x-solver returns a **confirmed cause with evidence, not authorized edits** — bring it back into triage and re-run `verify-review-fix`. Do not widen `fix_scope` on a guess. This is an exception path, not a step: most findings already carry evidence and a fix direction, and routing every one through a diagnosis fan-out would recreate the rewrite loop this gate exists to prevent.
5. Run `x-build verify-review-fix`, then quality checks, then re-run x-review once. That re-run is the `delta` unit — it is a single review, not a loop until LGTM.

Termination — the budget is one `full`, one `fix`, and one `delta` per task:
6. If the delta review still reports findings, **report them and stop.** A delta finding of any severity ends the cycle; it does not authorize another fix pass.
7. When the budget is spent the CLI refuses further work with `<kind> budget exhausted` or `delta review completed; stop and report before additional fixes`. These are the gate working, not a tool failure — never route around them by deleting `.xm/review/budget.json`, by passing a fresh `--task-id`, or by branching. A fresh `--task-id` on an exhausted target is refused outright; the rest are on your honour.
8. Continuing past the budget needs a human decision: ask the user, then run one `--exception full|delta|fix --approved-by USER --reason TEXT`. A task allows one such exception; past that, stop and hand the work back.

This gate exists to prevent review feedback from becoming an unbounded rewrite loop.

### Later Queue

When fixing A, do not opportunistically fix unrelated B.

Rule:
- If B blocks A or changes A's correctness, keep it in the current scope and update the active task/review-fix triage.
- If B does not affect A, capture it with `x-build later add "..." --reason "..." --source "..." --files "..."` and keep coding focused on A.
- Do not edit files for later items until they are promoted with `x-build later promote <id>`.

Use `later` for drive-by bugs, cleanup ideas, refactors, stale comments, and non-blocking review observations.

## Planning Principles (x-build)

x-build plan-phase agents must follow these principles.

### Universal Principles (apply to all plan activities)

1. **Decide what NOT to build first** — Scope is defined by exclusion. Every requirement added constrains every future one.
2. **Name the risk, then schedule it early** — Highest uncertainty goes first. Fail fast > fail late.
3. **A plan is a hypothesis, not a promise** — Design for adaptability: small tasks, clear boundaries, minimal cross-task deps.
4. **Intent over implementation** — PRD says WHAT/WHY. Tasks say WHAT to do. Neither prescribes HOW unless hard constraint.
5. **If you can't verify it, you can't ship it** — Every requirement needs success criteria. Every task needs done_criteria.
6. **Surface ambiguities before picking** — Multiple interpretations of the request? List them; never pick silently. The agent's job is to expose the fork, not choose for the user.
7. **Name low-confidence assumptions** — Assumptions at ≥ high confidence may stay implicit. Anything below must be written down (in PRD, plan, or AskUserQuestion) and validated before the next phase.
8. **Name the boundaries** — Every plan must declare agent autonomy explicitly. Section 13 of the PRD template (Always do / Ask first / Never do) is where these live. Empty boundaries = unbounded agent behavior = uncontrolled risk.

### PRD Quality — Good vs Bad

| Section | Good | Bad |
|---------|------|-----|
| Goal | One sentence, single focus | Multiple goals joined by "and" |
| Success Criteria | Measurable, binary pass/fail | "Should be fast and reliable" |
| Constraints | Non-negotiable hard limits | Preferences disguised as constraints |
| Risks | Likelihood + impact + mitigation | "Security risks" |
| Acceptance | Testable by command or state check | "Code is well-tested" |
| Boundaries | 3-tier with 2+ items per tier | Missing tiers or "TBD" |

### Consensus Agent Principles

| Agent | Core Principle |
|-------|---------------|
| architect | Simplest architecture that meets constraints wins |
| critic | The most dangerous assumption is the one nobody questioned |
| planner | If a task can't be one sentence starting with a verb, it's too big |
| security | Security requirements are constraints, not features |

### Critique Dimensions

| Dimension | Principle |
|-----------|-----------|
| Approach fitness | Simpler alternative exists → complex approach must justify itself |
| Risk ordering | Highest uncertainty first in schedule |
| Dependency structure | Maximize parallelism — no data dep = no declared dep |
| Missing tasks | Check every transition: setup→code→test→deploy |
| Done-criteria quality | Must be verifiable by command/state, not subjective |
| Scope creep | No R# traceability = scope creep |

## SKILL.md Authoring

### Language Rules

SKILL.md is a prompt for LLMs — write instructions in English for precision.

| Content type | Language |
|-------------|----------|
| Instructions, logic, rules, anti-patterns | **English only** |
| User-facing output examples (normal mode) | Korean OK |
| Term mapping tables (mode detection) | Korean OK |
| Section headers | English |
| Code examples | English |

**NEVER write instructions/rules in Korean.** Korean in SKILL.md is only for output templates shown to the user.

### Length Budget

**Hard limit: 500 lines per SKILL.md.** Longer files waste context on every invocation and get skimmed rather than read. If your skill exceeds 500 lines, split reference material into a sibling sub-directory of the skill (`references/`, `commands/`, `strategies/`, `lenses/`, `judges/`, `subcommands/`, `sessions/`, `autonomous/`) and link from the main file; `scripts/sync-bundle.sh` mirrors those directories into the bundle. Current audit: `docs/skill-audit.md`.

### Required Sections

Open with a purpose block and a trigger block, then the skill's own process
sections, then the discipline sections. Two forms are accepted, and a skill
should not mix them:

| Form | Purpose | Trigger |
|------|---------|---------|
| **Tag** (default for new skills) | `<Purpose>` | `<Use_When>`, optionally `<Do_Not_Use_When>` |
| **Heading** | `## Overview` | `## When to Use` |

Pick the tag form for a new skill unless you are editing a skill that already
uses headings — matching the file you are in beats matching the majority.
x-build's `## Purpose` / `## Use When` heading variant is fine to leave alone.
x-op, x-plan, and x-remote open straight into content after their H1, so an
agent has to read the whole file to learn when the skill applies: add a purpose
and trigger block to those three, in the tag form, when you next edit them.

One section is required regardless of form:

- **Common Rationalizations** — excuses agents use to skip steps, paired with
  factual rebuttals. Minimum 5 domain-specific rows. This is the single most
  impactful discipline mechanism; without it a skill has no defense against
  being partially applied.

`Red Flags` and `Verification` are recommended, not required. Add
`Verification` when the skill's result can be checked by a command or a state
check — especially when the skill mutates anything.

### Direct Load (Claude Code)

Claude Code loads `skills/<name>/SKILL.md` itself for `/<plugin>:<name>`. Do not add `commands/<name>.md` beside a skill: the command wins the name, and a Skill call for that name returns the command again, so SKILL.md never loads. `test/skill-direct-load.test.mjs` enforces the rules below.

- **Frontmatter is live.** `model:` switches the model for the rest of the turn, and `allowed-tools` pre-approves the listed tools for that turn. A skill that lists `allowed-tools` needs approval when Claude starts it through the Skill tool.
- **Sibling files need a read rule.** The plugin directory is outside the working directory, so the default permission mode denies a read of `references/`. A skill that ships other Markdown files adds `Read(/${CLAUDE_SKILL_DIR}/**)` to `allowed-tools`. A skill that other skills start through the Skill tool keeps its rules in SKILL.md when they fit the length budget, as `xm:write` does, because any `allowed-tools` entry makes each such start ask for approval.
- **Placeholders are replaced.** `$ARGUMENTS` becomes the user's text, and `$0`, `$1`, … become positional arguments. Never write `$<digit>` (a dollar amount, a shell parameter) in SKILL.md, and never put `"$ARGUMENTS"` in a shell snippet. When the body has no placeholder, Claude Code appends `ARGUMENTS: <text>`.

### CLI Invocation Pattern (required when SKILL.md exposes a shell CLI)

If the skill references a plugin CLI, the SKILL.md **MUST** instruct the agent to call the `xm <plugin> <command>` dispatcher directly. **Do NOT** instruct agents to define shell helper functions — Claude Code's Bash tool starts a fresh shell on every invocation, so functions defined in one call do not persist to the next, causing repeated `command not found: xmXX` failures.

**Required block** (adapt `xmXX`, `<plugin>`, `<name>` per skill):
```markdown
> **⚠ Call `xm <plugin> <command>` directly. Claude Code's Bash tool starts a fresh shell on every invocation — shell functions (`xmXX()`) defined in one call do NOT persist to the next, causing `command not found: xmXX`. Never define a helper across calls; always use the dispatcher.**
>
> **Fallback** (only when `xm` is not in PATH — rare; `${CLAUDE_PLUGIN_ROOT}` is NOT exported to Bash subprocesses, so don't rely on it bare):
> ```bash
> XMXX_CLI=$(ls -d ~/.claude/plugins/cache/xm/{<plugin>,xm}/*/lib/x-<name>-cli.mjs 2>/dev/null | sort -V | tail -1)
> node "$XMXX_CLI" <command> [args]
> ```
>
> **Forbidden:** `XMXX="node ..."; $XMXX <command>` — zsh treats the quoted string as a single command and fails.
```

**Why dispatcher-first (no helper functions):**
- **Bash tool is stateless per call** — Claude Code's Bash tool starts a fresh shell on every invocation. A shell function defined in one tool call (`xmb() { ... }`) is gone in the next call → repeated `command not found: xmb` failures. This was the #1 invocation issue.
- **`xm` dispatcher** — `~/.local/bin/xm` is in PATH after `xm/scripts/install.sh`. It resolves the plugin lib via the cache + version sort internally, so the agent never has to think about paths.
- **Direct cache resolution (fallback)** — when `xm` is missing, the agent expands `ls -d ~/.claude/plugins/cache/xm/{<plugin>,xm}/*/lib/...` + `sort -V | tail -1` *inside the same Bash call* (no function definition), assigns to a local variable, then invokes node. This survives the stateless-shell constraint.
- **`${CLAUDE_PLUGIN_ROOT}`** — substituted in SKILL.md prompt rendering BUT not exported to Bash subprocess. Using it bare → `node /lib/...` (fails). Never rely on it.

**Why the variable-assignment anti-pattern still applies:** zsh expands `$VAR` as a single token. `XMS="node /path/cli.mjs"; $XMS foo` executes the file literally named `"node /path/cli.mjs"`, which does not exist. Use a path-only variable + `node "$VAR"` instead.

**Exempt:** skills whose SKILL.md never invokes an `xm <plugin>` command — they orchestrate via the Agent tool only. Decide per skill from its content, not from a fixed list; a plugin can ship a CLI (x-trace, x-review, x-eval do) and its skill must then carry the block.

## Documentation

- `README.md` (English) and `README.ko.md` (Korean) must stay in sync
- When editing README.md, always update the corresponding section in README.ko.md
- `/x-release` Step 4 asks whether the README needs an update; only the version badges in both files are rewritten automatically by `release bump`

## Testing

```bash
bun run test                # run all tests in parallel processes (scripts/test-parallel.mjs)
bun test                    # run all tests in one process (about 13 minutes)
bun test test/cost-core.test.mjs   # run one test file
```

## Model Routing

Use the cheapest model that gets the job done. For commands that just execute a script and return output, haiku is sufficient and the cheapest tier (current rates: `MODEL_COSTS` in `x-build/lib/x-build/cost-engine.mjs`).

### Routing Rules

| Task type | Model | Examples |
|-----------|-------|---------|
| **Display/query** — run command, return output | **haiku** | `config show/set/get`, `version`, `update`, `agents list/match`, `status`, `task list`, `trace show/list`, `memory list/search` |
| **Interactive wizard** — needs AskUserQuestion | **sonnet** | `config` (interactive), `init`, `setup`, auto-route confirmation, pipeline orchestration |
| **Reasoning** — analysis, planning, orchestration | **sonnet** (escalate to **opus** when budget allows) | `plan`, `forecast`, `run`, strategy execution, code review, problem solving |

### How to Apply

For haiku-eligible commands, delegate via Agent tool:
```
Agent tool: { model: "haiku", description: "xm: [command]", prompt: "Run: [bash command]" }
```

### Principle

> If the output is determined by a script (not by LLM reasoning), use haiku.
> The model is a messenger, not a thinker — pay messenger rates.

### Guardrail

Never route to haiku if the task involves: analysis, code generation, review, planning, evaluation, or multi-step orchestration. If detected, warn and escalate to sonnet. See `xm/skills/kit/SKILL.md` Model Guardrail for full rules.

### Cost-Aware Model Routing

Model selection follows a 3-level priority chain:

```
model_overrides → profile → fallback
```

| Priority | Source | Description |
|----------|--------|-------------|
| 1 | `model_overrides` | Explicit per-role config — always wins |
| 2 | profile | `economy` / `default` / `max` setting (legacy `balanced`/`performance` auto-remapped) |
| 3 | fallback | Hard-coded safe defaults |

**Config keys:**

| Key | Description | Example |
|-----|-------------|---------|
| `budget.window_hours` | Rolling window for spend tracking (default: 24h) | `48` |
| `budget.projects` | Per-project budget caps | `{"my-project": {"max_usd": 2.0}}` |

Each `task_complete` event records `model`, `role`, `cost_usd`, `cost_source`, `quality_score`, and a `correlation_id` (format: `ce-XXXXXXXX`) for observability. `cost_usd` is an estimate (`cost_source: "estimate"`) and is 0 when no estimate was supplied: per-agent token usage is not exposed in-session, so no event has carried an actual cost yet, and `xm build metrics` reports that coverage as `0% actual`. Agent spans (`agent_step` rows in `.xm/traces/`) are written by the trace-session hook with role, model, and duration, but without tokens. Routing does not learn from these samples: single-profile routing rarely produces the multi-model samples per role that learning would need, so use `model_overrides` for deliberate per-role choices.

## Edit Policy

**NEVER edit files under `xm/skills/` directly.** That directory is the marketplace copy — a build artifact.

- Always edit the **source** SKILL.md in each plugin's own directory (e.g., `x-solver/skills/solver/SKILL.md`)
- The release process (`/x-release`) copies source → `xm/skills/`
- If you edit the marketplace copy, the change will be overwritten on next release and the source will remain stale

| Path | Role | Editable? |
|------|------|-----------|
| `x-solver/skills/solver/SKILL.md` | Source | **YES** |
| `xm/skills/solver/SKILL.md` | Marketplace copy | **NO** |

This applies to every plugin that `scripts/sync-bundle.sh` mirrors into `xm/skills/` (the plugin loop under `=== Syncing SKILL.md files ===` is the source of truth; 18 `x-*/skills/*/SKILL.md` sources at present). Skills that exist only under `xm/skills/` (batch, what-if, handoff, handon, inbox, kit, land, later, local-fix, mutate, ship, toss, what-if-loop, write, writing-muse) are xm-native and are edited in place.

**Enforcement:** `.claude/hooks/block-marketplace-copy.mjs` is wired as a PreToolUse hook in `.claude/settings.json` and will deny any Edit/Write/MultiEdit/NotebookEdit targeting a marketplace copy. If you see a block, follow the source path in the error message and re-run `scripts/sync-bundle.sh` when done. The hook finds the source with `.claude/hooks/marketplace-copies.mjs`, and it also covers modules that one plugin copies from another, such as `x-panel/lib/x-build/`. `test/block-marketplace-copy.test.mjs` compares it with the output of `scripts/sync-bundle.sh --check` and fails when a new synced file is not blocked.

## Lessons (x-humble)
<!-- Section managed by x-humble. Manual editing allowed. -->
- STOP: Editing `xm/skills/` SKILL.md files directly. Always edit source directory first. (L4, confirmed 2 times, 2026-04-08)
- STOP: Silencing errors in user-facing CLI paths with `2>/dev/null`, `|| true`, or `set -e` silent exits. Show failures so they can be fixed — dashboard has regressed this way ≥3 times. (L6, confirmed 1 time, 2026-04-20)
- STOP: Hardcoding per-file lists in bundle/sync scripts. Mirror plugin `lib/` and `public/` wholesale so new files ship automatically. (L8, confirmed 1 time, 2026-04-20)
- START: Before editing any SKILL.md, verify the file path is in the source directory, not marketplace copy. (L5, confirmed 2 times, 2026-04-08)
- START: After `release commit --push`, run `git show HEAD --stat` and verify every file the commit message claims is in the diff. (L7, confirmed 1 time, 2026-04-20)
- START: Before shipping any numeric threshold / gate / tiebreak in eval or aggregator logic, write a small deterministic simulator that evaluates the rule across plausible input distributions, and pick values from simulation — not judgment. Example: x-eval Tier 1 spec initially proposed `0% pass` as broken-task signal; simulation revealed 35% false-alarm rate on merely-weak strategies (k=3, threshold 7.0). Adding `AND avg < 4.5` gate (simulator-derived) dropped false-alarms to 0% while keeping 100% true-positive detection. σ-aware recommendation tiebreak (picks lower-σ among pass^k=1) also came from simulation: 94% picks reliable vs 0% with Score/$-only. (L9, confirmed 1 time, 2026-04-21)

## Project Structure

- `xm/` — core plugin (shared config, cost engine, DAG)
- `x-build/` — project lifecycle harness
- `x-op/` — strategy orchestration (17 strategies)
- `x-agent/` — agent primitives (fan-out, delegate, broadcast)
- `x-solver/` — structured problem solving
- `x-eval/` — output quality evaluation
- `x-review/` — code review orchestrator
- `x-trace/` — execution tracing
- `x-memory/` — cross-session decision memory
- `x-humble/` — structured retrospective
