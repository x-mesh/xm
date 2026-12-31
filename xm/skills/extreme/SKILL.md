---
name: extreme
description: Set an extreme goal for existing code and settle it with recorded measurements. Modes - faster (100x speed), smaller (50% less code), break (reproduce races, slow peers, and exhausted resources), bugs (turn past bugs into property tests), prove (check an invariant over a full finite domain). Use for /xm:extreme, "100배 빠르게", "코드 절반으로", "극한 조건으로 깨뜨려봐", "과거 버그를 속성 테스트로", "불변 조건 증명", "make this 100x faster", or "try to break this".
---

# x-extreme — Extreme Goals With a Yardstick

<Purpose>
Pursue a goal that sounds unreasonable, such as 100x faster or every past bug caught, without trusting the model's own claim of success. An extreme goal pushes the work past small tuning and past opinions. It helps only when the repository can measure it, so `xm extreme` owns the verdict: it scores committed attempts (`faster`, `smaller`) and runs the evidence for each claim (`break`, `bugs`, `prove`).
</Purpose>

<Use_When>
- The user wants a script, test suite, build, or function made much faster: "100배 빠르게", "make this 100x faster"
- The user wants much less code with the same behavior: "코드 절반으로"
- The user wants hidden defects forced out under extreme conditions, before a symptom exists: "극한 조건으로 깨뜨려봐"
- The user wants past bugs turned into property tests, or an invariant proved or refuted
- The user invokes /xm:extreme or $xm:extreme
</Use_When>

<Do_Not_Use_When>
- Something is broken or became slower after a known change. Use solver, which diagnoses a symptom.
- The user wants opinions on code without running it. Use review, or op red-team for reasoning about attacks.
- The user wants to know whether existing tests detect small source changes. Use mutate.
- The user wants an invariant check wired into the review process. Use gate.
- No command can run the target and prove its result, and the user does not want one written.
</Do_Not_Use_When>

## Arguments

User provided: $ARGUMENTS

| Form | Default goal | Follow |
|---|---|---|
| `faster [<N>x] <target>` | `100x` | Measured modes |
| `smaller [<N>%] <target>` | `50%` | Measured modes, with the `smaller` rules |
| `break <target>` | every plausible scenario tried | Evidence modes, `break` |
| `bugs <target>` | every listed bug caught | Evidence modes, `bugs` |
| `prove <invariant>` | proved or refuted | Evidence modes, `prove` |

Without a mode, choose the one that the request describes. Ask only when two modes fit equally. For a mode outside this table, say that it does not exist and stop.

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
| `xm extreme init --mode smaller --target T --goal 50% --scope PATH --check CMD --protect PATH` | Counts the baseline code tokens and freezes the yardstick |
| `xm extreme audit --cmd CMD` | Runs the held-out check on the best commit |
| `xm extreme open --mode break\|bugs\|prove --target T` | Starts a run of claims |
| `xm extreme try ...` | Runs the evidence for one claim and records the verdict |
| `xm extreme status` | Attempts or claims with their verdicts |

Run `xm extreme --help` for the flags of each mode. Add `--json` to read the fields. Exit code 3 means revert, a failed audit, or a claim without enough evidence. It is a verdict, not a tool failure. In the measured modes, read `next` in the output: `continue`, `audit`, or `stop`.

Every mode needs `.xm/` in `.gitignore`. `init`, `measure`, `audit`, and `try` refuse uncommitted changes. Work on a dedicated branch or worktree, never on a shared branch.

## Measured modes: faster, smaller

The steps are written for `faster`. The rules at the end of this section change them for `smaller`.

### 1. Freeze the yardstick

1. Attempts become commits on the work branch, and rejected attempts are reverted there.
2. Find the three parts of the yardstick:
   - `--measure`: the command to time. It must do the same work on every run, without a warm cache that a real run does not have.
   - `--check`: proves that the timed run gave the correct result. It runs after every timed run and is not timed. Compare full output or per-item results with the original. A count or an exit code alone misses swapped or skipped work.
   - `--protect`: the tests, fixtures, and check scripts. An attempt that changes them is rejected. Repeat the flag for each path.
3. If no check exists, write one and commit it before `init`. If none can be written, stop and tell the user what cannot be measured.
4. Design the held-out check now, and do not use it while optimizing. Choose inputs or injected faults that `--check` does not cover.
5. Run `init`. Use the default of 3 runs. Use `--runs 1` only when one run takes many minutes: the rule then needs a 30% gain, because one run shows no spread.

Commands run in the current shell environment. When a command ends, the CLI stops the background processes that it left (a process that starts its own session, for example with `setsid`, escapes this, so do not use one), so start a server that `--check` needs outside the CLI. A failed baseline stops `init`: report the failure, and do not weaken the check to get past it.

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

Run the held-out check with `audit` on the best commit. The CLI refuses the `--check` and `--measure` commands here, but it cannot see that another command repeats the same inputs. That is yours to avoid. Also read the full diff from baseline to best and look for skipped work, special cases for the measured input, and results reused across runs. If the audit fails, report the failure and do not claim the speedup.

### Rules for smaller

- The score is the number of code tokens in `--scope`. It counts words and operators. Names, spacing, comments, separators, brackets, and quotes do not change it, so restyling gains nothing. Do not restyle.
- Code moved out of the scope still counts, because every token that a file outside the scope gains is added to the score. Code removed outside the scope gives no credit, so leave it alone. Use `--exclude` only for generated copies of the scope, and name them in the report.
- The count has no noise, so there is one count for each attempt and any decrease that passes the check is kept.
- `--check` must cover the public behavior of the scope. When the tests are thin, write characterization tests against the original first, commit them, and protect them.
- The brief changes: "Remove {goal} of the code in {scope}. The score is the token count, now {baseline}. The protected files stay unchanged and every behavior stays, including errors and edge cases." Look for duplicated paths, unused options, wrappers with one caller, and hand-written versions of what the platform provides.
- For the audit, compare the original and the result on inputs that the check does not use. In the diff, look for removed error handling, a new dependency, code hidden in strings or data files, and dense expressions that a maintainer would reject. Revert those even when the count went down.

## Evidence modes: break, bugs, prove

Work through claims, one `try` for each. Every verdict needs a run that comes out the other way, because a broken harness also looks like a failing command. Report a claim without evidence as unconfirmed, never as a defect. Finding nothing is a valid result.

Scripts for these modes must stop on their own deadline and print a clear marker, because `--timeout-ms` only guards against a hang: a run that it stops never counts as the symptom. The CLI ignores an output line that equals a line of the source, because a crash report quotes the source. Print the marker on one line with the failing value, not alone inside a multi-line string. A command that prints the marker and then dies from a signal does count, because a crash can be the symptom. A `try` refuses an uncommitted tree, so put throwaway scripts in the ignored `.xm/extreme/` directory or in a scratch directory.

### break

1. Read the target and list the shared state, the external calls, and the resource use. Then assume the worst world for each one and write a claim that names the line and the symptom. Use only the scenarios that fit the code:

   | Assumed world | Make it real with |
   |---|---|
   | The scheduler switches at the worst moment | Many processes or threads started together on the same state, a pause injected between read and write, a race detector (`go test -race`, ThreadSanitizer) |
   | A peer accepts the connection and answers one byte an hour | A local server that accepts and then stalls, a client deadline that prints the marker |
   | Input grows a million times and memory shrinks to 16 MB | Generated input at 10x steps with `node --max-old-space-size`, `ulimit -v`, or a container limit |
   | One call in 1,000 takes 3 seconds | Thousands of timed calls and a p99.9 limit, with load on the same resource |
   | The process dies halfway | `kill -9` between two writes, then a normal start on what is left |

2. Isolate first. Point the state, home, and config paths of the target at a temporary directory, and use local fake servers only. Never aim these conditions at a shared or production system. Confirm that the user's real files did not change.
3. Write two commands: `--stress` with the extreme condition, and `--control` with the same work and the same assertion without it. The assertion prints the `--expect` text on the exact symptom. It must fail when the setup is wrong or the result is missing. Run both commands once by hand before `try`.
4. Run `try`. `reproduced` needs the symptom in at least 3 runs and a control that never fails. The default is 10 runs. For a rare race use `--runs 100`: at a 10% failure rate, the chance to reach the 3 hits is 7% with 10 runs and 99.8% with 100 runs. Check the result of each caller, not a total: a failed caller's data can take the place of a successful one's, and the count still matches. Before you leave a claim unconfirmed, vary the start times and the number of callers.
5. For each reproduced claim, state whether normal use can reach the condition. A failure that needs 10,000 callers in a tool with one user is a limit to report, not a defect to fix.
6. Do not fix defects in this mode. Give the reproduced claims, with their commands, to solver when the user wants fixes.

### bugs

1. Collect the past fix commits for the target from the history and the issue tracker. Leave out fixes for text, configuration, and features. Show the list, then pass every one to `open --mode bugs --case <fix commit>`.
2. For each bug, write the rule that it broke, not the example that exposed it. "Output parses back to the input for every string" is a property. "The input `a#b` works" is an example. Generate the inputs with the property library of the project. When there is none, write a small generator with a fixed seed instead of adding a dependency.
3. Fix the seed, print it, and print the `--expect` text only from the failed property. Commit the test.
4. Run `try --case <fix commit> --tests <files> --cmd <command> --expect <text>`. `caught` means the test fails on the parent of the fix with that text, and passes on the fix and on the current code. The CLI runs the old code in a temporary checkout with the current test files.
5. On `missed`, read the reason. A test that passes on the old code has inputs that are too narrow or a property that is too weak. A failure without the text is often an import that did not exist yet.
6. Report caught and open cases. State why an open case cannot become a property test. A property that fails on the current code is a new defect: report it.

### prove

1. Write the invariant as one sentence that names the inputs and what must hold.
2. Choose a finite domain that covers the structure of the problem, such as every graph with 4 nodes or every sequence of 6 operations. Calculate its size by hand and pass it as `--domain`. Do not copy the number that the CLI reports.
3. Write a checker that calls the real implementation on every case, not a copy or a model of it. Compare with the rule itself or with a naive version. Print one line `{"case": <the input itself>}` for each case that you run, never an index or a counter in its place. The CLI counts the different inputs, but it cannot know whether they are the inputs of your domain. Read the loop for that. The last line is `{"counterexample": null}`, or the first failing case as the counterexample. Commit it.
4. Write at least one patch that breaks the implementation in a way that the invariant forbids. Pass each one with `--broken`. A checker that still passes proves nothing.
5. Run `try`. `proved` covers only the stated domain, and `counterexample` must repeat. Random samples are never a proof: a run that covers less than the domain is `unproven`.
6. State the domain next to every "proved", and what is outside it.

## Report

Measured modes: report the baseline, the final time, the real multiplier, what changed, the audit result, and the remaining bottleneck. When the goal was not met, say so and give the measured reason, such as the slowest item that sets the floor. Do not merge or push to a shared branch without the user's request.

Evidence modes: report each claim with its verdict, the failure rate or the covered domain, and the command that repeats it. List unconfirmed, missed, and unproven claims too.

Examples:

```
전체 테스트: 412초 → 38초 (10.8배, 목표 100배 미달)
바꾼 것: 파일 단위 병렬 실행, 고정 포트를 쓰는 2개 파일은 순차 실행
검증: 테스트 1,204개의 이름과 결과가 원본과 일치, 심어 둔 결함 5개를 모두 검출
남은 병목: 가장 긴 파일 하나가 31초

설정 동시 쓰기 (break): 가설 4개 중 2개 재현
재현: 8개 프로세스가 서로 다른 키를 저장하면 일부 키가 사라짐, 10회 중 10회 (순차 실행 0회)
미확인: 등록 파일 손상, 100회 중 0회
수정하지 않음: 재현 명령은 `xm extreme status`에 기록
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
| "Shorter names and one-line bodies also make it smaller." | The token count ignores them, and they cost the next reader. Remove logic, not whitespace. |
| "The race is obvious from the code, so I can report it as a defect." | Obvious races are often covered by a lock elsewhere. Without `reproduced`, it is an unconfirmed claim. |
| "The stress run fails, so the control run is a formality." | A wrong path or a missing module fails too. Only the control separates the stress from the harness. |
| "Nothing broke, so I should lower the bar to have a finding." | An invented defect costs more than an empty report. Report the scenarios tried and stop. |
| "The property fails on the old code, so the reason does not matter." | An import error also fails. The expected text must come from the property. |
| "A million random cases passed, so it is proved." | Samples miss the one bad case. Cover a full domain or report `unproven`. |
| "The check passed, so the audit is redundant." | You optimized against the check. The audit is the only evidence from something you did not optimize against. |

## Verification

- `xm extreme status --json` shows `audit: "passed"` for the reported `best_commit`.
- The reported result equals `speedup` or `reduction` in that output.
- `git diff <baseline>..HEAD -- <protected paths>` is empty.
- For the evidence modes, every reported verdict appears in `xm extreme status --json` with its commands, and `git worktree list` shows no leftover checkout.
