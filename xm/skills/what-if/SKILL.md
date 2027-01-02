---
name: what-if
description: Pursue measurable goals for existing code with recorded verdicts. Use for major speedups (100배 빠르게), code reduction (코드 절반으로), isolated stress testing, property tests for past bugs, checking an invariant over a finite domain, or finding hidden speedups (숨은 10배 찾기) and unwritten rules (숨은 규칙 찾기) in a repository.
allowed-tools: Read(/${CLAUDE_SKILL_DIR}/**)
---

# What if — Measured goals for existing code

## Route the request

User input: $ARGUMENTS

Read the arguments with the conversation. Requests to edit the skill or its CLI are maintenance tasks. Apply an extreme mode to that code only if the user specifies a measurable goal for it.

| Form | Default goal |
|---|---|
| `faster [<N>x] <target>` | `100x` |
| `smaller [<N>%] <target>` | `50%` fewer code tokens |
| `break <target>` | Try plausible failure conditions |
| `bugs <target>` | Catch every selected historical bug |
| `prove <invariant>` | Verify or refute an invariant over a stated finite domain |

- Infer the mode or target when the conversation supplies it. Ask one focused question for whichever information is still missing. For an unrecognized explicit mode, show the supported modes and ask which one the user meant.
- A request to find hidden speedups or unwritten rules is a candidate search, not a mode. Follow [Find hidden candidates](#find-hidden-candidates) for each kind that the user asked for, and use the scope that the user named or the whole repository.
- When invoked with no arguments and no goal in context, show a numbered menu of at least six distinct challenge ideas. Inspect the relevant worktree read-only for available signals such as test commands, recent fixes, shared state, and documented invariants. Give each option a mode and target, a bold goal, and the measurement or evidence that would settle it. Cover several modes when they fit. Add more options when they offer meaningfully different goals or targets. When repository evidence is thin, label adaptable prompts as examples and state what target they would need. If `xm what-if status --json` finds a run, show its mode, target, ID, and progress above the menu. Offer to resume it alongside the new challenges. Invite the user to choose by number or name. Keep discovery read-only until the user chooses.
- For a status request, report the recorded state. When the user asks to continue, inspect the relevant worktree and run first. Use an explicit ID when supplied. If that ID is missing, report it as missing in that worktree. If the intended run is ambiguous, ask which one to continue.
- Use solver to diagnose a known failure or regression, review for static feedback, mutate to evaluate tests against small source changes, or gate to wire an invariant into review.

When proposing challenges, prioritize these outcomes in the default menu. Include a candidate for each when the repository supports it.

- **Faster behavior.** Name a user-visible operation and a fixed workload. Measure the baseline, try an improvement, and verify the same results with a held-out check.
- **Undetected bugs.** Pick a concrete invariant and plausible failure conditions. Choose the conditions from [break scenarios](references/scenarios.md). For interacting conditions, use the compound stress workflow and reduce a reproduced failure to a repeatable case.
- **Missing tests.** Name a specific behavior and the defect its current tests could miss. Use `bugs` for a historical fix, or `prove` for a finite invariant with a deliberately broken implementation. If the request is to assess the existing suite against source changes, route to mutate. Show which existing test misses the chosen defect and which added assertion catches it, when the task includes writing tests. Report line coverage as a lead, with execution evidence for the confirmed gap.

Read [measured modes](references/measured.md) for `faster` or `smaller`, and [evidence modes](references/evidence.md) for `break`, `bugs`, or `prove`.

## Find hidden candidates

A candidate is a lead until a recorded run settles it. Use these searches for the default menu and for a direct request. Write nothing in the repository, and time only commands that you have read and that change no state.

**Hidden speedups.** Look for work that people wait for and have stopped questioning.

1. List the operations that run often or block someone: test, build, and check scripts, hooks, CI steps, and common CLI commands. Time the plausible ones, and use timings that CI logs or traces already hold for the ones that are unsafe or slow to run.
2. Rank by time multiplied by frequency. Take the frequency from the trigger, such as every edit, push, or release, and say that it is an estimate unless you counted it. For the top ones, compare the time with the least work that the result needs. Look for a process started per item, the same input read or parsed again, work repeated for unchanged input, serial waits on independent items, and a full scan that answers a narrow question.
3. Estimate the ceiling from the critical path: if the removable part is 80% of the time, removing it gives at most 5x. Offer a 10x candidate only when the removable part is at least 90%. Offer the others with their real ceiling. Say so when nothing reaches 10x. A prototype proves a gain that is reachable, not the ceiling: its language and runtime have their own startup cost, so report its result as "at least".
4. Hand over as `faster <N>x <command>`, where N is the ceiling rounded down to one decimal place, or 100x when the ceiling is unknown. Drop a candidate with a ceiling below 1.1x, because the goal must be above 1x. Add the measured time, the cause at `file:line`, the assumption behind the ceiling, and the behavior that must survive.

**Unwritten rules.** Look for rules that the code depends on and that no test or type enforces.

1. Collect leads from these places: a guard or a call order that most call sites repeat and a few omit, pairs that must stay equal (writer and reader, copied files, a list and its handler), comments that say "must", "never", or "keep in sync", and fixes that repaired the same kind of mistake more than once.
2. State each lead as one sentence that an input or a state can violate. Cite at least two places that follow it, or one fix that restored it.
3. Search for the test, type, or check that already enforces it. Drop the rule if one does. Then look for a place that breaks it now, and read that place before you call it a violation. Reproduce it in a temporary directory when that is cheap, and say which violations you only read. A repeated pattern can be a coincidence, so label a rule as inferred when no document or fix states the intent.
4. Hand over by the evidence that can settle it: `prove` when a finite domain covers the rule, `break` when it can fail only under a condition such as concurrency or interruption, `bugs` when a past fix restored it. If none fits, propose the missing test instead of a mode. Two copies that must match usually need a test that compares them.

Show at most five candidates for each search. Order speedups by total time saved, and rules by a current violation first. Check open pull requests for a fix that is already in progress. Name the searches that found nothing. Let the user choose before you start a run.

## Run and verify

- Run `xm what-if <command>` directly. Use `xm what-if --help` for the exact flags. If the dispatcher is unavailable or lacks the command, run `node /path/to/x-extreme-cli.mjs <command>` using the active plugin's `lib/x-extreme-cli.mjs`. In this repository the file is `xm/lib/x-extreme-cli.mjs`. A Claude Code installation may have it under `~/.claude/plugins/cache/xm/xm/<version>/lib/`.
- Before starting a run, use a dedicated worktree or branch. Preserve any existing work in the user's checkout. Run records are worktree-local under `.xm/extreme/` and must be ignored by Git. Verify this with `git check-ignore .xm/extreme/run.json`. `init`, `measure`, `audit`, and `try` need a clean tree. Use a dedicated worktree for checks that need isolation from the user's files.
- Capture the `id` from `init --json` or `open --json`. Pass `--id <ID>` to every subsequent `measure`, `audit`, `try`, and `status` call for that run. Without an ID, the CLI selects the latest run in the current worktree. To resume a measured run, read `.xm/extreme/<ID>.json` for the original commands and baseline commit. For an evidence run, use its recorded claims and commands from status. Confirm the worktree and HEAD before making changes. If a recorded rejection is still checked out, restore the accepted tree before building on it.
- Exit code `3` carries a verdict. Read the JSON for the rejection, audit failure, or unsettled claim. In measured modes, follow `next` (`continue`, `audit`, or `stop`).
- Verify the final report against `xm what-if status --id <ID> --json`. Label any run without a passing audit or sufficient evidence accordingly. Leave the work branch local unless the user asks to push or merge.
- Removing the worktree also deletes its run records and ignored scripts. Before you remove it, tell the user what will be lost, and copy the record if it is still needed.
