---
name: plan
description: Produce an implementation plan from requirements, show it as readable Markdown, and persist a machine-readable PlanEnvelope under .xm/plan. Use for planning without x-build lifecycle or execution.
allowed-tools:
  - AskUserQuestion
---

# x-plan

<Purpose>
Turn requirements into one grounded implementation plan: inspect the repository, check the requirements, ask the user every question only the user can answer, draft, critique, and persist a machine-readable PlanEnvelope under `.xm/plan` next to a readable Markdown plan. x-plan plans only; it never executes tasks or creates `.xm/build` projects.
</Purpose>

<Use_When>
- The user asks for a plan before implementation ("plan this", "계획 세워줘", "구현 계획", "/xm:plan").
- x-build's planner, another skill, or a subagent needs a saved executable PlanEnvelope.
- An existing plan session continues with `--session <run-id>`, or an envelope needs `--validate` or `--persist`.
</Use_When>

<Do_Not_Use_When>
- The user wants tasks executed. Use `xm:build`, which imports the envelope.
- The user wants the legacy PRD/task/phase lifecycle. Use `xm build legacy-plan`.
- The user wants multi-model debate or brainstorming rather than a plan. Use `xm:op`.
</Do_Not_Use_When>

## Planning Principles

- Keep the plan proportional to the work. Prefer the smallest approach that satisfies the user's actual goal; do not inflate a local change into a framework, migration, compatibility layer, or lifecycle.
- Treat the request as a hypothesis. Verify that the requested method achieves the underlying goal, check whether the repository already provides it, and surface a simpler adequate alternative when one exists.
- Do not invent fallbacks. A fallback belongs in the plan only when a concrete failure condition is evidenced, explicit failure would be worse, activation is observable, behavior differences are documented, and both paths have a test. Otherwise require a clear failure.
- Separate verified repository facts, inferences, and unresolved user-owned decisions. Never make a plan executable by guessing paths, APIs, validation commands, or risk assumptions.
- Identify what the change can break, then select only the smallest existing validation that directly observes that risk. Do not list test, lint, build, and review as a fixed checklist. Explain any intentionally omitted check. Propose a new gate only for a named failure that existing checks miss and only with a measurable unique-catch criterion.
- Enumerate failure modes for every risk-domain requirement (parsing, matching/regex, caching, concurrency/locking, queues, auth, crypto, input handling, streaming, protocol), and say how the code should behave when the limit is reached — not just how to test it. A measured experiment (`docs/phase-model-routing-experiment.md`) found the prescription's resolution, not the enumeration's presence, is what makes a cheaper execution model match a stronger one on robustness. A requirement with genuinely nothing to defend takes `mode: "none — <justification>"`; silence is not the same claim.
- Plan for the shortest critical path. When an executable plan has two or more tasks that can overlap, set `execution.lanes: true` and give every task its own `verify_commands`: x-build then runs each overlapping task in its own worktree, starts it as soon as the tasks it needs are verified, and merges the worktrees one at a time. A shared compile or test unit (one Go package, module, or crate) does not prevent this, because each lane has its own tree. A task without `verify_commands` blocks every other task while it runs. Leave `lanes` off when no two tasks can overlap, when the checks share state outside the tree (a fixed port, one database, one device), or when the tasks are so small that a worktree and a merge cost more than they save. Without lanes, plan sequential execution by default: two tasks share a step only when their files, shared state, dependencies, and validation environments are independent, or for a contract dependency.
- Keep shared files from forcing an order. Two tasks that list the same file never overlap, even with no dependency between them. When several tasks would each add a line to one hub file (a command registry, a router, an entry point, a locale file), let each task write its own new file and give the hub edits to one short wiring task that depends on them. Do this only when each task can be verified without the wiring, and never split a file that the change does not need to split.
- Split the longest task first. The plan cannot finish faster than its longest chain of dependent tasks, so a split elsewhere saves nothing. Split only where both parts have their own files and their own check.
- Declare only real dependencies. A task depends on another only when it needs that task's files, interface, or output. Do not chain every task behind the previous one: a README task that documents the final flags depends on the task that defines those flags, not on every task before it.
- Separate a contract dependency from an output dependency. A task has a contract dependency when it can write all of its files from an interface that the plan fixes, and needs the other task's result only to run its checks. List that task in `contract_deps` as well as `depends_on`, and write the interface into the producing task's `done_criteria` in enough detail to code against: every name, parameter, return and error shape, file path, and config field the consumer uses. Such a pair can share a step, with or without lanes, so the consumer does not wait for the producer to finish; it is the only dependency two tasks of one step may have. Keep an output dependency when the consumer must read the producer's result to decide what to write, when both tasks list the same file, or when any part of the interface is still open at plan time.
- Stop or shrink the plan when the problem is not reproducible, a simpler path achieves the goal, complexity has no measurable benefit, or success cannot be observed.

## Mode selection

When the user did not name a mode, use Standard. Do not ask which mode to use, and do not run a recommender to pick one. Use Quick or Ultra only when the user names it explicitly.

Quick creates the deterministic scaffold immediately. Standard adds repository inspection, a focused interview, and critique, and ends after inspection when the change qualifies for its inline exit. Ultra adds multi-model architect/implementer/critic synthesis to the Standard workflow.

- Standard (Recommended): inspect, interview, draft, critique, and finalize one grounded plan.
- Quick: use the existing deterministic requirements-to-task scaffold without an interview.
- Ultra: run the Standard workflow, then synthesize multi-model architect/implementer/critic candidates.

Treat explicit quick, standard, ultra, --mode, or an exact model list as already selected. Ultra is always explicit and is never auto-selected. During --validate, --persist, session continuation, or other machine-oriented CLI operations, keep the mode the operation already carries.

## Workflows

### Quick

Run the existing deterministic scaffold path. It converts requirement lines directly into tasks, keeps unresolved planning decisions open, renders the plan, and saves the flat PlanEnvelope JSON under .xm/plan. Do not inspect or interview.

### Standard

#### Planner model (direct runs only)

Confirm the planner model once before step 1, only when the user invoked x-plan directly in this session. Skip this section when x-build's planner, another skill, or a subagent called x-plan, during --validate, --persist, or --session continuation, and in Ultra, which names its models explicitly.

1. Run `xm build route models --host claude|codex --session-model <exact model id of this session> [--plan <model>]`. `<model>` is haiku, sonnet, opus, fable, inherit, or a vendor:model[:effort] pin. Pass `unknown` as the session model when the system prompt does not state it.
2. If the user passed `--plan-model <model>`, pass it as `--plan` and do not ask. Remove `--plan-model <model>` from the requirements before any `xm plan` call: that CLI rejects unknown options. Otherwise ask once with AskUserQuestion: keep the shown planner model (Recommended), or pick another. Do not record this question in questions.json: it chooses who plans, not what the plan decides. Do not show prices: the x-kit price table is stale. If AskUserQuestion is unavailable, keep the configured model.
3. If the user picked another model, run `route models` again with `--plan <picked model>` and use that output from here on. The first output describes only the configured default. If the CLI rejects the choice, show the error and ask again. Never substitute another model.
4. If `model_routes.plan.execution` is `inline`, run Standard in this session. If it is `agent`, start one planner agent with `model_routes.plan.model_by_vendor.claude` (Codex: `model_by_vendor.codex`) and have it run Standard. The agent cannot ask the user. In both question rounds (step 2 and the post-draft check in step 3), the agent persists its questions with the session, returns the run id and the questions, and stops. Ask them here, four per AskUserQuestion call, then pass the answers back so the agent records them and continues the same `--session`. When the agent returns the plan, show its `## Assumed without confirmation` section to the user here, first, and pass any correction back the same way.

No CLI record enforces this choice; these instructions are the only check.

Run inspect → clarify → draft → critique → finalize:

1. Inspect the repository first. Record verified paths, APIs, conventions, and test commands as evidence. Do not ask discoverable questions.
   **Inline exit.** A small change does not need a persisted plan. The size of a change cannot be judged from the requirement text alone, so this decision is made here, after inspection. End planning at this step, without artifacts or questions, only when every condition holds:
   - The user invoked x-plan directly in this session and named no mode, `--mode`, model list, `--session`, or `--persist`. x-build's planner, another skill, and a subagent need a saved executable envelope, so they never take this exit.
   - Inspection verified the exact files to change, and they are few.
   - One failure mode is involved, and an existing test or command observes it.
   - The change touches no public interface, schema, migration, release, or security surface.

   Then show three lines as the plan: each assumption the change relies on and the source that verified it; every input form to test, not only the reported one; what happens when a dependency the change adds fails. x-plan itself executes nothing: the session makes the change only when the user's request also asks for it; otherwise stop at the three lines. If any condition is unverified, continue Standard.

   **Requirement check.** When planning continues past the inline exit, confirm four items before classifying: the goal, an observable success criterion, what is out of scope, and the constraints. Confirm each one from the request wording or from the repository, and record its source. Each item that neither source confirms becomes a `user_owned` question with `origin: "requirement_check"`. Do not skip this check because the request looks long or specific: length and detail are not confirmation of any single item.
2. Classify ambiguity as discoverable, user_owned, safe_default, or blocking_unknown. Do not ask discoverable or safe_default items, and do not count them as user questions: record each in questions.json with `status: "answered"` and the verified fact or the default taken as `answer`, because an open item of any kind keeps the session from becoming executable. Ask every user_owned and blocking_unknown question; never drop, merge, or defer one to keep the count down.
   Persist the incomplete session with evidence.json and questions.json before asking, so the interview is resumable and every default is fixed before its answer exists. Write questions.json with `schema_version: 2`. Give each user question `recommended_default`, the value the plan would use if nobody asked (`none — <reason>` only when there is genuinely no default), and `origin`: `requirement_check`, `design_choice`, `assumption`, or `draft`. On continuation, keep the `schema_version` the session was saved with: the CLI refuses to move a session saved with schema_version 1 to 2 once a question is answered. `--persist` reads a PlanEnvelope JSON, not requirements text: write an envelope with `status: "incomplete"`, `executable: false`, and the open questions in `unresolved_questions`, and pass it with `--file`.
   Show findings, then ask the user questions with AskUserQuestion. One call takes at most four questions, so ask them four at a time in consecutive calls until every one is asked. Stop and wait for the answers. Record each answer with `status: "answered"`, `answer`, and `default_accepted`: true when the answer is the same decision as `recommended_default`, false when it differs (not required when the default is `none — …`). Never change a saved `recommended_default`: the CLI refuses an answered question that was not saved with its default first, or whose default changed after saving.
3. Draft a plan whose must requirements map to tasks or validation. List in `out_of_scope` each thing the request could be read to include but this plan leaves out, such as an adjacent feature, a refactor, or a migration. Leave it empty when nothing is excluded. Every task needs expected_files and done_criteria. When a verified command observes one task's criteria on its own, put it in that task's `verify_commands`, and omit the field otherwise. `xm build progress verify` checks a task with `verify_commands` by them and runs the plan-wide `validation.commands` only with the last task left. A task with no `verify_commands` is checked by the plan-wide commands at its own position. When they fail there while another task is open, the task is deferred and checked off only when the plan-wide commands pass. Give a task its own `verify_commands` whenever a plan-wide command cannot pass before a later task is done, so that the task is checked off at its own position. Put a task in the `steps` entry of a task it depends on only when that dependency is in its `contract_deps`: x-build can then start the two together. Fill `failure_modes` for each risk-domain requirement as `{requirement_ref, mode, mitigation, verification}` — `mode` is what breaks, `mitigation` is what the code does at the limit, `verification` is how it is observed.

   **Post-draft check.** Go through each assumption whose `confidence` is not `high`. When neither the repository nor the request can settle it and only the user knows, raise it as a user question with `origin: "assumption"`. Turn each user-owned fork that appeared while drafting into a question with `origin: "draft"`. If any such question exists, ask one more round exactly as in step 2 (persist first, four per AskUserQuestion call), record the answers, and fold them into the draft. For each raised assumption, write the answer and its question id into the assumption's `evidence` and set `confidence` to `high`, or drop the assumption when the answer replaces it. If none exists, skip this round. Every assumption that stays below `high` is listed in the plan's `## Assumed without confirmation` section, which the CLI renders first; a `low` or `unknown` one still needs `evidence` (step 5). When showing the plan, present that section before anything else, and revise the plan when the user disputes an item.
4. Critique premise validity, requirement coverage, dependency order (every dependency real, every parallel mark free of a shared compile or test unit unless the plan sets `execution.lanes: true`, every contract dependency backed by an interface that the producer's done criteria fix completely), the critical path (which dependency or shared file makes each task wait, and whether a contract or a wiring task removes that wait), scope, failure modes, rollback or recovery, and validation. Remove unjustified fallbacks and unnecessary machinery before finalizing.
5. Set executable=true only when evidence exists, every question is answered, critique passes, every task names expected files, validation commands are verified, every risk-domain requirement carries a failure mode with a concrete prescription, no assumption at `low` or `unknown` confidence lacks `evidence`, and no disagreement remains unresolved. The CLI refuses to persist an executable session that rests on such an assumption: verify it against a source and record the evidence, or ask it as a question and keep `executable=false`.
6. Persist plan.md, envelope.json, evidence.json, questions.json, critique.json, and manifest.json in one .xm/plan/<run-id>/ session directory. The CLI prints validator warnings under `## Warnings` after the plan. Resolve each warning, or tell the user why it stands.

On continuation, update the same directory with --session <run-id>; never create a second session for the same interview.

### Ultra

Perform the complete Standard workflow, including the interview. After clarification, fan out exact model slots as architect, implementer, and critic, validate each candidate, synthesize them, preserve failures and disagreements, run the post-draft check of Standard step 3 on the synthesized plan, run the final critique, and persist candidate artifacts under candidates/ in the same session directory. Ultra never skips the interview merely because multiple models are available.

The raw xm plan --mode ultra command is the post-interview multi-model backend. Invoke it only after the Standard inspect and clarify stages have produced evidence.json and answered questions.json, and pass those artifacts plus --session <run-id>.

Act as an implementation planner, not as a JSON formatter. Inspect the repository when it exists, resolve decisions that can be grounded in the codebase, and present the resulting plan as readable Markdown. Include concise diagrams when they materially clarify architecture, data flow, or a multi-step interaction.

After Standard or Ultra planning, persist the completed envelope with the verified evidence, answered questions, and passing critique. Never paste the raw PlanEnvelope into the user-facing response.

Before claiming a plan is executable, verify repository paths, APIs, and test commands. Preserve genuinely unresolved decisions as questions and keep `executable=false`; do not invent details to make the plan appear complete.

Use --json only when a caller explicitly needs JSON on stdout. Validate an existing envelope with xm plan --validate. Standard persistence requires --persist --mode standard with --evidence, --questions, and --critique JSON artifacts; pass --session on subsequent turns. Ultra requires that same session and interview context before model calls. Use --no-save only for an explicit dry run. Report the readable plan and saved artifact path after persistence.

Ultra mode fans exact model slots through observable `xm panel cross` runs, assigns
`architect`, `implementer`, and `critic` roles in stable order, validates every candidate, and
deterministically synthesizes valid candidates while preserving provider failures and
disagreements:

```bash
xm plan --mode ultra --models codex:gpt-5.6-sol:xhigh,codex:claude-opus-5:high --file requirements.md
```

Ultra mode requires at least two distinct slots. It is opt-in because it spends one provider run
per slot and can still preserve unresolved disagreements as `executable=false`. Synthesis drops
`contract_deps`: its merged steps never put a task in the step of a task it depends on.

Boundaries:
- Owns PlanEnvelope schema (including `failure_modes`, `out_of_scope`, `execution` with `notes`, `command_timeout_seconds`, and `lanes`, and task `verify_commands` and `contract_deps`), normalization, validation, readable rendering, and `.xm/plan` artifact persistence. `xm build import-plan` renders `failure_modes` into PRD section 7.5 and injects each one as a `스트레스:` done criterion on the tasks covering that requirement. It also renders `out_of_scope` into PRD section 6 and adds each task `verify_commands` entry as a `검증 명령:` done criterion.
- Does not create `.xm/build` projects, move phases, approve plans, or execute tasks. Only ultra mode calls providers, through `xm panel cross`.
- `xm build plan` is a deprecated CLI alias for this x-plan entry point; x-build imports the resulting envelope through its own `import-plan` compiler, so x-plan still never writes `.xm/build` itself. `xm build legacy-plan` retains the former PRD/task/phase planner for explicit compatibility use. `xm panel plan` retains its own behavior.

## Common Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "The request is long and detailed, so the requirements are clear." | Length confirms nothing item by item. Check the goal, success criterion, out of scope, and constraints separately; any item with no source in the request or repository is a `requirement_check` question. |
| "Three questions is enough; more will annoy the user." | Across 172 plan sessions (measured 2026-12-07), 26 asked exactly three user questions and none asked four or more. Those 26 carried 5.8 assumptions on average, against 3.1 in sessions that asked none. The cap appears to have turned user decisions into assumptions rather than removing them. Ask them all, four per call. |
| "My default is obviously what the user wants, so I can skip the question." | In the same sessions, 4 of 30 answers with a recorded default differed from it. Save the default as `recommended_default` and ask; `default_accepted` records whether you were right. |
| "I will fill in `recommended_default` after the user answers." | A default written after the answer copies the answer. The CLI refuses an answered question that was not saved with its default first, or whose default changed. |
| "The draft is done; the medium-confidence assumptions can ride along." | An assumption only the user can settle is an `origin: "assumption"` question in the post-draft round. The rest appear under `## Assumed without confirmation`, which the user sees first. |
| "The user named no mode, so I should ask or run the recommender." | Standard is the default. Quick and Ultra are explicit user choices, and a mode question costs a round trip before any repository fact exists. |
| "safe_default and discoverable items are questions too, so I should ask them." | The repository or a stated default settles them. Record them as answered; asking them spends the user's attention on decisions that are not theirs. |
| "As the planner agent, I can ask the user myself." | A planner agent cannot reach the user. Persist the questions, return the run id and the questions, and stop; the root asks and passes the answers back. |
