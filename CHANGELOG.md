# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

Plugins are versioned independently; the authoritative per-plugin version lives
in `.claude-plugin/marketplace.json`. Dated sections below group the plugin
bumps shipped in each marketplace release.

## [Unreleased]

## [2.63.0] - 2027-01-02

### Added

- **x-build:** in a plan with lanes, `xm build progress next` names the completed tasks whose work is not in the checked-out branch. The `--json` output lists them in `missing_work`. `done` and the exit code do not change.

### Changed

- **x-build:** in a plan with lanes, `progress start`, and `progress verify` of a task with `contract_deps`, exit 1 when the checked-out branch does not have the work of an earlier task that the task needs.
- **x-build:** `progress verify` and `progress merge` run each check command in its own session. A command that asks for a password on the terminal, such as `sudo`, can fail.
- **x-build:** commit and merge hooks that run during a lane merge no longer have a 30-second limit.

### Fixed

- **x-build:** an expected file that git ignores no longer disappears with its lane after the merge. `verify` and `merge` refuse the lane and print the command that adds the file.
- **x-build:** a rename in a lane is checked by its old name too, so it can no longer delete a file outside `expected_files`.
- **x-build:** a merge lock that a killed merge left no longer blocks later merges when another process has its pid, and two merges can no longer take the lock at once.
- **x-build:** a check command that reaches its time limit is stopped together with the processes that it started.
- **x-build:** a lane update that a hook rejects is no longer reported as a merge conflict. If files were edited during the update, the lane stays as it is, and the error names the files and the command that drops the edits.
- **x-build:** lanes work when git prints more than 1 MiB, such as a long list of untracked files.

Plugin versions: xm 2.63.0, x-build 3.33.0.

## [2.62.0] - 2027-01-02

### Added

- **xm:** `/xm:what-if-loop` without a topic asks for the topic, searches once, and asks whether to run one challenge, several, or all of them. Only the chosen challenges run.
- **xm:** `xm inbox dedupe` lists reopened copies of archived inbox items. `--yes` removes them. A copy with its own pin also needs `--pin-completed <pin-id>`.

### Changed

- **xm:** `take`, `resolve`, and `drop` on an archived item say how and when it was closed instead of reporting that it does not exist. The exit code stays 1.
- **xm:** `xm inbox remote-status` in the sending project writes the delivery pin and the receiver's state to the outbox. A toss that the receiver took, resolved, or dropped is no longer reported as undelivered.

### Fixed

- **xm:** inbox items that were archived 30 days after they were closed no longer come back as open, and their receipts can still be retried and recorded.
- **xm:** `resolve` and `drop` refuse a reopened copy of a closed item, so the sender does not get a second, contradicting receipt.
- **xm:** parallel inbox commands no longer undo a recorded receipt delivery while old items are archived.

Plugin versions: xm 2.62.0.

## [2.61.0] - 2027-01-02

### Added

- **xm:** `/xm:what-if-loop` and `xm what-if loop` run many challenges after one approval. Each round uses a new agent in its own worktree and a recorded verdict. The loop stops at a round or time limit, after three rounds in a row without a new defect or improvement, or after two errors in a row.
- **xm:** `/xm:what-if` searches a repository for hidden speedups and for rules that the code depends on but no test or type enforces.

### Changed

- **x-memory:** `save` and `forget` write nothing and exit with code 1 when they cannot get the lock within 2.5 seconds. They used to print a warning and save without the lock.
- **x-memory:** `import` exits with code 1 when an entry was not saved.
- **x-build, x-dashboard, x-panel:** the lock of a dead process is reclaimed after 1 second instead of 10.

### Fixed

- **x-memory:** entries are no longer lost when several processes save at the same time. The index backup is written before the index is replaced.
- **xm:** the installer prints the whole `--list` output to a slow pipe.

Plugin versions: x-build 3.32.2, x-dashboard 2.18.6, x-memory 2.1.6, x-panel 0.24.5, xm 2.61.0.

## [2.54.2] - 2026-12-01

### Changed

- **xm:** `xm:ship` runs only when you type `/xm:ship`. The skill sets `disable-model-invocation: true`, so Claude no longer selects it through the Skill tool. A bare `/ship` stays with Claude Code's built-in command.

Plugin versions: xm 2.54.2.

## [2.41.2] - 2026-10-18

### Added

- **x-review:** `prepare` and `run` accept `--review-plan-file` for functional groups, shared context, and a manifest-bound plan hash.

### Fixed

- **x-review:** explicit plans reject false-valued JSON, stale target hashes, incomplete file assignments, and groups that exceed the token budget.

Plugin versions: x-review 2.16.0, xm 2.41.2.

## [2.34.0] - 2026-10-04

### Added

- **xm:** `xm relay chat` switches between existing Codex threads and background Claude CLI sessions through tmux.
- **xm:** relay messages include sender addresses and reply command examples. Exact Codex UUIDs use direct lookup.

### Fixed

- **xm:** relay validates daemon responses, deduplicates thread inventories, and preserves messages that start with hyphens.
- **xm:** chat detaches only the client that presses `q`.
- **xm:** reply instructions validate addresses and construct fixed commands instead of executing received command strings.
- **xm:** trace hooks serialize abandoned session claim recovery.
- **x-build:** optional Low review fixes require verification against the current file bytes.
- **x-build:** batch verification detects incompatible merge responses before topic merges and records Git diagnostics and recovery instructions.
- **x-humanize, xm:** Korean prose guidance preserves meaning, tense, and uncertainty.

Plugin versions: xm 2.34.0, x-build 3.17.0, x-humanize 0.6.0.

## [2.32.1] - 2026-10-02

### Fixed

- **xm:** README writing now checks for generic, repetitive prose and mismatched opening headings such as `Why` / `왜 필요한가`; `audit` reports them, while `create` and `improve` use headings that fit the actual content.

## [2.32.0] - 2026-10-02

### Added

- **xm:** `/xm:write readme audit|create|improve` checks README structure, first-run guidance, and factual claims against repository evidence, then creates or revises repository README files when requested.

## [2.27.1] - 2026-09-17

### Fixed

- **xm:** the dispatcher picks the newer of the Codex global bundle and the Claude marketplace cache instead of always preferring the bundle. A bundle left untouched while the Claude plugin updated on its own shadowed the newer cache for every cwd outside the source repo, so the terminal CLI silently ran code several releases old. A tie keeps the bundle, and a bundle that cannot state its version no longer outranks a cache that can
- **xm:** every cache lookup in the dispatcher picks the highest version directory instead of the most recently modified one. `ls -td | head -1` answers "most recently touched," which matches "newest release" only by luck: `xm update` rewrites files inside cache directories and a filesystem restore rewrites mtimes wholesale, and either can promote an older version. The two orderings happen to agree on the caches checked, so this closes a latent mismatch rather than an observed one
- **xm:** `xm install` requires a root to carry the plugin manifest and the SKILL checksum registry beside `skills/`, not just `skills/` itself. The Codex bundle now mirrors `skills/` for its own runtime reads, and without this the dispatcher would have handed install-cli a root missing the release metadata it reads from there
- **install:** the vendor bundle mirrors `xm/skills/` beside `xm/lib/`, so an installed target has the same two-tree layout as the Claude plugin cache. Mirroring only `lib/` left `review-lifecycle.mjs` importing `../skills/review/scripts/*.mjs` from a directory that was never created — every `xm review` invocation resolved through a vendor bundle died with `ERR_MODULE_NOT_FOUND`, and the lens prompts it reads by path were missing for the same reason

## [2.27.0] - 2026-09-16

### Added

- **build:** `xm mutate --diff` names any untracked file a supported tool would have claimed, in the output and under `untracked_files` in the report, because a diff cannot see a new file and it would otherwise drop out of a run that looks complete
- **build:** `xm mutate --diff` records surviving mutants in the attention queue against HEAD, but only when every changed file is committed; with uncommitted edits in the change set it records nothing and says so, because the row would otherwise name a commit that does not contain the mutated code
- **recall:** `xm recall list --type mutate` indexes mutation reports from both paths — diff runs under `.xm/review/mutate-diff/` and task runs under `.xm/review/mutate/<project>/` — and marks a run `partial` when any language could not run

### Fixed

- **build:** a surviving mutant keeps its column in the attention-queue operator, so two mutants on one line no longer collapse into a single row (cargo-mutants reports both `&&` → `||` and `>` → `>=` as `BinaryOperator`)

## [2.26.0] - 2026-09-16

### Added

- **build:** `xm mutate --diff <base>` — mutation testing on the lines a branch changed, run by one external tool per language: cargo-mutants (Rust), StrykerJS (JS/TS), gomutants (Go), Muter (Swift). Outcomes normalize to `killed` / `survived` / `timeout` / `unviable` / `no_coverage`, and reports land in `.xm/review/mutate-diff/`
- **build:** a language whose tool or configuration is missing reports `unavailable` — with an install command for a missing tool, and the file to create for a missing configuration — instead of falling back to a built-in engine. The command exits 1 and the other languages stay valid

### Changed

- **build:** `xm mutate` is the diff entry and `xm build mutate` is the task entry (`--list`, `--task`); neither accepts the other's flags
- **build:** `xm build mutate --task` takes its target files from the task's diff instead of `expected_files`, and needs a recorded `base` or `--base <ref>`
- **build:** `--timeout-ms` is the whole-run ceiling (default 30 minutes, bounded by the Node timer limit), and `--max-mutants` is removed because the external tool chooses the mutants for the changed lines
- **build:** mutation testing no longer rewrites files in place, so the workspace lock and the byte-restore path are gone; each tool mutates its own copy or overlay

## [2.25.2] - 2026-09-14

### Added

- **build:** mine git history for shipped defects — `attention --backfill --git` records `fix`/`revert` commits as escape rows and reports `test_pairing_rate`
- **build:** add `verify-tests`, which replays each paired fix commit's tests against its parent to check whether they catch the bug they shipped with

### Changed

- **build:** `attention --git` refuses a shallow clone instead of mining truncated history; run `git fetch --unshallow` first (CI checkouts are often shallow)
- **dashboard:** rank `shipped_defect` history rows and weight fixes that shipped without a test

### Fixed

- **build:** `attention --backfill --git` reports a window that matched no commits instead of exiting silently
- **build:** `mutate --list` reports a task with no supported target file before a missing worktree artifact
- **build:** `verify-tests` classifies load-only failures and runner errors correctly and refuses to write its report through a symlink

## [2.25.1] - 2026-09-11

### Fixed

- **review:** bind full-review budgets to stable operation identities and stop terminal automation from reopening exhausted runs.
- **review:** preserve validated sibling findings and canonical generated-target provenance across retries and finalization.
- **solver:** keep waiting for running agents within a phase wall deadline and require an explicit scope contract before expanding implementation work.

## [2.25.0] - 2026-09-11

### Added

- **build:** add attention queue and mutation testing

### Fixed

- **build:** mask keyword regex mutations
- **build:** avoid baseline mutation rewrites
- **build:** validate mutation snapshots
- **build:** reject mutation target alias races
- **build:** preserve mutation file metadata
- **build:** preserve concurrent mutation edits
- **build:** lock mutation workspaces
- **build:** isolate mutation execution
- **build:** secure mutation report tempfiles
- **build:** bind mutation runs to task worktrees
- **build:** harden mutation and attention release paths

## [2.23.5] - 2026-09-01

### x-solver 2.3.0 → 2.3.1

Self-review of the 2.3.0 release found 36 confirmed issues; 34 are fixed here, two are recorded as open decisions.

- `strategy set <s>` refuses to overwrite a run that has already started. It used to rewrite `strategy-state.json` wholesale, resetting the iteration count and dropping the extension budget, the repro record and every hypothesis — which made the extension cap, the repro gate and the refutation gate all bypassable with one command. `--reset` discards them on purpose.
- The worktree fingerprint hashes tracked content (`git diff HEAD`) rather than `git status --porcelain`. Path-and-status-letters left the digest unchanged when the fix edited a file that was already modified when the repro was recorded — the most common iterate case — so a real fix was rejected as "nothing changed". Untracked files are hashed separately, so the captured-output file the workflow itself creates no longer counts as a change. When git cannot answer, the run says the check did not run instead of recording it as passed.
- `verify` reads the repro record. A `reproduced` problem with no regression proof comes back `unverified` (`regression_proof_absent`), and an intermittent one with too few clean runs comes back `insufficient_clean_runs`. Previously `regression_proof` was written and read nowhere, so a run could record a reproduction, never re-run it, and close as solved. `--manual` cannot stand in for the re-run, which is checkable by execution.
- `close` refuses a verification that checked a different candidate or a different constraint set, and its summary records `repro_status`, `regression_proof` and `resolve_mode`, warning aloud when the root cause was never confirmed.
- Legacy verification records are re-judged from their stored `constraint_check` instead of their `passed` flag — that flag was produced by the two-valued rule 2.3.0 removed, so it said "passed" for exactly the states now called unverified. `close --force --reason` remains the migration path.
- `verify --manual` is refused when no candidate is selected, since the claim would name no solution.
- `repro verify` refuses an empty after-capture (absence of output is not absence of the failure) and validates `--exit-code` as a non-negative integer.
- `repro set` keeps the failure marker inside the stored evidence: the tail window re-centres on the marker rather than trimming it away after validating against the full text.
- `repro set --status unavailable` now actually sets `resolve_mode = 'narrow'`, which it had only claimed in prose.
- `--extend-iterations` takes 1..3, so one call cannot grant an unbounded budget while staying inside the two-extension cap, and a convergence early stop rolls back a budget it just granted instead of consuming an extension for a refused command. The early-stop message points at the exits that exist rather than at `resolve`, which the refutation gate refuses.
- `close --abandon` requires a summary and will not overwrite a problem that already reached a terminal state.
- Regression tests for the gate chain, run against a real git repository: the already-dirty-file case, the untracked-file-only case, the empty capture, the nonzero after exit code, the `repro set` phase gate, the strategy-set wipe, the stale verification, and the extension size limit.
- Docs corrected: `integrations.md` no longer instructs a backward `solve-advance --phase refine` the CLI refuses from `resolve`; the SKILL.md resolve bullet names `repro verify` instead of "exec proof"; the skill-audit rows record the post-split line counts.

## [2.23.4] - 2026-09-01

### x-solver 2.2.7 → 2.3.0

- `verify` now reports three verdicts (`passed` / `failed` / `unverified`) with exit codes 0/1/2. It previously counted an unscored hard constraint as a pass, because `null !== false`, and treated an empty hard-constraint list as a vacuous pass — both reported PASSED having checked nothing.
- `verify --manual` requires `--evidence`, rejects evidence that restates the claim, keeps the constraint check it overlays, and cannot overturn a constraint that was measured and failed.
- `close` is gated on a passed verification. `close --force --reason "..."` records `closed`, not `solved`; `close --abandon` records `abandoned`. Both states were declared and never assigned before.
- New `reproduce` phase leads the iterate strategy, with `repro set` / `repro verify` / `repro show`. The CLI checks the failure marker exists in the captured output, that it is gone afterwards, and that the working tree changed between the two — a "fix" that edits nothing is refused. `repro verify` takes no `--command`, so the recorded command cannot be swapped for an easier one. Intermittent failures get a clean-run count computed from the observed rate rather than chosen.
- `refine → resolve` requires a confirmed hypothesis that survived an independent refuter; `single-signal` is not enough. Mitigating without a known cause stays available through `--unconfirmed narrow --justification`.
- Exhausted iterations no longer resolve on the most likely unconfirmed hypothesis. Three terminating exits: narrow, extend (capped at two), abandon.
- The skill description now names bug diagnosis, so bug requests reach the skill-selection surface at all. Added the `Red Flags` section, a `<Boundary>` rule shared verbatim with x-op, and a post-resolve x-review hand-off. `commands/iterate.md` split out of `solve.md`, which was over the 500-line budget.

### x-op 2.5.0 → 2.6.0

- Auto-route splits the debug row: explanation requests (`왜` / `why` / `root cause`) stay with `hypothesis`, repair requests (`버그` / `고쳐줘` / `debug` / `failing test`) hand off to x-solver iterate. `hypothesis` names a cause and stops at a recommended verification method; it never applies or proves a fix.
- The problem-solving decision tree now forks on whether a fix is expected.

### xm 2.23.3 → 2.23.4

- `x-sync push` no longer transmits `.xm/**/repro/` — those files hold raw captured command output, which can carry tokens or customer data.

## [2.23.3] - 2026-08-31

### xm 2.23.2 → 2.23.3

- `install.sh` now compares each plugin's registry version against the refreshed marketplace version and calls `claude plugin update/install` only for the ones that actually differ. Measured on an isolated config where 17 of 18 plugins were already current, this cut the plugin phase from ~12.5s to ~2.5s (18 CLI calls → 1) with an identical end state. A plugin whose `installPath` is missing is reinstalled even when versions match, and an unreadable registry degrades to touching every plugin rather than silently reporting "current".
- The plugin loop stays sequential by design. `claude plugin install/update` rewrites the whole `installed_plugins.json` read-modify-write without holding a lock in this configuration, so running the calls concurrently loses registry entries: 12 parallel updates against a stale checkout left 2 plugins recorded at their old version while every process exited 0 and logged "updated from X to Y". The comment above the loop records this.
- `install.sh` now honours `CLAUDE_CONFIG_DIR` when locating the plugin registry, marketplace clone, and plugin cache, so those reads can be pointed at a throwaway config instead of the user's real `~/.claude`. The Codex install and the dispatcher still follow `$HOME`.
- The plan covers the union of the fetched marketplace and the local clone, and judges the `scope: user` registry record. Planning from the clone alone would drop a plugin it has not picked up yet — the clone is refreshed only on an update run — and indexing the first registry record would let a project-scope entry mask a stale user-scope install.

## [2.21.10] - 2026-08-28

### x-build 3.6.1 → 3.6.2

- Let a freshly initialized LGTM review close a preceding review-fix lifecycle only after triage and lifecycle receipts are bound to the new review snapshot. Bound reviews retain their host-context evidence requirement (`x-build/lib/x-build/verify.mjs`).

### x-panel 0.22.0 → 0.22.1

- Restrict injected reviews to frozen chunks of at most three diff files, including quoted Git paths; forbid repository exploration and begin JSON findings synthesis at half of the 12-command budget.
- Apply matching idle and wall-clock caps across both review rounds, enforce the same limits and strict JSON contract in preflight, and clean up provider process groups into a terminal `interrupted` state.

### x-review 2.6.1 → 2.6.2

- Require cross-vendor panel reviews to chunk targets to the bounded three-file contract and document the command-budget synthesis rule.

### xm 2.21.9 → 2.21.10

- Bundle the bounded panel review, native-provider cross-vendor configuration, Review-Fix Gate lifecycle receipt, synchronized skills, and regression coverage.

## [2.21.9] - 2026-08-28

### Fixed

- **review:** improve planner CLI diagnostics

## [2.21.9] - 2026-08-28

### x-review 2.6.0 → 2.6.1

- Report unsupported planner options, missing values, and invalid numeric bounds with actionable diagnostics instead of a generic usage line. Common mistakes now point to `--max-profiles`, `--filtered-target`, and `--chunks-dir` (`x-review/skills/review/scripts/plan-review.mjs`).
- Add CLI contract coverage for `--run-dir`, `--agent-max-count`, `--json`, missing `--target`, missing option values, and invalid profile counts (`test/x-review-report-contract.test.mjs`).

### xm 2.21.8 → 2.21.9

- Bundle the updated x-review planner and synchronized skill checksum registry for installed users.

## [2.21.8] - 2026-08-27

### x-build 3.6.0 → 3.6.1

- Make `xm build handoff` race-safe: serialize concurrent writers, atomically replace the canonical `SESSION-STATE.json`, preserve existing file modes, roll back observed partial commits, and keep `HANDOFF.md` as a stable pointer to the canonical JSON.
- Correlate mem-mesh completion and skip operations with a per-handoff token so stale or concurrent callers cannot overwrite a newer pending mirror.

### x-recall 0.1.5 → 0.1.6

- Materialize rich tool-neutral handoff prose as `.xm/build/HANDOFF.summary.md`, leaving canonical `HANDOFF.md` as the stable JSON pointer.

### xm 2.21.7 → 2.21.8

- Bundle the handoff persistence, mirror correlation, and recall changes. x-sync now regenerates the canonical `HANDOFF.md` pointer whether a pulled remote state wins or the newer local state is retained.

## [2.21.2] - 2026-08-26

### Fixed

- **release:** add the missing `2.21.1` history entry so the published version and changelog remain auditable after correcting the duplicate `2.21.0` heading.

## [2.21.1] - 2026-08-26

### Fixed

- **release:** remove the duplicate `2.21.0` summary inserted while shipping and retain the detailed per-plugin release notes as the canonical entry.

## [2.21.0] - 2026-08-26

### x-build 3.4.2 → 3.5.0

- Add evidence-gated adaptive execution. `xm build route decide/start/verify/finish/status/abandon/report` routes only bounded, independently verifiable work directly; receipts bind the baseline commit, expected files, deterministic gates, byte hashes, elapsed time, and actual cost events (`x-build/lib/x-build/adaptive-routing.mjs`).
- Add `xm build route prove`, which fails closed unless benchmark and blind-review artifacts provide at least 10 exact pairs per fixture, complete verification, no adaptive quality losses, at least 20% p50 cost savings, and at least 15% p50 latency savings (`x-build/lib/x-build/adaptive-proof.mjs`, `scripts/benchmark-execution-harness.mjs`, `scripts/blind-quality-rate.mjs`).
- Preserve direct failures as planned-only evidence, require clean fallback execution, protect unrelated dirty work and symlink boundaries, and exclude manually reported outcomes from routing decisions.

### x-plan 0.2.1 → 0.3.0

- Add structured `failure_modes` to PlanEnvelope normalization, validation, rendering, and schema. Executable plans enumerate pathological inputs with mitigation and verification while legacy envelopes remain valid (`x-plan/lib/x-plan/`).
- Carry failure modes through x-build import into PRD section 7.5 and task stress criteria so execution receives the robustness prescription instead of leaving it in planner prose (`x-build/lib/x-build/plan-import.mjs`).

### x-review 2.4.0 → 2.5.0

- Replace the fixed review line limit with token-budgeted frozen-target chunks split by file, hunk, then line range. Every selected profile × chunk report is required before synthesis (`x-review/skills/review/scripts/plan-review.mjs`).
- Bind reports to the complete frozen target and each chunk hash, reject unsafe paths and incomplete file coverage, and fail closed when the top-level manifest hash does not match the target bytes (`x-review/skills/review/scripts/validate-reports.mjs`).

### xm 2.20.4 → 2.21.0

- Bundle adaptive execution receipts and proof, PlanEnvelope failure modes, token-budgeted review chunking, synchronized skill contracts, and regression coverage for installed Claude and Codex users.

## [2.20.4] - 2026-08-25

### Fixed

- **x-build:** identify the bridge's own plan artifact instead of scanning `.xm/plan` by mtime. The 2.20.3 fix made every pre-existing artifact a candidate, so a concurrent writer touching an unrelated envelope during delegation could get its plan compiled into the project (and overwrite PRD/tasks/steps under `--replace`). `xm build plan` now resolves `--session <id>` directly and otherwise falls back to the new-entry rule, which also removes the dependence on filesystem mtime resolution.
- **x-build:** stop claiming a missing artifact on x-plan modes that never persist one. `--recommend`, `--validate` without `--persist`, and `--no-save` return 0 without saving, and the diagnostic blamed `--output`/`--no-save` for runs that passed neither.
- **x-build:** point the already-imported blocker at `--replace`. It reused the generic advisory, which suggested `xm build import-plan <path>` — a command that refuses the same case with exit 2.
- **x-build:** drop the duplicated import summary on `--json` runs; `cmdImportPlan --quiet` already reports the result on stderr.

## [2.20.3] - 2026-08-25

### Fixed

- **x-build:** import a resumed x-plan session. Artifact discovery compared directory names only, so the Standard/Ultra path — which finalizes with `--session <id>` and rewrites `envelope.json` in place — never looked like a new artifact and the executable plan was skipped silently. Discovery now compares each entry's envelope mtime against a pre-delegation snapshot.
- **x-build:** keep `xm build plan --json` stdout a single parseable document. The import report was appended after x-plan's JSON payload; `cmdImportPlan` gained a `--quiet` mode that the bridge uses for `--json` runs, and the summary goes to stderr.
- **x-build:** exit 0 when a plan is saved but not imported because the project already has plan artifacts. That case fell through to `cmdImportPlan` and exited 2 while every other skip reason exited 0, so callers read a successful plan as a failure. Re-run with `--replace` to overwrite.
- **x-build:** report when no new plan artifact is found instead of exiting silently. `--output` and `--no-save` write outside `.xm/plan`, which previously produced no output at all.
- **x-build:** emit `action: "legacy-plan"` from `next`. `resolveNext` still returned `action: "plan"`, and `cli-skill-protocol.md` routed that action to `$XMB plan "goal"` — the alias that no longer writes a PRD, leaving the Plan gate blocked.

### Changed

- Document the auto-import preconditions in both READMEs: an x-build project in the Research or Plan phase, and `--replace` to overwrite existing plan artifacts.

## [2.20.2] - 2026-08-25

### Added

- **x-build:** `xm build plan --replace` overwrites existing plan artifacts when importing; `--no-import` saves the plan to `.xm/plan` without touching the project.

### Changed

- **x-build:** make x-plan the single planning engine. `xm build plan` delegates to x-plan, and an executable PlanEnvelope is compiled into the current project through `import-plan` (PRD, tasks, steps, Plan phase). A draft plan is saved to `.xm/plan` and reported as not imported, with the concrete reason. `xm build legacy-plan` preserves the former PRD/task/phase planner as an explicit compatibility path.
- **x-build, x-dashboard:** retarget the PRD-missing and next-step hints in `phase`, `next`, `status`, `verify`, and the dashboard PRD empty state to `xm build legacy-plan`. They previously named a command that no longer produces a PRD, so following them left the Plan gate blocked.
- Rewrite the English and Korean public documentation around the lean default workflow: repository evidence → x-plan → sequential native execution → risk-based validation. Phase, worktree, task-check, and meta-gate features are documented as legacy opt-ins rather than defaults.

### Removed

- **x-build (breaking):** `xm build plan --global` is refused with exit 2. x-plan resolves its own repository root, so the plan artifact and the x-build project would land in different trees. Use `xm plan` in the target repository, or `xm build legacy-plan --global`.

## [2.20.0] - 2026-08-25

### Added

- **xm:** add conflict-aware scheduling and scope-aware plan parsing

### Changed

- **build:** default to lean native execution

## [2.20.0] - 2026-08-25

### x-build 3.2.5 → 3.3.0

- Replace the default phase-heavy execution harness with a lean repository-evidence → single-plan → native-execution workflow after live A/B runs showed no pass-rate gain and higher wall-clock cost for the harness. Legacy phase, worktree, task-check, review-group, and quality-gate commands remain explicit compatibility opt-ins (`x-build/skills/build/SKILL.md`).
- Add execution principles that prefer the smallest sufficient change, require observable and tested reasons for fallbacks, challenge whether the requested method serves the user's actual goal, default to sequential work, and select validation by concrete change risk instead of running test/lint/build/review as a ritual (`x-build/lib/x-build/tasks.mjs`).
- Add deterministic native PlanEnvelope import and conflict-aware batch compilation for operators who explicitly retain the legacy execution surface, including safe expected-file metadata, dependency compilation, and untrusted validation-command handling (`x-build/lib/x-build/plan-import.mjs`, `x-build/lib/x-build/worktree-shared.mjs`).
- Add a reproducible live execution benchmark covering independent and shared-file fixtures so future harness claims can be tested against native execution rather than inferred from structural replay (`scripts/benchmark-execution-harness.mjs`).

### x-plan 0.1.2 → 0.2.0

- Ground plans in the user's underlying goal, reject unjustified fallbacks and unnecessary machinery, use sequential execution by default, and select only validation that directly observes a named risk (`x-plan/skills/plan/SKILL.md`).
- Parse structured requirements, validation commands, and repository paths into safer executable PlanEnvelopes while preserving unresolved questions and disagreements (`x-plan/lib/x-plan/core.mjs`).

### xm 2.19.2 → 2.20.0

- Bundle the lean build and planning contracts, native plan importer, conflict-aware scheduling compatibility surface, synchronized skill metadata, and regression coverage.

## [2.19.2] - 2026-08-24

### x-build 3.2.4 → 3.2.5

- Select a concrete `light`, `standard`, or `deep` build profile from explicit input, saved project state, and deterministic repository risk signals, removing the legacy null-profile path while preserving fail-safe deep routing for greenfield and high-risk work.
- Record profile provenance, phase gate wait time, run wall-clock duration, quality command duration, and exact evidence reuse failures so build latency can be attributed without weakening snapshot checks.
- Align the build skill's Research and Quick Mode instructions with the adaptive profile contract so automatic `light` routing no longer conflicts with confirmation-only legacy rules.

### x-plan 0.1.1 → 0.1.2

- Add side-effect-free `xm plan --recommend --json` mode selection with bounded local-change detection, broad-scope protection, and explicit-only Ultra routing.
- Reuse persisted session modes without another prompt, preserve explicit mode/model precedence, reject unsafe session paths, and reject incompatible `--recommend --validate|--persist` combinations.

### xm 2.19.1 → 2.19.2

- Bundle the adaptive build/plan routing, latency telemetry, synchronized skill contracts, updated checksums, and regression coverage for broad-scope, session-resume, and machine-CLI behavior.

## [2.19.1] - 2026-08-21

### Added

- **plan:** add interactive planning modes

## [2.19.1] - 2026-08-21

### x-plan 0.1.0 → 0.1.1

- Replace JSON-only output with readable Markdown plans while retaining validated PlanEnvelope artifacts, so people can review plans without sacrificing machine-readable state (x-plan/lib/x-plan-cli.mjs, x-plan/lib/x-plan/artifact.mjs, x-plan/lib/x-plan/render.mjs).
- Add explicit Quick, Standard, and Ultra workflows. Quick preserves the deterministic scaffold; Standard adds repository evidence, a bounded interview, critique, executable-plan gates, and resumable session artifacts; Ultra requires that Standard context before multi-model synthesis (x-plan/skills/plan/SKILL.md, x-plan/lib/x-plan/ultra.mjs).
- Preserve interactive AskUserQuestion capability in generated Codex skills and refresh Claude/Codex plugin metadata for the new planning contract (xm/lib/install/transform/codex.mjs, x-plan/.claude-plugin/plugin.json, x-plan/.codex-plugin/plugin.json).

### x-recall 0.1.4 → 0.1.5

- Index both legacy flat Quick plans and resumable Standard/Ultra session directories, rendering plan.md when available so cross-session recall follows the new artifact layout (x-recall/lib/x-recall/scan.mjs).

### xm 2.19.0 → 2.19.1

- Bundle the three-mode x-plan workflow, session persistence, recall support, updated aliases, Codex interaction metadata, and regression coverage (xm/skills/plan/SKILL.md, xm/lib/x-plan/, xm/lib/x-recall/scan.mjs, xm/commands/xm-plan.md).

## [2.19.0] - 2026-08-21

### x-build 3.2.3 → 3.2.4

- Keep Claude and Codex plugin manifests on one version during release bumps, preventing `x-plan` packaging drift (`x-build/lib/x-build/release.mjs`).

### x-panel 0.21.0 → 0.21.1

- Stop stateless fallback after a Codex reviewer reaches `command_budget`, so the configured cap cannot be bypassed by retrying the same review (`x-panel/lib/x-panel/adapters.mjs`).

### x-plan 0.1.0

- Add the standalone JSON-only `PlanEnvelope v1` planner with literal, file, stdin, validation, deterministic normalization, task dependency checks, and stable compact/pretty output (`x-plan/lib/x-plan/`).
- Add opt-in `--mode ultra` synthesis across multiple panel model slots, including bounded concurrency, process-tree timeout cleanup, provenance, disagreement preservation, ID remapping, and executable-plan safety invariants (`x-plan/lib/x-plan/ultra.mjs`, `x-plan/lib/x-plan/synthesize.mjs`).
- Publish native Claude and Codex plugin manifests and expose `$xm-plan`, `/xm-plan`, `/xm:plan`, and `xm plan` entry points (`x-plan/.claude-plugin/plugin.json`, `x-plan/.codex-plugin/plugin.json`, `xm/commands/xm-plan.md`).

### xm 2.18.0 → 2.19.0

- Bundle `x-plan`, route `xm plan`, and install the managed `/xm-plan` alias while preserving and restoring an existing user-owned command (`xm/scripts/xm`, `xm/scripts/setup-global.mjs`).
- Rebundle the release and panel fixes with deterministic regression coverage for schema validation, synthesis, aliases, Windows cleanup, and dual-manifest versioning.

## [2.18.0] - 2026-08-21

### x-build 3.2.2 → 3.2.3

- Register `panel.command_budget` in the shared config schema so operators can tune the Codex review command cap without an unregistered-key warning (`x-build/lib/config-schema.mjs`, `x-build/lib/shared-config.mjs`).

### x-panel 0.20.6 → 0.21.0

- Bound Codex review exploration with a configurable completed-command budget (default 12). Raw and streaming providers stop with typed `command_budget` before a reviewer can spend the full wall-clock cap without producing a valid contract; bounded prompts begin final JSON synthesis after 6 commands (`x-panel/lib/x-panel/adapters.mjs`, `x-panel/lib/x-panel-cli.mjs`).
- Distinguish semantic progress from byte activity. `panel watch` now reports command usage, valid-contract state, attempt number, provider freshness, idle deadline, and hard-cap remaining (`x-panel/lib/x-panel-cli.mjs`).

### x-review 2.3.5 → 2.4.0

- Limit failed provider recovery to one strict-subset retry. The retry helper copies complete frozen diff sections only for exact target paths named in failure evidence; unsafe, full-target, and repeated retries fail closed as `Review incomplete` (`x-review/skills/review/scripts/retry-target.mjs`).

### xm 2.17.0 → 2.18.0

- Rebundle bounded review execution, progress telemetry, retry policy, config registration, and deterministic regression coverage for installed `xm panel` and `xm review` users.

## [2.17.0] - 2026-08-21

### x-build 3.2.1 → 3.2.2

- Bind host review-fix decisions to the same canonical review context used by reviewers. The gate now requires finding-level context references, invariant and acceptance evidence, and a matching recomputed digest before authorizing or closing fixes, so stale or altered intent cannot silently pass (`x-build/lib/x-build/verify.mjs`).
- Recover stale group-check locks and carry explicit long-check timeout settings through task execution, preventing crashed checks from wedging later verification runs (`x-build/lib/x-build/tasks.mjs`, `x-build/lib/x-build/phase.mjs`).

### x-review 2.3.4 → 2.3.5

- Add a bounded, allowlisted review context contract for goals, invariants, constraints, non-goals, and acceptance checks. Every reviewer report must echo the canonical hash, while source coverage and review-fix artifacts preserve the same provenance (`x-review/skills/review/scripts/context-contract.mjs`, `x-review/skills/review/scripts/validate-reports.mjs`).
- Reject duplicate context IDs across all sections so host evidence cannot ambiguously refer to both an invariant and an acceptance check.

### x-panel 0.20.5 → 0.20.6

- Carry the trusted review context separately from untrusted target text through native and cross-model review prompts, and persist the verified digest in panel verdict and status artifacts (`x-panel/lib/x-panel/context-contract.mjs`, `x-panel/lib/x-panel-cli.mjs`).

### xm 2.16.8 → 2.17.0

- Rebundle the context-bound review pipeline and host verification gate so installed `xm review`, `xm panel`, and `xm build verify-review-fix` share one tamper-evident intent contract (`xm/skills/review/`, `xm/lib/x-panel/`, `xm/lib/x-build/`).

## [2.16.7] - 2026-08-20

### x-panel 0.20.3 → 0.20.4

- `xm panel status --watch` now prints the full `provider:model` slot label instead of the bare provider name, so concurrent slots fronted by one provider (for example `codex:gpt-5.6-sol` and `codex:glm-5`) stay distinguishable in the model list (`x-panel/lib/x-panel-cli.mjs`).

### xm 2.16.6 → 2.16.7

- Rebundle the x-panel watch label fix so installed `xm panel status --watch` separates multiple model slots served by the same provider (`xm/lib/x-panel-cli.mjs`).

## [2.16.6] - 2026-08-20

### x-panel 0.20.2 → 0.20.3

- Preserve completed review contracts when a model reaches the wall-clock cap instead of discarding valid findings as an empty failure. Explicit single-model recovery runs can now retry only the failed slot, while `panel.timeout_max_s` bounds automatic runs and an explicit `--timeout` retains its derived absolute cap (`x-panel/lib/x-panel/adapters.mjs`, `x-panel/lib/x-panel-cli.mjs`).
- Make long reviews observable without confusing a live orchestrator heartbeat with provider progress. `xm panel status --watch` now separates provider silence, idle time remaining, orchestrator heartbeat freshness, and absolute cap remaining (`x-panel/lib/x-panel-cli.mjs`).

### xm 2.16.5 → 2.16.6

- Rebundle the x-panel recovery and progress signals so installed `xm panel` commands can recover one failed model and distinguish a quiet remote provider from a stalled local run (`xm/lib/x-panel-cli.mjs`, `xm/lib/x-panel/adapters.mjs`).

## [2.16.5] - 2026-08-19

### x-review 2.3.3 → 2.3.4

- Delegate transport failures such as `Broken pipe` no longer override complete review artifacts. x-review now validates `reports/*.json` first, enters synthesis when `validation.json.ok` proves N/N coverage, and limits request-id recovery or fresh re-dispatch to report ids that remain missing or invalid.

### xm 2.16.4 → 2.16.5

- Rebundled the x-review artifact-first recovery contract and refreshed installation checksums so installed review skills preserve completed reports after a transport failure.

## [2.16.4] - 2026-08-19

### x-dashboard 2.16.1 → 2.16.2

- Activity now defaults to live-first, freshest-heartbeat ordering with `Active first`, `Latest`, and `Project name` sort modes plus `All`, `Live only`, and `Problems` filters. Choices persist locally, heartbeat age is visible, and SSE events refresh the view immediately.
- Reduced the cross-workspace polling payload by omitting provider stdout/stderr tails from the aggregate API; detailed run pages retain full output. In the measured 14-workspace fixture this reduced the response from 568 KB to 104 KB while keeping 12–16 ms response time.

### x-review 2.3.2 → 2.3.3

- Headless and delegated review invocations now degrade to a bounded single-pass `correctness` + `risk` review instead of attempting unavailable fan-out and waiting indefinitely. Normal fan-out stops after three consecutive empty waits and reports incomplete coverage.

### xm 2.16.3 → 2.16.4

- Rebundled the Dashboard and review fixes. x-sync pull now canonicalizes humble lessons to `humble/lessons/L{N}.json`, deduplicates compounded machine suffixes without inflating confirmation counts, and migrates already polluted stores during the next pull.

## [2.16.3] - 2026-08-19

### x-panel 0.20.1 → 0.20.2

- Fixed `xm panel watch` being interpreted as a literal review target. It is now a read-only alias for `xm panel status --watch`, so monitoring never fans out model calls or triggers provider permission prompts.
- Hardened parallel review execution: unique run ids prevent lens artifacts from overwriting each other, session fallback and signal retry share one wall-clock/spawn budget, real child signals replace stderr substring guesses, and same-provider model slots report multi-model rather than cross-vendor provenance.

### xm 2.16.2 → 2.16.3

- Rebundled the x-panel fixes and updated the panel skill, English/Korean usage docs, and installation checksums so installed dispatchers expose the safe `watch` alias.

### xm 2.5.2 → 2.6.0

- Added native Codex Plugin packaging in `xm/lib/install/`: installs bundled Skills and a semantic marketplace entry while keeping searchable `$xm-<skill>` aliases, so users can discover `$xm-op` and invoke the namespaced `$xm:op` form after plugin registration.
- Replaced the legacy Codex prompt/dispatcher compatibility path and hardened migrations: stale `AGENTS.md` cleanup now preserves blocks still owned by Antigravity, and generated plugin manifests accept complete SemVer prerelease + build versions.

### dashboard 2.4.4 → 2.4.5

- Surface nested workspaces. `scanWorkspaces` no longer stops at the first `.xm/` it finds — it registers the workspace and keeps recursing, so independent repos living inside a container workspace (e.g. `agentic/httprove`, `agentic/x-kit`) now appear instead of being silently swallowed by the parent. Each workspace carries a `parentId`; `/api/workspaces` adds `parentId` + `childCount`. The switcher and home cards render the parent→child hierarchy (tree indent + `└` glyph, `↳ nested in <parent>` label, `N nested` badge). IDs are disambiguated on basename collision.

## 2026-06-06

### xm 2.4.7 → 2.4.8

- Relocated the 74-file specialist agent catalog (37 `rules/` + 37 `slim/`) out of `xm/agents/` to `xm/agent-catalog/`. Claude Code recursively auto-registers every `*.md` under a plugin's `agents/` directory as a native subagent (`xm:rules:*` / `xm:slim:*`), which loaded all 74 into standing context on every session even though they are meant to be on-demand only (loaded via the kit `agent-catalog` CLI). Moving them outside `agents/` suppresses that auto-registration; `agent-catalog.mjs` paths and the kit SKILL/reference docs were updated, and `xm/skills.checksums.json` regenerated.

### x-build 2.6.3 → 2.6.4

- `release commit` staging now tracks `xm/agent-catalog/` (both the patterns list and the untracked-staging loop) so the relocated catalog ships on release instead of being silently dropped by a stale hardcoded path.

## 2026-06-01

### x-build 2.6.0 → 2.6.3

- **2.6.0** — Retry actually persists now: `scheduleRetry` mutated a task object aliased to a *different* written object, so retries never reached disk and `cmdRun` never re-ran a "retried" task. Unified run-state marking so `run --json` (the agent-spawn plan the skill drives) marks tasks RUNNING and records completion metrics with the correct model and correlation id (was 0 metrics / sonnet defaults). Added `run-status --json` (structured status: `all_done` / `steps` / `stale_running` / `blocked_tasks` / `next_action`), `run --reconcile` (reclaim stale RUNNING tasks), and a deterministic `prd-check` gate (blocks Execute on unresolved `[A*, low]` / `Status: blocking`, `--force` to override). `run --json` now enforces the budget and honors `model_profile`. Added cost + actual-vs-estimated coverage columns to `metrics`; `tasks update --tokens-in/--tokens-out` records measured cost and `computeTokenActuals` excludes estimates (the old estimate→actual loop was circular).
- **2.6.1** — Documented `run-status --json` / `run --reconcile` / `prd-check` routing in the skill workflow-guide and command reference.
- **2.6.2** — Hardened `modifyJSON`: reclaim stale locks (mtime > 10s, from crashed processes) and fail loud after 50 attempts instead of silently writing unlocked. `init` prints a next-action pointer; the plan phase recalls prior decisions via `/xm:memory` before PRD generation.
- **2.6.3** — Simplified the PRD drift gate to goal-only (was `0.5 goal + 0.3 constraint + 0.2 ontology`); threshold 0.80 → 0.70, both derived from the deterministic `sim-thresholds.mjs` simulator (CLAUDE.md L9). The constraint term was a near-constant 1.0 and ontology was noisy; both are now diagnostics. Fixes a false-alarm where a healthy 75%-goal project scored 0.675 and failed the gate.

### x-memory 2.0.9

- Fixed CLI crash (`ERR_MODULE_NOT_FOUND`) in the installed plugin cache layout — a top-level cross-plugin import of `x-trace` only resolved in the flat source tree. trace-writer is now resolved lazily with a no-op fallback so every subcommand runs.

### xm 2.3.10 → 2.3.14 (bundle)

- Meta-bumps re-bundling the x-build / x-memory releases above.
- `xm update` auto-propagates skills/hooks to every installed LLM target (Cursor/Codex/Kiro/Antigravity/OpenCode) via the manifest registry (per-file SHA-256 diffing skips unchanged targets); `xm install --propagate` / `--list-installed`; `xm update --no-propagate`; merge-marker edit warnings.

### Repo

- Untracked build artifacts from git: `coverage/` (now gitignored) and `.codex/` (install-time render target); removed stray files committed by the task harness; corrected README plugin/version drift and populated this CHANGELOG.

## 2026-05-27
- xm 2.3.9 — x-sync: tombstone propagation, cursor target, path-defense hardening
- xm 2.3.8, x-build 2.5.1, x-solver 2.1.1

## 2026-05-25
- x-build 2.5.0, x-dashboard 2.3.0, x-op 2.1.0, x-probe 2.1.0, x-solver 2.1.0, xm 2.3.6

## 2026-05-20
- xm 2.3.5, x-build 2.4.1 (skill plugins patch)
- xm 2.3.4
- x-build 2.4.0, xm 2.3.2

## 2026-05-19
- xm 2.3.1, x-build 2.3.0

## 2026-05-18
- xm 2.2.12
