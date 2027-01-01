# Evidence modes

Open the run with `xm what-if open --mode <mode> --target "<target>" --json`. For `bugs`, supply one `--case <FIX_COMMIT>` per selected fix when opening the run. Use the returned ID for all claims.

Each claim needs evidence that can distinguish a real result from a broken harness. Keep disposable files in ignored or temporary paths. Use harness deadlines and emit the expected marker with the failing value on a single output line. A CLI timeout is a guard against hangs and does not count as a symptom. Output copied verbatim from the command or source can be excluded from marker matching.

## Break

1. Inspect the target for shared state, external calls, and resource use. Name the code location and observable symptom for each plausible condition.
2. Isolate state, home, and config in temporary directories and use local fake peers. Exercise relevant conditions such as simultaneous writers, a stalled peer, memory limits, tail latency, or interruption between writes. Check that the user's actual files are untouched.
3. Create stress and control commands with the same workload and assertions, varying only the stress condition. On the exact symptom, print the expected marker and exit unsuccessfully. Make setup failures distinguishable from the symptom. Check per-caller results when multiple callers run together. A command that refuses to run because another one was first is often correct behavior: print the marker only after you checked that the operation whose result was lost had reported success. Run both commands manually before recording evidence.
4. Run `xm what-if try --id <ID> --claim "<symptom>" --stress "<command>" --control "<command>" --expect "<marker>"`. The default is ten control/stress pairs. A `reproduced` verdict requires at least three marker-matching failures under stress and zero control failures. For a suspected rare race, vary the timing and caller count and use more runs, such as `--runs 100`.
5. Report each claim, the observed failures and trials, and whether normal use can reach the reproduced condition. If a control failed early, state that the remaining stress trials were skipped. Leave fixes for a follow-up when requested.
6. When the user asks for the fix, work in the same worktree, because the record and the ignored scripts are there. Add a regression test that fails first, commit the fix, and run `xm what-if recheck --id <ID> --json`. It repeats the recorded commands of every reproduced claim. `fixed` means that the symptom did not appear and nothing else failed. The command uses more runs than the record when the symptom was rare. An unchanged defect can still stay hidden in about 5% of cases, so report the number of runs with the verdict. `still_failing` and `inconclusive` exit with code 3: read the reason. A summary counts a verdict from another commit as `outdated`, so run `recheck` for every claim on the final commit before you report. Pass `--claim "<claim>"` to run long claims in separate calls.

### Compound stress and minimal reproduction

Pick two plausible conditions that affect the same behavior. In a disposable fixture, run four variants with identical workload and assertions: neither condition, A only, B only, and both. Use fresh state for each trial. Record each stressed variant as its own claim against the normal control and report their observed outcomes together. Claim an interaction only when both conditions reproduce the symptom and the single-condition trials support that conclusion. Report the trial counts and any remaining uncertainty.

For a reproduced failure, remove one operation or shrink one input at a time. Keep a reduction only when the same symptom still reproduces against a clean control. Re-run the smallest case found through `xm what-if try --id <ID>` and report its command, observed rate, and resulting state. If reduction makes a race unreliable, retain the last repeatable case.

## Bugs

1. Collect behavior-fix commits for the target from history and available issue records. Show the selected fixes before passing them to `open`. If there are no suitable fixes, report that finding.
2. For each fix, turn the broken behavior into a property. Use the project's property testing library or a small seeded generator. Print the seed and emit the marker only when the property fails. Commit the test and any files it needs on the historical checkouts.
3. Run `xm what-if try --id <ID> --case <FIX_COMMIT> --tests <PATH> --cmd "<test command>" --expect "<marker>"`. Repeat `--tests` for needed helpers or fixtures. `caught` requires a marker-matching test failure on the parent of the fix and passing tests on the fix and current code.
4. On `missed`, read the reason. Strengthen a property that passes before the fix. Check for harness or import failures if the marker is missing. Investigate any property failure on current code and report confirmed regressions. Report caught and open cases with the reason for each outstanding case.

## Prove

1. Write one invariant naming the inputs and the required behavior. Specify a finite domain that covers the structure in question and calculate its size independently.
2. Commit a checker that calls the real implementation for every input and compares it with the invariant or a reference implementation. Print one JSON line `{"case": <input>}` per input, followed by `{"counterexample": null}` for success or the first concrete counterexample. Review that the cases are the specified inputs and cover the entire domain.
3. Prepare at least one patch that breaks the invariant in the implementation. Run `xm what-if try --id <ID> --claim "<invariant>" --domain <N> --cmd "<checker command>" --checker <PATH> --broken <PATCH>`. Repeat `--checker` for checker files and `--broken` for patches. The checker must cover all cases and detect each deliberate violation for a `proved` verdict. The CLI reruns a counterexample to confirm it.
4. Report the exact domain with every `proved` result and state what it excludes. Report random samples or incomplete coverage as `unproven`.

## Verify and report

Read `xm what-if status --id <ID> --json` and report recorded verdicts, including unsettled claims. Give each claim's reproducing command and relevant observations, such as hits per trial, a historical commit, or the checked domain and counterexample. Check `git worktree list` for leftover temporary checkouts from the run.
