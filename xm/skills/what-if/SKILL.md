---
name: what-if
description: Pursue measurable goals for existing code with recorded verdicts. Use for major speedups (100배 빠르게), code reduction (코드 절반으로), isolated stress testing, property tests for past bugs, or checking an invariant over a finite domain.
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
- When invoked with no arguments and no goal in context, show a numbered menu of at least six distinct challenge ideas. Inspect the relevant worktree read-only for available signals such as test commands, recent fixes, shared state, and documented invariants. Give each option a mode and target, a bold goal, and the measurement or evidence that would settle it. Cover several modes when they fit. Add more options when they offer meaningfully different goals or targets. When repository evidence is thin, label adaptable prompts as examples and state what target they would need. If `xm what-if status --json` finds a run, show its mode, target, ID, and progress above the menu. Offer to resume it alongside the new challenges. Invite the user to choose by number or name. Keep discovery read-only until the user chooses.
- For a status request, report the recorded state. When the user asks to continue, inspect the relevant worktree and run first. Use an explicit ID when supplied. If that ID is missing, report it as missing in that worktree. If the intended run is ambiguous, ask which one to continue.
- Use solver to diagnose a known failure or regression, review for static feedback, mutate to evaluate tests against small source changes, or gate to wire an invariant into review.

When proposing challenges, prioritize these outcomes in the default menu. Include a candidate for each when the repository supports it.

- **Faster behavior.** Name a user-visible operation and a fixed workload. Measure the baseline, try an improvement, and verify the same results with a held-out check.
- **Undetected bugs.** Pick a concrete invariant and plausible failure conditions. Choose the conditions from [break scenarios](references/scenarios.md). For interacting conditions, use the compound stress workflow and reduce a reproduced failure to a repeatable case.
- **Missing tests.** Name a specific behavior and the defect its current tests could miss. Use `bugs` for a historical fix, or `prove` for a finite invariant with a deliberately broken implementation. If the request is to assess the existing suite against source changes, route to mutate. Show which existing test misses the chosen defect and which added assertion catches it, when the task includes writing tests. Report line coverage as a lead, with execution evidence for the confirmed gap.

Read [measured modes](references/measured.md) for `faster` or `smaller`, and [evidence modes](references/evidence.md) for `break`, `bugs`, or `prove`.

## Run and verify

- Run `xm what-if <command>` directly. Use `xm what-if --help` for the exact flags. If the dispatcher is unavailable or lacks the command, run `node /path/to/x-extreme-cli.mjs <command>` using the active plugin's `lib/x-extreme-cli.mjs`. In this repository the file is `xm/lib/x-extreme-cli.mjs`. A Claude Code installation may have it under `~/.claude/plugins/cache/xm/xm/<version>/lib/`.
- Before starting a run, use a dedicated worktree or branch. Preserve any existing work in the user's checkout. Run records are worktree-local under `.xm/extreme/` and must be ignored by Git. Verify this with `git check-ignore .xm/extreme/run.json`. `init`, `measure`, `audit`, and `try` need a clean tree. Use a dedicated worktree for checks that need isolation from the user's files.
- Capture the `id` from `init --json` or `open --json`. Pass `--id <ID>` to every subsequent `measure`, `audit`, `try`, and `status` call for that run. Without an ID, the CLI selects the latest run in the current worktree. To resume a measured run, read `.xm/extreme/<ID>.json` for the original commands and baseline commit. For an evidence run, use its recorded claims and commands from status. Confirm the worktree and HEAD before making changes. If a recorded rejection is still checked out, restore the accepted tree before building on it.
- Exit code `3` carries a verdict. Read the JSON for the rejection, audit failure, or unsettled claim. In measured modes, follow `next` (`continue`, `audit`, or `stop`).
- Verify the final report against `xm what-if status --id <ID> --json`. Label any run without a passing audit or sufficient evidence accordingly. Leave the work branch local unless the user asks to push or merge.
- Removing the worktree also deletes its run records and ignored scripts. Before you remove it, tell the user what will be lost, and copy the record if it is still needed.
