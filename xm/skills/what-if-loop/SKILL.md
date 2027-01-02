---
name: what-if-loop
description: Run what-if challenges on one topic without further questions. Without a topic, asks for the topic first, then for one challenge or all of them. Each round takes one challenge in a fresh agent and its own worktree, records the verdict, and commits confirmed fixes to a local branch. Ends with a completion report. Use for /xm:what-if-loop, "보기 전부 수행해줘", "10회 반복해서 찾아줘", "알아서 계속 개선점 찾아줘", or resuming such a loop.
---

# What-if loop — Unattended rounds of measured challenges

<Purpose>
Work through a queue of `xm:what-if` challenges on one topic, one at a time, with every question at the start and one completion report at the end. The `xm what-if loop` command owns the queue, the round count, the verdicts, and the stop rules. You only start agents and pass their results to it.
</Purpose>

<Use_When>
- The user wants every challenge of a menu done, or N rounds on a topic, without choosing each one.
- The user resumes a loop: `/xm:what-if-loop --resume`.
- The user starts it without a topic and wants to choose from what the repository offers.
</Use_When>

<Do_Not_Use_When>
- The user wants one challenge, or wants to choose from a menu. Use `xm:what-if`.
- The user has a list of features to build. Use `xm:batch`.
- A known failure needs a diagnosis. Use `xm:solver`.
</Do_Not_Use_When>

User input: $ARGUMENTS

> **⚠ Call `xm what-if loop <command>` directly. Claude Code's Bash tool starts a fresh shell on every invocation, so a shell function defined in one call does NOT persist to the next. Never define a helper across calls; always use the dispatcher.**
>
> **Fallback** (only when `xm` is not in PATH; `${CLAUDE_PLUGIN_ROOT}` is NOT exported to Bash subprocesses):
> ```bash
> XME_CLI=$(ls -d ~/.claude/plugins/cache/xm/xm/*/lib/x-extreme-cli.mjs 2>/dev/null | sort -V | tail -1)
> node "$XME_CLI" loop <command> [args]
> ```
>
> **Forbidden:** `XME="node ..."; $XME loop <command>` — zsh treats the quoted string as a single command and fails.

## Arguments

| Argument | Meaning |
|---|---|
| `<topic>` | The area to work on. Without one, the user chooses it in Step 0. |
| `--all` | Search once and run every challenge that was found |
| `--rounds N` | Run N rounds and search again when the queue is empty |
| `--max-minutes M` | Start no new round after M minutes of round time (default 240) |
| `--resume` | Continue the active loop |
| `--yes` | The user already approved; ask nothing. Without a topic, use the topic of the conversation, or the whole repository |

Without `--all` or `--rounds`, read the request: "전부" or "all" means `--all`, and a number means `--rounds`. When neither is stated and the user gave a topic, use `--rounds 3`.

## Process

### Step 0 — Choose the topic and the challenges

Do this step when the input names no topic. Skip it with `--resume` or `--yes`. A request without an area, such as "run it" or "try it", names no topic. Do item 1 of Step 1 first: an active loop comes before a new choice.

1. **Topic.** Inspect the repository read-only for a few areas with evidence: recent or repeated fixes, shared state, slow commands, and the area that the conversation is about. Print each area with its evidence in one line. Then ask with AskUserQuestion: one option for each of the three strongest areas, and one for the whole repository. The user can also type a topic. Say that the choice starts one search agent.
2. **Search.** Do item 2 of Step 1 and the search of Step 2 for that topic, with at most 8 challenges. Start no loop yet, and do not add to a queue. When the search finds nothing, say so and ask for another topic once.
3. **Challenges.** Print a numbered table of everything found: the challenge in the user's words, the mode and goal, and the evidence. Print the facts of item 3 in Step 1 below it, with the number of agents for one challenge and for all. Then ask with AskUserQuestion: "all N challenges" first, then the three strongest challenges by number. The user can type other numbers, such as `2,5`. Say above the question that the user can type "cancel".
4. **Start.** This answer is the approval, so skip the question in Step 1. Start the loop with `--all`, and add only the chosen challenges. The loop then runs exactly those and does not search again. Continue with Step 3.

When the input has no topic but states a limit, as `--all` or `--rounds N` or in words such as "전부" or "10회", ask only for the topic. Then continue with Step 1 and keep that limit.

### Step 1 — Approve once

1. Run `xm what-if loop status --json`. If a loop is active and the user did not ask to resume it, ask whether to resume or stop it. With `--resume`, go to Step 3. An open round can belong to another session that is still working: when the user did not ask to resume, never take it over.
2. Choose the base: the branch that new work starts from in this repository, such as `origin/develop`. Fetch it first. Choose the check: the project's test command. Run the check once in a clean checkout of the base. If it fails or changes tracked files there, every round with a fix would fail, so tell the user and ask for another check.
3. Show one summary and ask once with AskUserQuestion: topic, round limit, time limit, check, and these facts. Each round starts one agent, one after another, and each search starts one more. Confirmed defects are fixed and committed to local branches. Nothing is pushed or merged. The run is unattended only if the permission mode allows the commands without prompts.
4. Start the loop with the limit that the user approved. Pass `--all` or `--rounds N`, never both, and always pass the time limit:
   ```bash
   xm what-if loop start --topic "<topic>" --all --max-minutes <M> --base <ref> --check "<command>" --json
   xm what-if loop start --topic "<topic>" --rounds <N> --max-minutes <M> --base <ref> --check "<command>" --json
   ```
   Every round starts from the commit that `<ref>` names now. Keep the returned `loop` ID and pass `--id` to every later command.

After the approval, ask nothing until the loop stops.

### Step 2 — Fill the queue

When the conversation already shows a what-if menu on this topic and the user asked for all of it, add those items. Otherwise start one agent for the search:

> Read the `xm:what-if` skill, including "Find hidden candidates". Search {repository} for challenges on "{topic}". Read only: change nothing. Do not propose these known ones, also not in other words: {known}. Return at most {min(rounds left, 8)} challenges, or at most 8 for `--all`, strongest evidence first. For each one give the mode, a target that names the code, the goal for `faster` or `smaller`, and one sentence with the evidence at `file:line`. Return fewer, or none, when the evidence is thin. An invented challenge costs a full round.

Queue each one in that order with `xm what-if loop add --id <ID> --mode <mode> --target "<target>" --goal <goal> --why "<evidence>" --json`. Exit code 3 means that the loop already knows it. Compare meanings yourself as well, because the command only compares the text.

### Step 3 — Run the rounds

Run `xm what-if loop next --id <ID> --json` and follow `action`:

- `search`: do Step 2, then run `next` with `--searched`. An empty queue then stops the loop.
- `run`: start one general-purpose agent with the prompt below. Do not pass a model. Wait for it, and start nothing else meanwhile: parallel load changes timings and race rates. With `resumed: true`, tell the agent to continue from the commits and records that are already in the worktree. If `worktree_exists` is false, finish the round with `--error`.
- `stop`: go to Step 4.

Round prompt, with the real values filled in:

> Work in {worktree} on branch {branch}, which starts at {base_commit}. Do not change any other checkout, and use temporary directories for state, home, and config. Install the project's dependencies there if they are missing.
> Use the `xm:what-if` skill for this one challenge: {mode} {target}, goal {goal}. Evidence so far: {why}. If you cannot start the skill, read its SKILL.md and references with `cat`. Every claim or attempt must be recorded with `xm what-if` inside this worktree, because the round is judged only by those records. Finding nothing is a valid result.
> Nobody can answer questions. Your permission covers local commits on this branch. Never push, merge, open a pull request, or touch another branch.
> When `break` or `prove` confirms a defect, fix it: add a regression test that fails first, fix the cause, commit, and repeat the evidence on the final commit (`recheck` for `break`, the same `try` for `prove`). Evidence counts only on the final content of the branch, so for `bugs` and `prove` commit all tests and checkers first and run every `try` after that. In `bugs`, only a test that you add or change on this branch counts as a result. Do not fix it when the fix needs a decision from the user: a change of public behavior, a data format, a new dependency, deleted data, or a choice between valid behaviors. Write that decision as a question with your recommendation.
> Run the tests that relate to your change, not the whole suite. Leave no uncommitted change.
> Answer in at most 10 lines: the result in one sentence, the numbers behind it, the cause at `file:line`, what you fixed, what you did not test, and the open questions.

When the agent returns, run `xm what-if loop finish --id <ID> --round <N> --summary "<one sentence>" --json`, with one `--question "<text>"` for each open decision. Write the summary in the user's language. The command reads the verdicts, runs the check on a changed branch, saves the records and scripts, and removes the worktree.

- Exit code 3: the check failed or changed the branch, and the round is still open. Send the reason to the same agent once. Changes by the check must be committed or discarded, and the evidence repeated on the new final commit. If it happens again, finish with `--error "<reason>"`.
- A refusal because of uncommitted changes or the wrong branch: send it to the same agent once, then finish with `--error`.
- The agent failed or did the work outside its worktree: finish with `--error`.

Then print one progress line, such as `3/10회 완료: 설정 동시 저장, 결함 1건 재현 후 수정`, and run `next` again in the same turn. Do not end the turn while the loop is active, except to wait for a running agent.

If the user interrupts to end the loop, finish the open round with `--error "stopped by the user"` and run `loop stop --reason "<text>"`.

### Step 4 — Completion report

Always report when the loop stops, for any reason. Read `xm what-if loop status --id <ID> --json` and build the report from it, not from memory. Write it to `report.md` in the `records` directory, and show the same text to the user. Use the user's language and this order:

```
what-if 루프를 마쳤습니다: <주제>
10회 중 8회 실행, 3시간 12분. 결함 3건 발견(2건 수정), 속도 개선 1건.
멈춘 이유: 3회 연속으로 새 결함이나 개선이 나오지 않았습니다.

| 회차 | 과제 | 결과 | 근거 | 브랜치 |
|---|---|---|---|---|
| 1 | 설정 동시 저장 | 결함 수정 | 10회 중 10회 재현, 수정 후 0회 | what-if-loop/…/1 |
| 2 | 목록 조회 속도 | 성과 없음 | 시도 3건 모두 기각 | 없음 |

결정이 필요한 것
1. (4회차) 잠금을 얻지 못하면 저장을 거부할까요? 권장: 거부

확정하지 못한 것: <error와 unsettled 회차, 이유>
실행하지 않은 것: <not_run 과제>
기록: <records 경로>
```

- Lead with what changed for the user: defects, fixes, and measured gains. Explain each productive round in one or two sentences under the table: the symptom, whether normal use can reach it, and the fix.
- Use the recorded outcome of every round. Translate the names:

| Outcome | 결과 | Meaning |
|---|---|---|
| `found` | 결함 발견(미수정) | Confirmed, and not fixed on the final commit |
| `fixed` | 결함 수정 | Confirmed, and gone on the final commit |
| `improved` | 개선 | Measured gain with a passing audit |
| `caught` | 테스트 추가 | A test added or changed in the round fails on a past bug and passes on the final commit |
| `proved` | 규칙 확인 | Holds on the stated finite domain |
| `no_finding`, `no_gain` | 성과 없음 | Tested, nothing confirmed or kept, or the existing tests already catch the past bugs |
| `unsettled` | 미확정 | Too little evidence for a verdict |
| `error` | 중단 | The round did not complete |

- Say that the branches are local and start from the base, not from each other. Two branches that change the same files can conflict.
- End with one question: which branches to turn into pull requests. Push or open one only after the answer.

## Common Rationalizations

| Rationalization | Reality |
|---|---|
| "The agent says that it fixed the defect, so the round is fixed." | The outcome comes from `loop finish`. A claim without a recorded verdict is `unsettled`. |
| "Three rounds at once would finish sooner." | Parallel load changes timings and race rates, so the verdicts would not hold. Run one round at a time. |
| "I can do this round myself and save an agent." | Ten rounds do not fit in one context. The fresh agent keeps later rounds as careful as the first. |
| "The queue is empty but two rounds are left, so I will add something small." | The count is a limit, not a quota. Let `next --searched` stop the loop. |
| "This fix changes behavior, but nobody is here to ask." | Record the question and leave the defect `found`. The user decides at the end. |
| "No topic was given, so I will pick one and use three rounds." | The user opened it without a topic to choose. Ask for the topic, then for one challenge or all of them. |
| "The fix passed every check, so I can open the pull request." | The approval covers local commits. Push only after the user chooses. |
| "The loop stopped early, so there is nothing to report." | Every stop needs the report: what ran, what it found, why it stopped, and what is open. |

## Verification

- `xm what-if loop status --id <ID> --json` shows `state: "stopped"`, and every round has an outcome.
- The report has one row per round, and its outcomes, questions, and branches match that output.
- `git worktree list` shows no worktree of a round, except one that `status` names.
- `report.md` exists in the `records` directory.
