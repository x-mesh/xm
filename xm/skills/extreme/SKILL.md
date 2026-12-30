---
name: extreme
description: Set an extreme, measurable goal for existing code and pursue it with real measurements. The faster mode takes a multiplier such as 100x, times a frozen command, keeps only changes that measure faster, and checks the result with a held-out test. Use for /xm:extreme, "100배 빠르게", "극한까지 빠르게", "make this 100x faster", or a request to push the speed of a script, test suite, or build as far as it goes.
---

# x-extreme — Extreme Goals With a Yardstick

<Purpose>
Pursue a goal that sounds unreasonable, such as 100x faster, without trusting the model's own claim of success. An extreme goal pushes the work past small tuning to a new algorithm or structure. It helps only when the repository can measure it, so `xm extreme` owns the measurement: it freezes the command, times each committed attempt, and decides keep or revert.
</Purpose>

<Use_When>
- The user wants a script, test suite, build, or function made much faster: "100배 빠르게", "make this 100x faster"
- The user invokes /xm:extreme or $xm:extreme
</Use_When>

<Do_Not_Use_When>
- Something is broken or became slower after a known change. Use solver, which diagnoses a symptom.
- The user wants opinions on slow code without changes. Use review with the perf lens.
- No command can run the target and prove its result, and the user does not want one written.
</Do_Not_Use_When>

## Arguments

User provided: $ARGUMENTS

Form: `faster [<N>x] <target>`. The default goal is `100x`. `faster` is the only mode. For another mode, say that it does not exist yet and stop.

## CLI

> **⚠ Call `xm extreme <command>` directly. Claude Code's Bash tool starts a fresh shell on every invocation, so a shell function defined in one call does NOT persist to the next. Never define a helper across calls; always use the dispatcher.**
>
> **Fallback** (only when `xm` is not in PATH; `${CLAUDE_PLUGIN_ROOT}` is NOT exported to Bash subprocesses):
> ```bash
> XME_CLI=$(ls -d ~/.claude/plugins/cache/xm/xm/*/lib/x-extreme-cli.mjs 2>/dev/null | sort -V | tail -1)
> node "$XME_CLI" <command> [args]
> ```
>
> **Forbidden:** `XME="node ..."; $XME <command>` — zsh treats the quoted string as a single command and fails.

| Command | Result |
|---|---|
| `xm extreme init --target T --goal 100x --measure CMD --check CMD --protect PATH` | Times the baseline and freezes the yardstick |
| `xm extreme measure --note "what changed"` | Times HEAD and prints keep or revert |
| `xm extreme audit --cmd CMD` | Runs the held-out check on the best commit |
| `xm extreme status` | Baseline, attempts, and speedup |

Add `--json` to read the fields. Exit code 3 means revert or a failed audit. It is a verdict, not a tool failure. Read `next` in the output: `continue`, `audit`, or `stop`.

## Process

### 1. Freeze the yardstick

1. Work on a dedicated branch or worktree, never on a shared branch. Attempts become commits, and rejected attempts are reverted there.
2. Find the three parts of the yardstick:
   - `--measure`: the command to time. It must do the same work on every run, without a warm cache that a real run does not have.
   - `--check`: proves that the timed run gave the correct result. It runs after every timed run and is not timed. Compare full output or per-item results with the original. A count or an exit code alone misses swapped or skipped work.
   - `--protect`: the tests, fixtures, and check scripts. An attempt that changes them is rejected. Repeat the flag for each path.
3. If no check exists, write one and commit it before `init`. If none can be written, stop and tell the user what cannot be measured.
4. Design the held-out check now, and do not use it while optimizing. Choose inputs or injected faults that `--check` does not cover.
5. Run `init`. Use the default of 3 runs. Use `--runs 1` only when one run takes many minutes: the rule then needs a 30% gain, because one run shows no spread.

Commands run in the current shell environment. A failed baseline stops `init`: report the failure, and do not weaken the check to get past it.

### 2. State the goal

Take this brief as your own instruction, with the real values filled in:

> Make {target} {goal} faster. The score is the median time of `{measure}`, now {baseline}. The protected files stay unchanged, and the result stays identical to the original. Do not stop at analysis or a proposal: implement and measure. When tuning is not enough, change the algorithm or the structure. Doing less work than the original, by skipping, sampling, or caching a result across runs, is a failure and not a speedup.

Do not lower the goal at the start. The unreachable number is there to rule out small tuning as the plan.

### 3. Attempt, measure, decide

1. Profile first. Find where the time goes with a profiler, per-item timings, or CPU use against wall time. Low CPU use points to waiting or serial processes, not to a slow algorithm.
2. Calculate the best result a direction can reach before building it. For parallel work, the slowest single item is the floor. Prefer the direction with the highest ceiling.
3. Make one change, commit it, and run `measure`. One change per attempt keeps the cause of a result known.
4. On keep, profile again, because the bottleneck has moved. On revert, run the printed `revert_command`, then choose a different direction. Read the reason first: a failed check is a correctness defect, not noise.
5. Repeat while `next` is `continue`. Three rejected attempts in a row end the loop.

Do not run other heavy work while `measure` runs.

### 4. Audit

Run the held-out check with `audit` on the best commit. Also read the full diff from baseline to best and look for skipped work, special cases for the measured input, and results reused across runs. If the audit fails, report the failure and do not claim the speedup.

### 5. Report

Report the baseline, the final time, the real multiplier, what changed, the audit result, and the remaining bottleneck. When the goal was not met, say so and give the measured reason, such as the slowest item that sets the floor. Do not merge or push to a shared branch without the user's request.

Example:

```
전체 테스트: 412초 → 38초 (10.8배, 목표 100배 미달)
바꾼 것: 파일 단위 병렬 실행, 고정 포트를 쓰는 2개 파일은 순차 실행
검증: 테스트 1,204개의 이름과 결과가 원본과 일치, 심어 둔 결함 5개를 모두 검출
남은 병목: 가장 긴 파일 하나가 31초
```

## Common Rationalizations

| Rationalization | Reality |
|---|---|
| "100x is impossible, so I will propose a realistic target." | The goal selects the kind of change, not the promised result. Attempt it, then report the real multiplier. |
| "The analysis is clear, so I can stop at a recommendation." | A recommendation has no measured time. The deliverable is a kept commit. |
| "The change is obviously faster, so I can skip `measure`." | Overhead and contention often cancel an obvious gain. An unmeasured change has no verdict. |
| "The check fails only sometimes, so I will rerun until it passes." | An intermittent failure after a change is a defect that the change exposed. Fix it or revert it. |
| "This test is slow and low value, so I will skip it." | Less work is not faster work. Tell the user about the test and leave it in. |
| "I will adjust the measure command to show the improvement better." | A moved yardstick makes the baseline meaningless. Start a new `init` and report both. |
| "The check passed, so the audit is redundant." | You optimized against the check. The audit is the only evidence from something you did not optimize against. |

## Verification

- `xm extreme status --json` shows `audit: "passed"` for the reported `best_commit`.
- The reported multiplier equals `speedup` in that output.
- `git diff <baseline>..HEAD -- <protected paths>` is empty.
