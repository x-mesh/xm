---
name: build
description: Repository-grounded adaptive execution with deterministic quality gates; planning and legacy orchestration are paid for only when needed
allowed-tools:
  - AskUserQuestion
  - Read(/${CLAUDE_SKILL_DIR}/**)
---

# x-build — Evidence → Route → Native Execute

## Purpose

x-build의 기본 경로는 저장소 근거와 품질 관측 가능성을 조사하고, direct 또는 planned 경로를 선택한 뒤 host native agent로 실행하는 것입니다. 결정적 검증으로 품질을 판정할 수 있는 bounded task는 direct로 실행하고, 그렇지 않은 작업만 planning 비용을 지불합니다. 별도 project lifecycle, task database, worktree, meta-gate는 기본 경로에 포함하지 않습니다.

## Use When

- 사용자가 여러 파일이나 단계가 필요한 변경을 구현해 달라고 요청합니다.
- 구현 전에 저장소 조사와 명시적인 계획이 필요합니다.
- 사용자가 `build me ...` 또는 목표만 제시합니다.
- 사용자가 명시적으로 legacy `xm build` 명령을 요청합니다.

## Do Not Use When

- 한 파일의 명확한 소규모 수정처럼 별도 계획이 필요하지 않습니다.
- plan만 요청한 경우에는 x-plan을 사용합니다.
- Git 작업만 요청한 경우에는 git-kit을 사용합니다.

## Default Workflow

bare goal이나 `build me` 요청에는 다음 순서만 사용합니다.

1. 관련 코드 경로, public contract, 기존 구현, 관례, 테스트와 검증 명령을 조사합니다.
2. 사용자가 요청한 방법이 실제 목표를 달성하는지, 기능이 이미 있는지, 더 단순한 방법이 같은 결과를 내는지 판단합니다.
3. 다음 조건을 모두 만족하면 direct route를 선택합니다: 변경 범위가 bounded이고, 예상 파일이 독립적이며, task-specific failure mode를 test·property test·boundary test·stress budget 같은 결정적 검증으로 관측할 수 있습니다.
4. 공유 파일·넓은 설계 변경처럼 품질을 충분히 관측할 수 없거나 dependency가 불확실하면 planned route를 선택합니다. 각 task에는 목적, 예상 수정 파일, 실제 dependency, done criteria와 검증 명령만 포함합니다.
5. After `route decide`, ask in two steps. First, in one AskUserQuestion call, ask the content questions the root holds at this point (questions only the user can answer) and, when the change is large enough to need direction approval, show the direction and ask for approval once. Then confirm this run's plan and executor models under Model confirmation below (`route confirm`): the model questions, session keep, and the finish stage go in the next call. When there is no content question and no direction approval, skip the first call and ask only the model and finish-stage call. Never ask about facts the repository can answer.
6. direct route는 task-specific failure mode와 done criteria를 prompt에 넣어 host native agent로 실행합니다. planned route는 확정한 계획 모델로 x-plan Standard를 실행한 뒤(현재 세션과 같은 tier면 현재 세션, 다르면 planner agent) 그 결과를 확정한 executor agent로 실행합니다. `execution.lanes`가 true인 plan은 `xm build progress next`가 알려 주는 task를 모두 동시에 실행합니다. 그 밖의 실행은 순차 실행이 기본입니다.
7. 변경 때문에 실패할 수 있는 가장 가까운 기존 검증만 선택합니다. test, lint, build, review를 고정 checklist로 모두 실행하지 않습니다.
8. direct 결과가 결정적 quality gate에 실패하면 변경된 상태를 planning context로 재사용하지 않고 clean state에서 planned route로 한 번만 escalation합니다. escalation 사실과 두 경로의 비용·시간 차이를 관측 가능하게 남깁니다.
9. 확인된 결과, 실행하지 못한 검증과 남은 제한만 보고합니다.
10. After `route finish`, continue to the finish stage the user chose in step 5 (see Finish stage below): stop, open a PR, or land it.

### Runtime route contract

route를 추측으로 정하지 않습니다. 조사 후 실행 전에 다음 명령을 호출하고 JSON의 `route`, `decision_id`, `blockers`, `max_escalations`를 따릅니다. `--kind`와 파일 구성을 이용해 안정적인 class를 만들며, 필요할 때만 호환용 `--class`로 명시합니다. public contract, 외부 dependency, migration, security-sensitive 변경은 입력 risk와 관계없이 planned로 승격됩니다.

```bash
xm build route decide --kind bugfix|feature|refactor|docs|test|config|dependency|schema|security|architecture --scope bounded|broad --independent|--shared --files <comma-separated-relative-paths> --risk low|medium|high --failure-modes <count> --gates test,boundary,property,schema,stress,typecheck,build [--public-contract|--external-dependency|--data-migration|--security-sensitive] --json
```

- `direct`: `route start`로 baseline·예상 파일·gate 명령을 고정한 뒤 task-specific failure mode를 prompt에 넣어 실행합니다. `route verify`가 gate를 직접 실행하고 byte-bound receipt를 생성합니다. 실패하면 결과를 채택하지 않고 clean state에서 `route start --fallback`으로 planned route를 한 번만 실행합니다.
- `planned`: direct를 먼저 시도하지 않고 x-plan Standard → native execution으로 진행합니다.
- route 결정에서 요구한 gate를 실행할 수 없게 되면 direct 결과를 채택하지 않습니다.

실행은 다음 receipt 흐름을 사용합니다. `route verify`가 gate 명령을 직접 실행하며 command output은 receipt에 저장하지 않습니다. `route finish`는 receipt 이후 expected file이나 HEAD, `--allow-dirty`로 시작할 때 이미 dirty였던 파일이 바뀌면 결과 기록을 거부합니다. 비용은 같은 decision에 결합된 actual cost event를 자동 합산하고, 없으면 추측하지 않고 `null`로 남깁니다.

```bash
xm build route start --decision-id <id> --expected-files a,b --gate-cmd 'test=bun test ...' --gate-cmd 'boundary=node ...' --json
# host native agent 실행
xm build route verify --decision-id <id> --json
xm build route finish --decision-id <id> --json
```

`--gate-cmd`는 gate마다 한 번만 받습니다. 같은 gate에 명령이 여러 개면 `--gate-cmd 'boundary=ruff check ... && black --check ...'`처럼 `&&`로 묶습니다. 같은 gate를 두 번 넘기면 `duplicate gate command`로 거부됩니다. `route start`는 작업 트리가 깨끗해야 시작합니다. 계획 단계에서 만든 PRD처럼 커밋하지 않은 선행 파일이 있으면 먼저 커밋하거나 `--allow-dirty`를 붙입니다. `--allow-dirty`는 그 파일들의 hash를 baseline에 기록합니다. An untracked file under `.xm/` is xm's own state: the route commands leave it out, so it needs no `--allow-dirty` and is never an unexpected change, whether or not the repository ignores `.xm/`. A file under `.xm/` that git tracks still counts. 하위 명령의 옵션은 `xm build route <verb> --help`로 확인합니다.

`route start` runs each gate once on the untouched tree and stores pass or fail, so it takes as long as one gate pass. If that pass changes a file that the route commands count (a tracked file, or an untracked file that is not ignored and not under `.xm/`), `route start` fails and names the files without creating a lease. Restore them, make the gate write to an ignored path or outside the repository, and start again. Writes to an ignored path, and to an untracked file under `.xm/`, are allowed. The `route verify` receipt then lists `gates_passing_before_change`: the gates that passed before the change and still pass. For a `bugfix` or `feature`, such a gate did not observe the change. Name those gates in the final report and do not cite them as evidence that the change works. For a `refactor` the list is expected to hold every gate. The list never fails a run.

On the planned route, run `route start` after the plan is saved and before the first executor agent. Pass the `expected_files` of every plan task as `--expected-files`, and take each gate command from the plan's `validation.commands` and task `verify_commands`. Never pass a file that the run does not change, or a command that cannot fail (`true`, `:`, `exit 0`), to obtain a lease. When no plan command observes a required gate, stop and report that the plan does not cover that gate.

Start no executor agent without a lease. When `route start` exits non-zero, or `progress start` does for a task of a tracked plan, fix the cause that the error names and run the command again, or stop and report the error to the user. Never continue untracked: a run without a lease leaves no receipt, and `route verify` and `route finish` cannot record it. The lease guard hook enforces this for a `route start` that fails after the decision, confirmation, and lease checks: it blocks each Agent call of the session until a start succeeds. A start that fails at one of those checks (an unknown or unconfirmed decision, or a lease that already exists) leaves no record, and the guard does not block. `xm setup` installs the hook for every project, and `xm build hooks install` adds it to one project. Giving up the run is the user's decision: run `xm build route abandon --decision-id <id>` to release the guard only after the user says so.

`route start` and `progress start` record HEAD as the baseline, so both need a git repository with at least one commit. Check this in step 1. When the directory has no repository or no commit, ask the user before `git init` or the first commit, in the AskUserQuestion call of the model questions. Leave `.xm/` out of that commit: xm rewrites its state on every run, so a state file that git tracks makes `route start` refuse the tree.

Direct verification 실패 시 작업 트리를 baseline으로 복원하거나 clean worktree를 준비한 다음 `route start --decision-id <id> --fallback`을 실행합니다. fallback이 끝나면 같은 `verify → finish`를 사용하며 outcome은 자동으로 `escalated`가 됩니다. 비용은 같은 `decision_id`에 결합되고 `cost_source=actual`인 x-build cost event를 `finish`가 자동 합산하며, 없으면 null로 남깁니다. `route record`는 기존 호출자 호환과 수동 복구용이며 기본 workflow에서는 사용하지 않습니다.

planned route의 `verify`가 gate는 모두 통과했는데 선언하지 않은 파일이 바뀌어서만 실패했고, 그 변경이 gate 통과에 필요하다면 되돌리지 말고 `xm build route close --decision-id <id>`로 닫습니다. close는 사유와 파일 목록만 남기고 outcome을 기록하지 않으므로 accepted로 세지 않고 task class를 quality failure로 표시하지도 않습니다. 되돌려도 gate가 통과하는 변경이면 되돌린 뒤 다시 `verify`합니다.

세션이 끊기면 `xm build route status [--decision-id <id>]`로 lease와 다음 action을 확인합니다. 작업 트리가 기록된 baseline과 완전히 같을 때만 `xm build route abandon --decision-id <id>`로 중단 lease를 닫습니다. 변경이 있으면 abandon하지 않고 `verify`하거나 변경을 보존한 채 복구합니다.

`route decide` can return `planned` based on past results of this task class. Follow the returned `route` and `blockers` as they are. To see the evidence, run `xm build route report --class <task-class> --json`. telemetry에는 task 내용, prompt와 파일명을 저장하지 않습니다.

기본 경로에서는 `.xm/build` project, phase state, PRD 복제본, task status, `run`, `task-check`, `review-group`, `group-check`, circuit breaker, forecast 또는 lifecycle quality gate를 만들거나 호출하지 않습니다.

### Model confirmation

Confirm the models once after `route decide` and the call for content questions and direction approval (Default Workflow step 5), before planning or execution starts. decide 출력의 `model_routes`는 config 기본값이고, 이번 실행에 쓸 모델은 `route confirm` 출력의 `model_routes`입니다. `route start`는 confirm 기록이 없는 decision을 거부합니다.

```bash
xm build route models --host claude|codex --session-model <현재 세션 model id> [--plan <model>] [--exec <model>]
xm build route confirm --decision-id <id> --host claude|codex --session-model <현재 세션 model id> [--plan <model>] [--exec <model>] --source asked|args|default
```

- `--host`는 현재 host입니다(Claude Code는 `claude`, Codex는 `codex`). `--session-model`은 시스템 프롬프트에 적힌 현재 세션의 정확한 model id입니다. 확인할 수 없으면 `unknown`을 넘기며, 이 경우 계획은 agent로 판정됩니다.
- 사용자가 `--plan`이나 `--exec` 인자를 주었으면 묻지 않고 그 값과 `--source args`로 확정합니다.
- 같은 세션에서 사용자가 앞서 "이번 세션 동안 유지"를 골랐다면 묻지 않고 그 값을 `--plan`/`--exec`로 넘겨 `--source args`로 확정합니다.
- Otherwise, check the defaults with `route models`, then ask in one AskUserQuestion call, after the call for content questions and direction approval, and confirm the chosen values with `--plan`/`--exec` and `--source asked`. Direction approval is never part of this call. planned는 계획 모델 질문과 실행 모델 질문을 따로 넣고, direct는 실행 모델 질문만 넣습니다. 각 질문의 첫 선택지는 현재 값(권장)이고, 나머지 선택지는 haiku·sonnet·opus·fable 중 다른 값입니다. 세션 유지는 질문을 하나 더 넣어 "이번 실행만 / 이번 세션 동안 유지"로 묻습니다.
- direct route가 planned로 escalation되면 다시 묻지 않습니다. confirm은 decision마다 한 번만 기록되므로 그때 기록된 계획 모델(direct에서는 묻지 않은 기본값)로 계획합니다.
- 질문에 가격을 넣지 않습니다. x-kit 가격표가 현재 모델 가격보다 낡았습니다.
- `--source default`는 AskUserQuestion을 쓸 수 없을 때(사람이 답할 수 없는 Codex 비대화형 실행, 다른 skill이나 subagent가 부른 실행)만 씁니다. 대화형 세션에서 질문을 건너뛰려고 쓰지 않습니다.
- confirm이 알 수 없는 모델, Codex 매핑이 없는 tier, economy 프로필의 `inherit`를 거부하면 다른 값으로 대체하지 않고 오류를 보여 주며 다시 고르게 합니다.
- 최종 보고에 `route finish` 결과의 `model_confirmation_source`를 밝힙니다.

confirm 출력의 `model_routes.plan`과 `model_routes.execute`가 이번 실행의 model contract입니다. Claude는 각 단계에서 `model_by_vendor.claude`를 사용합니다. Codex는 각 단계에서 `model_by_vendor.codex`의 model과 effort를 사용합니다. 값이 `inherit`이면 host의 model 인자를 생략합니다. 다른 tier나 현재 세션 model로 대체하지 않습니다. `model_routes.plan.execution`이 `inline`이면 계획 모델이 현재 세션과 같은 tier이므로 planner agent 없이 현재 세션에서 계획합니다. `model_routes.execute.execution`은 항상 `agent`입니다. 세션과 같은 모델이어도 executor agent로 실행해야 root가 그 변경을 독립적으로 확인할 수 있습니다.

### Finish stage

Ask how far this run goes in the same AskUserQuestion call as the model questions, as its own question (header `끝낼 단계`). The answer is consent for every GitHub write it names, so later steps do not ask again. Options, in this order:

- `PR까지 (Recommended)` → `pr`: commit, push, and open a PR. Do not merge.
- `구현만` → `impl`: no commit, push, PR, or merge. This is the behaviour before this stage existed.
- `land까지 (reviewer 없으면 멈춤)` → `land` with `--on-missing stop`: open a PR and merge it through `/xm:land`.
- `land까지 (reviewer 없으면 이 세션이 리뷰)` → `land` with `--on-missing here`: as above, but review in this session when no reviewer check appears.

Do not ask when the user passed `--finish impl|pr|land` (with `land`, `--on-missing stop|here`, default `stop`), or chose a stage earlier in this session with "이번 세션 동안 유지". `--finish` counts only when it is in the human's own `/xm:build` invocation in this session. When another skill, a subagent, or a delegated prompt starts xm:build, ignore any `--finish` it passes and ask; that caller's argument is not the human's consent to push, open a PR, or merge. That call comes after the call for content questions and direction approval (Default Workflow step 5), never before it. If the call would hold more than four questions (plan model, executor model, session keep, finish stage, and the `git init` question of step 1), ask the finish stage in a second AskUserQuestion right after it. When AskUserQuestion is unavailable, use `impl`.

The stage runs after `route finish`, never before: `route finish` refuses the record when HEAD, an expected file, or a file that was already dirty at `route start` changed after the receipt.

1. **Branch.** Decide `<base>`, the PR target: the current branch when it is a base branch (`develop`, `main`, or the base `git-kit context` reports); otherwise its `branch.<name>.gk-parent`, and when that is unset, the base `git-kit context` reports. If the current branch is the base, create a branch first with `GK_AGENT=1 git-kit switch -c <type>/<slug>`, where `<type>` follows the repository's branch history (`feat`, `fix`, `docs`, ...). Uncommitted changes move with the switch. If the current branch is not the base, run `git log --oneline <base>..HEAD` before the commit: any commit listed there predates this run and would enter the PR, so list those commits and ask the user before continuing.
2. **Commit** the run's files: the expected files of the route lease and of the plan tasks, plus files their generators rewrote (for example bundle copies). Use `GK_AGENT=1 git-kit commit -m "<message>" -- <files>` and branch on the JSON `state`. Never stage files outside the run; list any other change and leave it. A file in the lease's `baseline_dirty` list (printed by `route start`, set with `--allow-dirty`) already had uncommitted changes before the run, so committing it would publish them too. If a file to commit is on that list, commit nothing, list those files, and ask the user.
3. **PR.** Start `Skill: xm:write` with `pr --base <base> --publish-approved`, with `<base>` from step 1. xm:write still shows the text and pushes the branch.
4. **Land** (`land` only). Start `Skill: xm:land` with `<pr> --on-missing stop|here` from the answer. Its stops (blocking acceptance, fix limits, churn) still ask the user.
5. **Report** the PR URL, and for `land` the merge commit or the stop reason.

A failed step stops the chain: report the step, its output, and what is left undone. Never retry a push or a merge around a failure.

## Execution Principles

### Smallest sufficient change

- 실제 목표를 충족하는 가장 작은 변경을 선택합니다.
- 요청하지 않은 abstraction, compatibility layer, configuration, telemetry, state tracking 또는 문서를 미리 추가하지 않습니다.
- 단순한 문제를 framework나 workflow로 확대하지 않습니다.
- 측정하지 않은 품질, 안전성 또는 성능 개선을 주장하지 않습니다.

### Fallbacks require evidence

fallback은 다음 조건을 모두 만족할 때만 추가합니다.

1. primary 경로에 구체적이고 현실적인 실패 조건이 확인됐습니다.
2. 명확히 실패시키는 것보다 fallback이 사용자 목표에 더 적합한 이유가 있습니다.
3. fallback이 실행됐다는 사실을 결과나 로그에서 확인할 수 있습니다.
4. primary와 fallback의 동작 차이가 명시돼 있습니다.
5. 두 경로를 각각 테스트할 수 있습니다.

조건이 부족하면 명확히 실패합니다. broad catch, 빈 결과 또는 임의 기본값으로 실패를 성공처럼 숨기지 않습니다.

### The request is also a hypothesis

- 요청한 방법이 underlying goal을 달성하는지 확인합니다.
- 기존 기능이나 더 단순한 대안이 있는지 먼저 조사합니다.
- 비용과 복잡도가 기대 효과보다 큰지 판단합니다.
- 보안, 데이터 손실, 호환성 또는 운영 위험을 불필요하게 높이면 그대로 구현하지 않습니다.
- 전제가 약하면 확인한 근거와 가장 저렴한 적정 대안을 제시합니다.
- 요구가 타당하면 추가 의식 없이 실행합니다.

### Validation over ritual

- 먼저 변경으로 인해 깨질 수 있는 동작을 식별합니다. 이를 직접 확인하는 가장 작고 관련성 높은 기존 검증만 실행합니다.
- test는 동작이나 회귀 위험이 있을 때, lint는 해당 파일에 적용되는 정적 규칙 위험이 있을 때, build는 compile/type/bundle/package 경계를 바꿀 때만 실행합니다.
- review는 사용자가 요청했거나 보안, 데이터 손실, migration, concurrency, public API 또는 넓은 diff처럼 재검토할 실질적 위험이 있을 때만 수행합니다.
- 관련 검증이 없거나 실행 가치가 없으면 생략하고 이유를 보고합니다. test, lint, build, review를 의식적으로 전부 실행하지 않습니다.
- 새 gate는 기존 검증이 놓치는 구체적인 실패를 대상으로 하고 고유 적발 효과를 측정할 수 있을 때만 제안합니다.
- 문제가 재현되지 않거나 더 단순한 방법이 목표를 달성하거나 성공을 관측할 수 없으면 작업을 축소하거나 중단합니다.

## Planning Contract

- 기본 planning은 x-plan Standard의 inspect → clarify → draft → critique → finalize 방식을 따릅니다.
- planned route에서 `model_routes.plan.execution`이 `inline`이면 현재 세션에서 x-plan Standard 전체를 수행합니다. 1단계에서 조사한 근거를 다시 조사하지 않고 evidence로 씁니다.
- `model_routes.plan.execution`이 `agent`이면 `model_routes.plan`으로 planner agent를 먼저 시작하고, 그 planner agent 안에서 x-plan Standard 전체를 수행합니다. 이때 현재 root session에서 plan을 대신 작성하지 않습니다.
- The x-plan Standard interview, inline or in the planner agent, runs after the models are confirmed (`route confirm`). It is separate from the content questions of Default Workflow step 5, which the root already held from its own inspection. Give the planner the answers to those content questions with the requirements, so that it does not ask them again.
- The root asks the planner agent's questions in both rounds: the first round (Standard step 2) and the post-draft check (Standard step 3). In each round the planner agent returns the session id and the questions it saved, and stops. The root asks them with AskUserQuestion and passes the answers back, so the planner agent continues the same `--session`.
- When the planner agent returns the plan, the root shows the plan's `## Assumed without confirmation` section to the user first, and passes any correction back to the planner agent the same way.
- Quick은 사용자가 명시적으로 요청할 때만 사용합니다.
- Questions follow x-plan Standard: ask every question only the user can answer, four per AskUserQuestion call, in consecutive calls until all are asked.
- 계획은 확인된 경로, API와 검증 명령만 사용합니다. 추측으로 executable 상태를 만들지 않습니다.
- plan artifact가 필요하면 x-plan의 `.xm/plan` 저장만 사용합니다. 같은 내용을 `.xm/build`에 복제하지 않습니다.
- planner agent가 저장한 plan artifact와 envelope를 다시 읽고 `executable=true`인지 확인합니다. plan artifact가 없거나 `executable=false`이면 실패를 보고하고 중단합니다.
- plan 생성이 실패하면 execute로 진행하지 않습니다. 임시 prompt나 root session의 초안으로 plan을 대체하지 않습니다.

## Native Execution Contract

- agent batch 전에 실제 사용할 model과 task 수를 한 줄로 알립니다.
- direct route와 planned route의 Execute는 `route confirm` 출력의 `model_routes.execute`를 사용합니다. Claude는 `model_routes.execute.model_by_vendor.claude`를 사용합니다.
- task prompt에 Execution Principles와 task-specific done criteria를 포함합니다.
- When the plan lists `out_of_scope`, put the list in every task prompt and tell the executor not to implement those items. Add a task's `verify_commands` to its prompt as the commands that decide whether the task is done. When the plan has `execution.notes`, put them in every task prompt next to `out_of_scope`: they hold the context that every executor needs, such as where the code builds or the order in which lanes merge.
- With `execution.lanes: true`, start every task that `xm build progress next` returns, as soon as it returns it (see Plan progress tracking). Do not hold a ready task back only because another one is unfinished: each lane has its own tree, so a half-finished edit in one cannot break the check of another. A lane does not isolate state outside the tree. `progress next` knows files and dependencies only, and a saved plan can rely on its `steps` order to keep such tasks apart. Before the first start, read the tasks and their `verify_commands`. When two tasks that do not depend on each other use the same fixed port, database, or device, start the second one only after the first one is merged.
- Without lanes, run tasks one at a time by default. Run them in parallel in one tree only when their expected files, shared state, dependencies, and validation environment are all independent. Do not create worktrees by hand to get around this.
- Without lanes, a contract dependency is the only exception to the dependency condition above. When the plan puts a task in the `steps` entry of a task it depends on and lists that dependency in the task's `contract_deps`, start the two together (send their executor agents in one message). The other conditions still apply: tasks that start together list no common expected file and share no state. Verify every task of an entry before the next entry starts.
- For a task that starts beside a task in its `contract_deps`, put the producing task's done criteria in its prompt as the interface to code against. Tell its executor that the producer is written at the same time: it must not read, edit, or wait for the producer's files, and it is done when its own files are written. Do not give it the task's `verify_commands` to run: they can need the producer's result, so the root runs them through `progress verify`. Tell the producer's executor that a consumer codes against the interface in its done criteria, and to stop and report when it cannot implement that interface as written.
- agent의 완료 주장을 그대로 신뢰하지 않고 변경 파일과 기존 검증 결과를 확인합니다.
- native 실행 실패 시 임의로 legacy harness로 fallback하지 않습니다. 실패 원인을 보고하고 같은 native 경로에서 수정하거나 사용자 결정을 요청합니다.
- direct → planned escalation은 legacy harness fallback이 아닙니다. task-specific deterministic gate가 구체적인 실패를 검출했고 clean state에서 재실행할 때만 한 번 허용합니다.
- public test 통과만으로 fast route 품질을 증명하지 않습니다. 숨은 경계와 실패 모드를 관측할 gate가 없으면 처음부터 planned route를 사용합니다.

### Plan progress tracking

When executing an executable x-plan session (`.xm/plan/<run-id>/`):

- Before each task, run `xm build progress start --plan <run-id> --task <id>`.
- After the task, run `xm build progress verify --plan <run-id> --task <id>`. A task with `verify_commands` is checked by them, and the plan's `validation.commands` run with it only when it is the last task left to verify. A task with no `verify_commands` is checked by the plan's `validation.commands`. The task is checked off only if every command that ran passes.
- `progress verify` exits 0 with status `deferred` in two cases: a task with no `verify_commands` fails a plan-wide command while another task is still open, or the task's own commands pass while a task it depends on is not checked off. A deferred task is not checked off. Read the failed command: when the task's own work causes the failure, fix it now. Otherwise go on to the next task. The deferred task is checked off with the task whose verification makes the plan-wide commands pass, when its own commands still pass and its files still differ from the start. The result lists a task that stays deferred under `still_deferred` with the reason: fix that task and verify it again.
- A plan is done only when `progress show` lists every task as verified. A run that ends with a deferred task is not done: report the task and the failed command.
- Treat a verify failure (exit code 2) as the task not done. Fix the work and verify again.
- Without lanes, for tasks that start together, run `progress start` for each task before its agent starts. Run `progress verify` only after every agent of that entry has returned, and verify a dependency before its consumer. A verify command can read the whole tree, so a file that another agent has half written can fail it. `progress verify` exits 1 and names the dependency when a dependency of the task is neither verified nor deferred.
- When a task with `contract_deps` fails verification, continue the agent that wrote it with the failed command (Claude Code: SendMessage to that agent). A new agent has to load the whole context again.
- When the plan sets `execution.lanes: true`, `xm build progress next --plan <run-id> --json` decides what runs, not the `steps` entries. A task that can run beside another one gets its own git worktree (a lane). A task that always runs alone stays in the root. Repeat this loop until `done` is true:
  1. Run `progress next`. When its output has `missing_work`, the branch in the root does not have the work of those done tasks: stop, also when `done` is true, and tell the user which tasks are missing. For each id in `start`, run `progress start`. When it prints a `lane_path`, put that path in the executor's prompt, and tell the executor to edit only inside it and not to commit or run `xm build progress` commands. Send all of these executor agents in one message, in the background. When the host refuses more agents, start the remaining tasks as the earlier agents return.
  2. When any one agent returns, handle that task at once. Do not wait for the other agents. For a lane, run `progress verify` (success is `lane_verified`, not checked off), then `progress merge`. For a root task, run `progress verify`, then commit its files, new ones included, also when it is deferred. A lane branches from HEAD, so `progress start` refuses a lane while the root has uncommitted changes to tracked files or an uncommitted new file of a finished task. `progress merge` merges into the branch that is checked out in the root, so keep one branch there for the whole plan. `progress start`, and `progress verify` of a contract consumer, exit 1 when that branch does not have the work of a finished task they need: check out or merge the branch that the message asks for.
  3. Go back to 1. Each merge can release new tasks.
  - `progress next` starts a task beside the producer in its `contract_deps`. When the consumer returns first, leave its lane and merge the producer first. `progress verify` merges the root into a lane before it runs the commands, so the consumer is checked with the producer's work. It refuses until the producer is verified or deferred. When the producer is deferred, its merged work is already in the root: verify and merge the consumer as usual. The consumer is then recorded as deferred too, and both are checked off when the plan-wide commands pass.
  - Merge one lane at a time. `progress merge` refuses a lane that changed a file outside the task's `expected_files`. It commits the lane as `chore(lane): <title> (<id>)`, merges it, runs the task's `verify_commands` in the root unless the merged tree is exactly the one that the lane was checked with, records the result, and removes the lane. Merge a lane right after its verify: another merge in between makes the commands run a second time. Never write these commits yourself. A `progress start` during a merge waits for it, and exits 1 with the pid of the merge when the merge takes longer than 5 seconds: run the start again after the merge, and do not commit the files of a running merge.
  - When a lane fails `progress verify` or `progress merge`, continue its agent with the failed command (Claude Code: SendMessage). Keep the loop going for the other tasks. A verify failure after the merge aborts the merge, and the task stays `lane_verified`.
  - When `progress verify` says that its result is not recorded, the task was merged or started again while it ran. This is not a failed check: do not continue the agent for it, run `progress next`.
  - `merge_conflict` (exit 2) leaves the root unchanged. In the lane, merge the root branch and resolve the conflicts. Then run `progress verify` and `progress merge` for the task again. The output lists these commands.
  - When `start` and `running` are both empty and `done` is false, a task is still deferred after every other task is done: run `progress show`, fix that task, and continue.
- Never edit `tasks.md` or `progress.json` by hand. Both are generated.
- `progress` needs the source tree in the repository that holds `.xm`: it records the local `HEAD`, hashes `expected_files` there, and runs the commands there. When the code builds on another host, do not mark the plan executable for progress tracking; tell the user instead. Each command stops after 120 seconds unless the plan sets `execution.command_timeout_seconds`.
- At the end, run `xm build progress show --plan <run-id>` and report it to the user.

## Explicit Legacy Opt-In

기존 CLI는 호환성을 위해 남아 있지만 사용자가 명령이나 기능을 명시한 경우에만 실행합니다.

- `xm build init|list|archive|status|next|research|legacy-plan|phase|gate|tasks|steps|run|quality|close`
- `xm build run --worktrees`
- `xm build task-check|review-group|group-check`
- forecast, effectiveness, export와 기타 분석 명령

legacy 명령은 요청한 명령까지만 실행합니다. 다음 phase, gate 또는 worktree workflow를 자동으로 연결하지 않습니다.

### Worktree execution

Legacy experimental opt-in only입니다: `xm build run --worktrees`가 대상입니다. 사용자가 worktree 실행을 명시했을 때만 사용합니다. `execution.lanes`를 설정한 plan의 lane은 이 명령과 별개인 native 경로입니다(Plan progress tracking). 측정된 작은 task에서는 pass-rate 향상 없이 overhead가 발생했음을 밝힙니다. 쓰기 범위가 불확실하면 worktree 병렬화를 추측하지 않고 native sequential 실행을 제안합니다.

## Routing

- no arguments: 사용자가 달성하려는 목표를 한 문장으로 묻습니다.
- bare goal / `build me ...`: Default Workflow를 실행합니다.
- `plan ...`: x-plan과 동일한 engine으로 계획을 만들어 `.xm/plan`에 저장하고, 계획이 executable이면 현재 프로젝트로 자동 import해 PRD·task·step을 생성합니다. draft이면 import하지 않고 이유를 알립니다. 이 alias는 deprecated이며 새 사용자는 `xm plan`을 사용합니다.
- `legacy-plan ...`: 기존 x-build PRD·task·phase planner를 명시적으로 실행합니다.
- 명시적인 legacy subcommand: 해당 `xm build` 명령만 실행합니다.
- 병렬 실행, `worktree`, `task-check`, `review-group`, `group-check`는 명시적 요청이나 위의 독립성·효용 조건 없이는 자동 선택하지 않습니다. `execution.lanes` plan의 lane은 예외입니다.

## Model Disclosure

native agent batch 전에 실제 model을 알립니다. 여러 model이면 task별로 구분합니다. model을 확인할 수 없으면 추측하지 말고 provider default라고 표시합니다.

planned route에서는 plan과 execute model을 모두 알리고, 계획을 현재 세션에서 하는지 planner agent로 하는지도 알립니다. Claude plan은 `model_routes.plan.model_by_vendor.claude`, Codex plan은 `model_routes.plan.model_by_vendor.codex`를 사용합니다. Codex Execute는 `model_routes.execute.model_by_vendor.codex`를 사용합니다.

### Korean output style (avoid AI-slop)

Universal (both modes):
- Drop empty intensifiers ("매우 / 완벽하게 / 강력한 / 원활하게 / 혁신적인") unless they carry a specific, real claim.
- No forced rule-of-three or "~뿐만 아니라 ~까지" balance that adds no fact.
- No hedged non-conclusions ("결국 상황에 따라 다르다 / 균형이 필요하다"). End on a concrete fact, number, or next action.

Developer mode: terse and direct — lead with the result; state findings/actions without a 권고형 결말 pile-up.
Easy/normal mode: accessible Korean, polite guidance, and short explanations for unfamiliar terms. Keep commands, flags, paths, and proper nouns in English.

## Common Rationalizations

| Excuse | Reality |
|--------|---------|
| "`route start` failed, but the plan is clear, so I'll start the executors and record the run later." | A run without a lease leaves no receipt, and `route verify` and `route finish` cannot record it afterwards. Fix the cause that the error names and start again, or stop and report the error. |
| "The decision needs a gate command, so `test=true` is enough to get the lease." | A command that cannot fail observes nothing, and the receipt lists it under `gates_passing_before_change`. Take each gate command from the plan's `validation.commands` and `verify_commands`. When none fits a required gate, stop and report that gap. |
| "`--expected-files` only needs a path, so I'll pass a file that exists." | The declaration is fixed at `route start`. `route verify` fails when a file outside it changed, and when no file inside it changed. Pass the `expected_files` of every plan task. |
| "The repository has no commit, so I'll run `git init` and commit to get past the error." | Creating a repository or a commit is the user's decision. Ask first, and leave `.xm/` out of that commit. |
| "The tasks touch different files, so I can start them all together." | Disjoint files are not independence: tasks that share state, a compile or test unit, or a validation command break each other's checks. Run tasks in parallel only when all of those are independent, and start a task beside a task it depends on only when the plan lists that dependency in `contract_deps`. With `execution.lanes: true` each task has its own tree, and `progress next` makes this decision. |
| "Two agents are still running, so I'll wait for the whole batch before I verify." | In a lanes plan, each merge can release the next task. Verify and merge a lane when its agent returns, then run `progress next` again. |
| "The consumer's checks need the producer, so its executor can wait for the producer and run them." | The executor of a contract consumer is done when its files are written. The root runs `progress verify` after both agents return, the dependency first. |
| "The agent reported that the task is done and the tests pass." | A report is not a check. `progress verify` and `route verify` run the commands and compare the files, so run them before the result counts. |

## References

legacy CLI의 정확한 명령과 JSON contract가 필요할 때만 다음 문서를 읽습니다.

- `references/commands.md`
- `references/cli-skill-protocol.md`
- `references/environment-detection.md`

## Codex Runtime Mapping

- 사용자 입력은 현재 skill mention 뒤에 오는 텍스트입니다.
- Default Workflow 실행은 Codex native subagent 또는 `codex exec`를 사용합니다.
- plan은 x-plan skill을 사용하고, legacy CLI는 `xm build <command>`를 그대로 호출합니다.
- user-owned blocker, 방향 승인과 모델 확인만 structured user-input을 사용합니다. 모델 확인은 `route confirm --host codex`로 확정하며, 사람이 답할 수 없는 비대화형 실행(`codex exec`)에서만 `--source default`를 씁니다.
