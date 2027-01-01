# Measured modes

## Set a baseline

1. Define `--check` to verify the target's public behavior, including errors and edge cases. For `faster`, check the result of the timed command after each run. Compare full output or per-item results with the original. For `smaller`, use characterization tests if existing coverage is thin. Commit any new checks before `init`. If the result cannot be checked, report the blocker.
2. Pass each committed test, fixture, and check script as a repeated `--protect PATH`. Prepare a separate audit using inputs or fault cases outside the scoring check. Hold it out until the final verification.
3. Set the requested goal and run one of these commands. Keep the scoring command, check, scope, and environment comparable throughout the run.

   ```sh
   xm what-if init --target "$target" --goal 100x --measure "$measure" \
     --check "$check" --protect "$tests" --json
   xm what-if init --mode smaller --target "$target" --goal 50% --scope "$scope" \
     --check "$check" --protect "$tests" --json
   ```

For `faster`, use the default three runs. Reserve `--runs 1` for commands that take many minutes per run. The single-run rule requires a 30% gain. Run the same workload each time under conditions representative of real use, including cache state. The check runs outside the timer.

For `smaller`, the CLI counts words and operators in `--scope`. Whitespace, comments, and shorter identifiers cannot earn a reduction. Tokens added outside the scope count against the result. Use `--exclude` only for generated copies and disclose those paths in the report. The CLI counts once and accepts any decrease that passes the check.

Commands run in the invoking shell environment. Keep any output files in ignored or temporary paths. The CLI stops background processes remaining in its process group when a command ends. Start any shared local fixture server separately and clean it up afterward. If the baseline fails, diagnose and report the failure without weakening the check.

## Attempt and measure

1. For `faster`, profile before each direction and estimate the largest possible gain. For example, the longest serial task sets a floor on a parallel run. Look for changes to the algorithm or structure when tuning cannot reach the goal. For `smaller`, look for duplicate paths and functionality the platform already provides.
2. Commit one coherent attempt, then run `xm what-if measure --id <ID> --note "<change>" --json`. Avoid competing workloads while timing.
3. Keep accepted commits and recheck where time or code is spent. For a rejection, read the reason and check that the current HEAD and worktree are the rejected attempt before running the emitted `revert_command`. It creates a commit that restores the previous best tree. Address correctness failures before pursuing another gain.
4. Follow `next`. Three consecutive rejections end the search. If a practical limit blocks further progress while `next` is still `continue`, explain the limit and audit the best result before reporting it.

## Audit and report

Run `xm what-if audit --id <ID> --cmd "<held-out check>" --broken <PATCH> --json` with the accepted tree checked out. Write each patch as a defect that the kept attempts could plausibly have introduced, and that the scoring check does not cover. Repeat `--broken` for more than one. The audit then passes only if the held-out check also fails on every broken version. Those runs use a throwaway checkout, so commit the audit files or name them by absolute path. When an audit misses a defect, extend the audit and run it again. Without `--broken`, report that the audit's sensitivity was not tested.

Read the full baseline-to-best diff. Look for skipped work, input-specific shortcuts, cross-run cache reuse, removed behavior, and code moved into strings or data files. Check that the protected paths have an empty diff from the baseline.

Report the baseline and final time or token count, the recorded multiplier or reduction, the goal and whether it was reached, the changes, the audit result, and any remaining limit. Claim a validated gain only when the status records a passing audit for the reported best commit.
