<p align="center">
  🇰🇷 한국어 | 🇺🇸 <a href="./README.md">English</a>
</p>

<p align="center">
  <img src="assets/xm-logo.jpeg" alt="xm" width="600" />
</p>

<h1 align="center">xm</h1>

<p align="center">
  AI 코딩 에이전트는 조용히 실패합니다. 계획을 건너뛰고, 필요한 맥락을 놓치고, 검증도 없이 다 됐다고 말합니다.<br />
  <strong>xm은 바로 그 지점을 잡습니다.</strong>
</p>

<p align="center">
  <a href="https://github.com/x-mesh/xm/releases"><img src="https://img.shields.io/badge/version-2.62.0-blue" alt="Version" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D18-brightgreen" alt="Node.js" /></a>
  <a href="#플러그인"><img src="https://img.shields.io/badge/plugins-18-orange" alt="Plugins" /></a>
</p>

<p align="center">
  <a href="https://docs.anthropic.com/en/docs/claude-code">Claude Code</a>용 플러그인 툴킷입니다. 저장소 근거로 계획하고, 목표를 충족하는 가장 작은 변경을 실행하며, 변경이 만들 수 있는 위험만 골라 검증합니다.
</p>

<p align="center">
  <code>/xm:build "JWT 인증이 포함된 REST API 만들기"</code><br />
  → 저장소 근거 → direct 또는 x-plan 경로 → native 실행 → 위험 기반 검증
</p>

`x-build` 기본 경로는 범위가 명확하고 결정적으로 검증할 수 있는 작업에 direct 실행을 선택하고, 계획이 필요한 작업에 x-plan을 사용합니다. 크로스벤더 패널과 project lifecycle은 opt-in입니다. [벤치마크](./benchmarks/SUMMARY.md)와 [케이스 스터디](./docs/case-studies/README.md)는 내부 측정이며, 다른 팀에서의 성과를 입증하지는 않습니다.

---

## 목차

- [설치](#설치)
- [빠른 시작](#빠른-시작)
- [왜 xm인가?](#왜-xm인가)
- [크로스-벤더 검증](#크로스-벤더-검증)
- [플러그인](#플러그인) — [x-plan](#x-plan) · [x-build](#x-build) · [topic별 병렬 PR](#topic별-병렬-pr--xmbatch) · [x-op](#x-op) · [x-review](#x-review) · [뮤테이션 테스팅](#뮤테이션-테스팅--xmmutate) · [x-solver](#x-solver) · [x-probe](#x-probe) · [x-eval](#x-eval) · [x-humble](#x-humble) · [x-agent](#x-agent) · [x-trace](#x-trace) · [x-memory](#x-memory) · [x-dashboard](#x-dashboard) · [x-humanize](#x-humanize) · [x-recall](#x-recall) · [x-panel](#x-panel) · [x-wt](#x-wt) · [x-remote](#x-remote)
- [품질 & 학습 파이프라인](#품질--학습-파이프라인)
- [아키텍처](#아키텍처)
- [설정](#설정)
- [문제 해결](#문제-해결)
- [기여하기](#기여하기)
- [라이선스](#라이선스)

---

## 설치

### 사전 준비

xm은 테스트, 대시보드 서버, 스크립트 실행에 [Bun](https://bun.sh)을 JavaScript 런타임으로 사용합니다.

**왜 Bun인가?**
- 빠른 시작 — JIT 워밍업 없이 스크립트와 테스트가 즉시 실행됩니다
- 내장 테스트 러너 — `bun test`가 바로 동작하며 추가 devDependencies가 필요 없습니다
- 네이티브 TypeScript/ESM — `.ts`와 `.mjs` 파일을 트랜스파일 없이 직접 실행합니다
- 제로 설정 HTTP 서버 — npm 의존성 없이 `x-dashboard`를 구동합니다

```bash
# macOS / Linux
curl -fsSL https://bun.sh/install | bash

# Homebrew
brew install oven-sh/bun/bun

# Windows
powershell -c "irm bun.sh/install.ps1 | iex"
```

설치 후 `bun --version`으로 확인하세요 (v1.0 이상 필요).

> Node.js >= 18은 Claude Code 자체에 여전히 필요합니다. Bun은 xm 자체 도구에 사용됩니다.

### 플러그인 설정

```bash
/plugin marketplace add x-mesh/xm
/plugin install xm@xm -s user
```

### 최초 설정 (전역)

설치 후 머신당 한 번 실행하여 trace-session 훅을 `~/.claude/hooks/`에 복사하고 `~/.claude/settings.json`에 Skill matcher를 등록합니다:

```
/xm init              # trace-session 훅을 ~/.claude/에 설치
/xm init status       # 설치 상태 확인
/xm init uninstall    # 훅 파일 + settings.json 항목 + 라우팅 블록 제거
/xm init --no-hooks   # 훅을 복사하지 않고 CLI 디스패처만 설치
/xm init --claude-md  # ~/.claude/CLAUDE.md에 xm 라우팅 블록도 추가
/xm init --codex-md   # ~/.codex/AGENTS.md에 xm 라우팅 블록도 추가
```

Idempotent: 재실행 안전. 기존 훅(mem-mesh 등)은 보존되고, 매 쓰기 시 `settings.json`의 타임스탬프 백업이 생성됩니다. 트레이스는 각 프로젝트의 `.xm/traces/`에 기록됩니다.

터미널에서 동일한 설치를 하려면 `xm setup`을 쓰세요 ([터미널 CLI](#터미널-cli-선택) 참고).

### 프로젝트 시작하기

`init`은 첫 인자에 따라 동작이 갈립니다 — 이름을 주면 `~/.claude/`를 건드리지 않고 프로젝트를 만듭니다:

```bash
xm init aic           # .xm/build/projects/aic 생성 + 레지스트리 등록
xm init .             # 현재 디렉토리 이름으로 생성
xm init --here        # `xm init .`과 동일
```

예약어(`status`, `uninstall`, `install`, `help` 및 `--here`를 제외한 flag)는 항상 전역 설치 경로로 가므로 프로젝트명으로 쓸 수 없습니다. 그런 이름이 필요하면 `xm build init <name>`을 쓰세요.

### 터미널 CLI (선택)

`xm` 디스패처 CLI를 설치하면 Claude Code에 들어가지 않고 셸에서 바로 실행할 수 있습니다 — 대시보드, 동기화, 메모리, 트레이스 등에 유용:

```bash
# 로컬 저장소에서 설치
bash xm/scripts/install.sh

# 또는 원격
curl -fsSL https://raw.githubusercontent.com/x-mesh/xm/main/xm/scripts/install.sh | bash
```

인스톨러는 `~/.local/bin/xm`을 설치합니다(`XM_BIN_DIR`로 경로 변경 가능, `PATH`에 있어야 함). 기존 설치에서는 버전을 비교해 업데이트가 있을 때 적용할지 묻고, 무인 설치에서는 `--yes`로 확인을 생략할 수 있습니다. `claude`가 `PATH`에 있으면 누락된 마켓플레이스 플러그인을 설치하고, 확인 후 기존 플러그인을 업데이트합니다. Linux의 Codex 전용 호스트를 포함해 `codex`가 `PATH`에 있으면 global Codex Skill/플러그인 manifest를 생성하고 `codex plugin add xm@<marketplace>` 및 훅 활성화까지 실행합니다. 마켓플레이스 이름은 `~/.agents/plugins/marketplace.json`에서 읽으며, 파일이 없으면 `personal`이라는 이름으로 새로 만듭니다. 설치 후 Codex는 새 thread를 시작하고, Claude Code는 `/reload-plugins`를 실행하세요.

#### 전역 훅 설치 (`xm setup`)

`xm setup`은 Skill 트레이싱 훅을 **사용자 스코프**(`~/.claude/`)에 설치합니다 (머신당 1회). 인자 없는 `xm init`도 같은 동작을 합니다 — 기존 이름이며 계속 동작합니다:

```bash
xm setup                # trace-session 훅을 ~/.claude/에 설치
xm setup status         # 설치 상태 확인
xm setup uninstall      # 훅 파일 + settings.json 항목 + 라우팅 블록 제거
xm setup --no-hooks     # 훅을 복사하지 않고 CLI 디스패처만 설치
xm setup --claude-md    # ~/.claude/CLAUDE.md에 xm 라우팅 블록도 추가
xm setup --codex-md     # ~/.codex/AGENTS.md에 xm 라우팅 블록도 추가
xm setup --notify       # 오래 걸린 Claude·Codex 작업이 끝나면 알림
```

`~/.claude/hooks/xm-trace-session.mjs`를 복사하고 `~/.claude/settings.json`의 `PreToolUse`/`PostToolUse`에 Skill matcher를 병합합니다. 기존 훅(mem-mesh 등)은 보존되며, 수정 시 타임스탬프 백업이 생성됩니다. Claude Code 밖에서 실행해야 할 때는 bash 경로를 쓰고, 그 외에는 `/xm init`을 권장합니다.

`xm setup`은 x-build lease guard도 `~/.claude/hooks/xm-build/`에 설치합니다. 한 세션에서 `xm build route start`가 실패하면, start가 성공할 때까지 그 세션의 Agent 호출을 막습니다. decision, 모델 확정, lease 검사를 지난 뒤의 실패만 기록하므로, 그 검사에서 실패한 start는 막지 않습니다. `xm build route abandon`으로 풀 수 있고 `XM_BUILD_HOOKS_OFF=1`로 끌 수 있습니다. `xm update`도 전역 훅을 갱신할 때 함께 설치합니다.

`--claude-md`를 주면 `~/.claude/CLAUDE.md`에 마커로 둘러싼 라우팅 블록을 추가합니다. 이 블록은 PR을 올릴 때 **xm:write**를 쓰는 것처럼 Claude가 어떤 상황에서 어떤 xm 스킬을 호출할지 정합니다. 플래그 없이 설치하면 블록을 추가하지 않습니다. 한 번 추가한 뒤에는 `xm setup`과 `xm update`가 블록을 최신 내용으로 갱신합니다. 갱신할 때 블록 안의 내용은 교체되므로, 직접 쓰는 규칙은 블록 밖에 두세요. 블록만 없애려면 블록을 지우면 되고, 이후 설치에서도 다시 추가하지 않습니다. `CLAUDE.md`를 바꿀 때마다 타임스탬프 백업을 만듭니다.

`--codex-md`는 같은 방식의 블록을 `~/.codex/AGENTS.md`에 추가합니다. 이 블록은 스킬을 Codex 표기인 `$xm:<스킬>`로 부릅니다. 추가, 갱신, 백업 규칙은 `--claude-md`와 같고, 두 플래그를 함께 줄 수 있습니다.

`--notify`는 `xm-notify-done.mjs`를 Claude 훅으로 설치하고, `~/.codex`가 있으면 Codex 훅으로도 설치합니다. 작업이 120초 이상 걸리면 프로젝트 이름, 걸린 시간, 마지막 응답의 첫 줄로 알림을 보냅니다. 기준 시간은 `XM_NOTIFY_MIN_SECONDS`로 바꿀 수 있습니다. 알림은 메시지 하나당 최대 한 번입니다. 다른 Stop 훅 때문에 작업이 이어지면, 이어진 작업이 끝나기 전에 알림이 올 수 있습니다. Claude가 권한이나 입력을 기다릴 때는 바로 알립니다. Codex에는 이 이벤트가 없습니다. term-mesh 안에서는 term-mesh가 Claude의 알림을 이미 보여 주므로 이 경우를 건너뜁니다. term-mesh 안에서는 `term-mesh notify`를 쓰고, 그 밖에서는 macOS의 `osascript`나 Linux의 `notify-send`를 씁니다. 한 번 설치하면 `xm setup`과 `xm update`가 훅을 갱신하고, `xm setup uninstall`이 제거합니다.

각 블록의 시작 마커에는 템플릿 개정 번호(예: `v1`)가 들어 있고, `xm setup status`가 이 번호를 보여 줍니다. 설치된 xm보다 새로운 개정의 블록은 `xm setup`이 바꾸지 않고 경고만 출력합니다. 개정 번호가 없는 이전 블록은 한 번 현재 개정으로 교체됩니다.

새 스크립트와 문서에서는 `setup`을 쓰세요: 다른 생태계에서 `init`은 "프로젝트 시작"으로 읽히며, 다음 메이저 버전에서 인자 없는 `xm init`도 프로젝트 경로로 넘어갈 예정입니다.

```bash
xm dashboard                       # 시작 — `~/.xm/projects.json` 레지스트리에 등록된 모든 프로젝트 표시
xm dashboard --scan ~/work         # 레거시 멀티 프로젝트: ~/work 아래 .xm/ 디렉토리 스캔 (depth 4)
XM_DASHBOARD_SCAN=~/work xm dashboard   # 동일 동작을 환경변수로 영구 적용
xm dashboard stop                  # 중지
xm dashboard restart               # 중지 후 재시작 — 새 서버 코드 / 갱신된 서빙 번들 반영
xm dashboard open                  # 브라우저에서 열기

# 프로젝트 레지스트리 (~/.xm/projects.json)
xm project import ~/work           # ~/work 아래 모든 .xm/ 프로젝트를 일괄 등록
xm project list                    # 등록된 프로젝트 목록
xm project add [<path>]            # CWD 또는 지정 경로 등록
xm project remove <id|path>        # 등록 해제
xm project archive <id>            # 삭제하지 않고 대시보드에서만 숨김
xm project gc                      # 경로가 사라진 항목 정리
xm sync push           # .xm/ 상태를 sync 서버로 push
xm sync pull           # sync 서버에서 pull
xm memory <subcmd>     # save | recall | inject | list
xm build <subcmd>      # build status / list / ...
xm config <subcmd>     # show | get <key> | set <key> <val> | reset (--local | --global)
xm trace <subcmd>      # 실행 트레이스
xm solver <subcmd>     # 구조화된 문제 해결
xm handoff [reason]    # 세션 상태 저장 (+ tier-2 상세 아카이브)
xm handon              # 세션 상태 복원
xm handon --log        # tier-2 상세 아카이브 온디맨드 출력
xm build handoff --mirror-status   # mem-mesh 미러 payload/상태 확인
xm build handoff --mirror-skip     # 대기 중인 미러 해제 (mem-mesh 미사용 시)
xm which               # 해석된 lib 경로 확인
xm --market <cmd>      # 마켓플레이스 캐시 강제 (로컬 소스 무시)
xm version
xm help
```

CLI는 `~/.claude/plugins/cache/xm/`, Codex 전용 번들인 `~/.codex/xm/`, 또는 `$XM_LIB`의 플러그인 lib을 호출합니다. 따라서 Codex-only 호스트에서는 Claude Code 플러그인을 먼저 설치할 필요가 없습니다.

해석 순서는 `$XM_LIB` → 소스 레포 cwd → `~/.codex/xm/`과 마켓플레이스 캐시 중 **더 최신 버전을 선언한 쪽**입니다. 동률이면 Codex 번들을 유지하고, 버전을 읽을 수 없는 번들은 버전을 읽을 수 있는 캐시를 이기지 못합니다. 덕분에 전역 Codex 설치는 즉시 반영되면서도, 손대지 않은 번들이 그사이 갱신된 Claude 플러그인 캐시를 가리는 일은 없습니다. 로컬 체크아웃이 있는 머신에서는 마켓플레이스 캐시가 항상 가려지므로, `xm --market <cmd>` (또는 `XM_MARKET=1`)로 개발용 경로를 모두 건너뛰고 `~/.claude/plugins/cache/xm/`에 고정할 수 있습니다. 일반 사용자가 보는 상태를 재현할 때 사용하세요. 실제로 어느 lib이 응답했는지는 `xm which`와 `xm version`이 알려줍니다. `xm dashboard`는 여기에 더해, 옆에 `public/`이 없는 lib(미러링이 추가되기 전에 설치된 번들)을 건너뛰고 그 사실을 알린 뒤 `public/`이 있는 가장 최신 마켓플레이스 캐시 lib으로 서버를 띄웁니다. `xm install`만은 이 순서의 예외입니다. SKILL *소스*를 렌더링하는 명령인데, Codex 번들은 자체 런타임 읽기용으로 `skills/`를 미러링할 뿐 설치에 필요한 릴리스 메타데이터(`.claude-plugin/plugin.json`, `skills.checksums.json`)를 갖고 있지 않습니다. 그래서 해석된 뿌리가 설치를 수행할 수 없으면 그것이 가능한 가장 최신 마켓플레이스 캐시 뿌리로 폴백합니다. 이때 `lib/`도 같은 뿌리에서 가져오므로 skills와 lib이 서로 다른 버전으로 섞이지 않습니다. `sync` 서브커맨드는 번들된 `x-sync` lib을 재사용하므로 `x-sync/install.sh client`를 별도로 실행할 **필요 없습니다**.

#### 프로젝트 레지스트리 (`xm project`)

대시보드는 `~/.xm/projects.json` 머신 로컬 레지스트리를 읽습니다. 한 번 채워두면 `xm dashboard`에서 `--scan` 없이도 등록된 모든 프로젝트가 보입니다.

- **최초 설정**: `xm project import ~/work` (또는 임의 루트)로 기존 `.xm/` 프로젝트를 일괄 등록. Idempotent — 재실행 시 `last_seen`만 갱신됩니다.
- **자동 등록**: 프로젝트 디렉토리에서 어떤 xm 명령이든 실행하면 dispatcher가 자동으로 자기 자신을 등록합니다. 새 프로젝트는 명시적 작업 없이 대시보드에 등장.
- **워크트리**: 이미 등록된 레포의 워크트리는 본 레포 엔트리로 합쳐집니다. 어떤 워크트리에서 `xm`을 실행해도 동일 엔트리 하나만 갱신 — 중복 없음.
- **해석 우선순위**: `--scan` 플래그 → `~/.xm/projects.json` → 레거시 `~/.xm/config.json`의 `scan_roots` → CWD only.

### 다중 도구 설치 (Cursor / Codex / Kiro / Antigravity / OpenCode)

xm은 Claude Code 마켓플레이스 플러그인으로 배포되지만, 30개 SKILL을 다른 AI 코딩 도구가 인식하는 룰/스티어링 형식으로도 변환할 수 있습니다. 단일 소스 컴파일러(`xm/lib/install/install-cli.mjs`)가 도구별 산출물을 생성합니다.

```bash
# 대화형 선택기 (범위 + 도구)
xm install
# 컴파일러를 직접 호출할 때
node xm/lib/install/install-cli.mjs --interactive

# 설치 미리보기 (파일 변경 없음)
node xm/lib/install/install-cli.mjs --list

# 한 개 또는 여러 도구에 프로젝트 단위 설치 (기본값)
node xm/lib/install/install-cli.mjs --target cursor,codex,kiro,antigravity,opencode

# 사용자 글로벌 설치 (~/.cursor/, ~/.codex/, ~/.kiro/, ~/.gemini/, ~/.config/opencode/)
node xm/lib/install/install-cli.mjs --target cursor --global

# 설치된 파일을 manifest와 재해시 비교 (R-SEC-13/15)
node xm/lib/install/install-cli.mjs --verify --target cursor

# xm이 설치한 파일만 제거. AGENTS.md 안의 사용자 콘텐츠는 보존됩니다
node xm/lib/install/install-cli.mjs --uninstall --target cursor,codex
```

**도구별 레이아웃:**

| 도구 | 스킬 | 슬래시 호출 | 훅 |
|------|------|------------|------|
| Cursor | `.cursor/rules/xm-*.mdc` (frontmatter: `description`, `alwaysApply`) | agent-requested | `.cursor/hooks.json` (camelCase 이벤트) |
| Codex CLI | `.agents/skills/xm-<skill>/SKILL.md` alias + `plugins/xm/.codex-plugin/plugin.json` + bundled Skills + marketplace | `codex plugin add xm@<marketplace>` 후 `$xm-<skill>`(검색 가능) 또는 `$xm:<skill>` | `.codex/hooks.json` / `~/.codex/hooks.json` (`codex features enable hooks` 또는 `[features] hooks=true` 필요) |
| Kiro | `.kiro/steering/xm-*.md` (frontmatter: `inclusion: auto\|manual`) | n/a | `.kiro/hooks/xm-*.kiro.hook` (informational only — Kiro는 차단 불가) |
| Antigravity | `.agent/skills/xm-*.md` (프로젝트) 또는 `~/.gemini/antigravity/skills/xm-*.md` (`--global`) + 공유 `AGENTS.md` 인덱스 | agent-requested | 미지원 (programmable hook API 없음) |
| OpenCode | `.opencode/skills/xm-*/SKILL.md` (프로젝트) 또는 `~/.config/opencode/skills/xm-*/SKILL.md` (`--global`) | native skill discovery | 생성 안 함 |

**안전성:**
- `<!-- xm:BEGIN v2 --> ... <!-- xm:END -->` 마커가 사용자와 공유되는 파일(AGENTS.md) 내부에서 xm 영역을 분리합니다. 기존 사용자 콘텐츠는 보존됩니다.
- 기존 파일은 첫 덮어쓰기 시 `.bak`, `.bak.1`, `.bak.2`로 회전(최대 3개). 심볼릭 링크는 abort.
- Lock 파일은 `O_EXCL` atomic 생성 + 60초 stale TTL.
- 설치 시 도구별 `xm/manifest.json` 경로(예: `.cursor/xm/manifest.json`, `~/.config/opencode/xm/manifest.json`)에 SHA-256 + HMAC self-checksum 기록. `--verify`는 해시 재계산, `--uninstall`은 기록된 파일만 정확히 제거.
- `.codex/hooks.json`은 다른 도구(예: mem-mesh)와 공유되는 파일입니다 — install/uninstall은 핸들러 단위로 소유권을 추적해 xm 소유 항목만 병합/제거하며, 다른 도구가 추가한 hooks는 건드리지 않습니다.
- `R-SEC-02` 공급망 가드: 소스 SKILL.md 해시를 `xm/skills.checksums.json`과 비교 후 렌더. `--allow-unverified`로 우회 가능 (audit entry 표시).
- 설치는 멱등 — 동일 인자 재실행 시 diff 0.

전체 가이드는 [`docs/multi-tool-install.ko.md`](docs/multi-tool-install.ko.md)에서 — 지원 표면 비교, 도구별 설치 절차, IDE 안에서의 수동 검증, 보안 모델, 트러블슈팅을 다룹니다. 설계 문서(PRD v2.1)는 [`.xm/build/projects/multi-tool-install/phases/02-plan/PRD.md`](.xm/build/projects/multi-tool-install/phases/02-plan/PRD.md)에 있습니다.

#### update 시 자동 전파

`xm update`가 설치된 모든 LLM target(Cursor, Codex CLI, Kiro, Antigravity, OpenCode)의 global manifest를 감지하고 SKILL을 자동 재렌더링합니다 — Claude 자체가 이미 원격 버전이어도 마찬가지입니다. 파일별 SHA-256 비교로 변경 없는 target은 건너뛰며, Codex는 추가로 cachebuster를 받아 자동 `codex plugin add`를 실행하므로 활성 플러그인 캐시가 stale 상태로 남지 않습니다. Claude만 갱신하려면 `--no-propagate` 플래그를 사용하세요.

`xm update`는 종료 코드만이 아니라 실제 결과를 확인합니다. xm marketplace 클론이 릴리스 버전보다 뒤처져 있거나, Claude 플러그인이 marketplace 버전에 도달하지 못했거나, Codex 번들이 여전히 이전 버전이면 실패로 끝납니다. 전역 target은 hook을 `~/.claude/settings.json`에서 읽으므로, `xm update`를 어느 디렉터리에서 실행해도 결과가 같습니다. 셸 메타문자가 들어간 hook 명령은 해당 target에서 건너뛰고 안내를 출력하며, 나머지 hook과 스킬은 그대로 갱신됩니다.

```bash
xm update                   # 플러그인 업데이트 + 설치된 모든 target에 전파
xm update --no-propagate    # Claude만 갱신, fan-out 생략
xm install --propagate      # 설치된 manifest target 전체를 즉시 재렌더링
xm install --list-installed # 설치된 manifest 목록을 JSON으로 출력
```

## 빠른 시작

```bash
/xm:build "JWT 인증이 포함된 REST API 만들기"
```

이 한 줄로:
1. 관련 코드, contract, 기존 동작과 테스트를 조사합니다
2. 요청한 방법의 타당성을 검토한 뒤 direct 실행 또는 x-plan Standard를 선택합니다
3. planned 경로라면 근거 있는 PlanEnvelope를 만들고 필요할 때 계획 승인을 받습니다
4. plan이 `execution.lanes`를 설정하면 worktree에서 병렬로, 그 밖에는 순차 실행을 기본으로 native agent를 실행하며 변경 위험에 직접 관련된 검증만 수행합니다

실행 없이 계획만 필요하면 x-plan을 직접 사용하세요:
```bash
xm plan --mode quick "src/auth.mjs와 관련 테스트 수정"
```

`xm build plan`은 `xm plan`의 deprecated alias입니다. 생성된 계획이 executable이고 워크스페이스에 Research 또는 Plan 페이즈의 x-build 프로젝트가 있으면 그 프로젝트로 import되어 PRD·task·step이 만들어집니다. 기존 plan 아티팩트를 덮어쓰려면 `--replace`, import를 건너뛰려면 `--no-import`를 씁니다. 그 밖의 경우(draft 계획, 프로젝트 없음, 이후 페이즈)에는 `.xm/plan`에 저장하고 import하지 않은 이유를 알립니다. 기존 PRD·task·phase planner는 `xm build legacy-plan`으로만 남아 있습니다.

<details>
<summary>단계별 튜토리얼 (5분)</summary>

```bash
# 계획만: 저장소 조사 + 읽기 쉬운 PlanEnvelope artifact
/xm:plan "JWT 인증 시스템 만들기"

# lean 기본 workflow로 계획하고 구현
/xm:build "JWT 인증 시스템 만들기"

# 기존 lifecycle 호환 경로만 명시적으로 사용
xm build legacy-plan "JWT 인증 시스템 만들기"
xm build run
```

</details>

---

## 왜 xm인가?

대부분의 AI 코딩 도구는 체크리스트를 돌립니다. SQL 인젝션, null 체크, N+1 — 패턴 잡는 데는 능합니다. 그런데 시니어 엔지니어는 패턴이 아니라 문제를 봅니다.

차이는 손을 대기 전에 던지는 질문입니다. 보안 발견을 올리기 전에 묻습니다, 공격자가 실제로 이 경로까지 도달할 수 있는가. 디버깅에 들어가기 전에 묻습니다, 마지막으로 정상이었던 게 언제였나. 심각도를 한 칸 올리려는 순간에는, 지금 확신이 없어서 부풀리고 있는 건 아닌지 자문합니다.

xm은 그 질문들을 에이전트 프롬프트에 그대로 심어 둡니다. 덕분에 에이전트가 리스트를 패턴 매칭하는 대신, 맥락을 읽고 판단합니다.

<details>
<summary>Before & After 예시</summary>

**코드 리뷰 (x-review):**

| | 체크리스트 에이전트 | xm 에이전트 |
|---|----------------|-------------|
| 발견 | `[Medium] src/api.ts:42 — SQL 인젝션 가능성` | `[Critical] src/api.ts:42 — req.query.id가 SQL 템플릿 리터럴에 직접 삽입됨. 인증 미들웨어 없는 Public API 엔드포인트.` |
| 수정 | `입력을 검증하세요.` | `db.query('SELECT * FROM users WHERE id = $1', [req.query.id])` |
| 이유 | *(없음)* | `인증 없는 public 엔드포인트, 입력이 쿼리 싱크에 직접 흐름` |

**프로젝트 계획 (x-plan, x-build가 실행):**

| | 원칙 없이 | 원칙 적용 |
|---|-------------------|-----------------|
| 접근법 | "요즘 트렌드니까 마이크로서비스" | "모듈 경계가 있는 모놀리스 — 별도 배포가 필요한 제약 없음" |
| 리스크 | "보안 위험" | "JWT 시크릿 로테이션 시 활성 세션이 무효화될 수 있음 — 유예 기간으로 완화" |
| 완료 기준 | "인증이 잘 동작함" | "만료된 토큰에 401 응답, 리프레시 로테이션 테스트 완료" |

**디버깅 (x-solver):**

| | 일반 AI | xm |
|---|-----------|-------|
| 첫 행동 | 가설 5개 생성 | 현재 상태 기술 + 마지막 정상 상태(baseline) 찾기 |
| 근거 | "이슈가 ~인 것 같습니다..." | "git bisect로 커밋 abc1234에서 회귀 확인, 테스트 출력으로 검증" |
| 막혔을 때 | 같은 방법 재시도 | 레이어 전환 (앱 코드 확인 중 → 인프라/설정 확인) |

</details>

<details>
<summary>사고 원칙 요약</summary>

| 할 때 | xm 원칙 | 도구 |
|-------------|----------------|------|
| 코드 리뷰 | 맥락이 심각도를 결정 — 같은 패턴이라도 노출 범위에 따라 위험도 다름 | x-review |
| 코드 리뷰 | 근거 없으면 발견 아님 — diff에서 추적하거나 보고하지 않음 | x-review |
| 코드 리뷰 | 확신 없으면 낮추기 — 과잉 보고는 신뢰를 깎음 | x-review |
| 프로젝트 계획 | 안 만들 것부터 정하기 — 제외로 스코프 정의 | x-plan |
| 프로젝트 계획 | 요청한 방법도 가설로 보고 가장 단순한 적정 경로 선택 | x-plan |
| 계획 실행 | lane plan은 병렬, 그 밖은 순차 실행 기본, 변경이 만들 수 있는 위험만 검증 | x-build |
| 문제 해결 | 가설 전에 상태 진단 — 뭐가 잘못됐는지가 아니라, 뭐가 일어나고 있는지 | x-solver |
| 문제 해결 | 정상 상태에 앵커 — baseline 없으면 찾기부터 | x-solver |
| 문제 해결 | 복합 신호 — 로그 한 줄로 결론 내지 않음 | x-solver |
| 회고 | 왜 발생했나 · 왜 늦게 발견했나 · 프로세스에서 뭘 바꿀까 | x-humble |

**시니어 엔지니어의 디버깅 방법** — x-solver에 내장된 사고 프로토콜:

```
재현 ──→ 진단 ──→ 가설 ──→ 테스트 ──→ 개선 ──→ 해결 ──→ 회고
```

1. **"원할 때 실패시킬 수 있는가?"** — 손대기 전에 명령, 출력, 실패 마커를 기록
2. **"지금 무슨 일이 일어나고 있는가?"** — 문제가 아니라, 관찰 가능한 상태를 기술
3. **"마지막으로 정상이었던 때는?"** — baseline을 찾음. 없으면 먼저 찾기
4. **"왜?" — 근거와 함께** — 다른 소스에서 교차 확인. 근거 없으면 멈춤
5. **"막혔으면 렌즈를 바꾸기"** — 같은 레이어에서만 가설? 다른 레이어 보기
6. **"동작하는 걸 보여줘"** — 기록한 실패를 다시 실행. 실행이 유일한 증거
7. **"왜 이걸 놓쳤나?"** — x-humble로 회고

</details>

---

### 공유 참조

공통 참조 자료는 `references/`에 있습니다 (marketplace 동기화 시 `xm/references/`로 복사). Skill이 필요할 때만 pull-in — progressive disclosure로 각 SKILL.md를 가볍게 유지합니다.

| 참조 | 사용처 |
|------|--------|
| `ask-user-question-rule.md` | 7 plugin (AskUserQuestion Dark-Theme 규칙) |
| `trace-recording.md` | 9 plugin (trace hook 프로토콜) |
| `dimension-anchors.md` | x-op 전략, x-review lens, x-eval rubric |
| `self-score-protocol.md` | 모든 x-op 전략, x-agent solve/consensus |
| `finding-severity.md` | x-review, CLAUDE.md 코드 리뷰 원칙 |

---

## 크로스-벤더 검증

단일 벤더 AI 하네스는 — Claude Code 자체의 `/code-review ultra`를 포함해 — 한 모델 패밀리만 오케스트레이션합니다. 경쟁사 모델로 자기 작업을 검증하는 것이 구조적으로 불가능합니다. xm은 가능합니다: 외부 모델 CLI(claude + codex + cursor + agy + kiro)를 직접 spawn하므로, finding·계획·점수·가설을 *서로 다른* 모델 패밀리로 적대 검증할 수 있습니다. 벤더마다 사각지대가 다릅니다 — 벤더 간 합의는 진짜 신뢰도이고, 한 벤더만의 반대는 종종 다른 패밀리가 조용히 출시했을 사각지대입니다.

하나의 엔진(`xm panel cross`)이 모든 계층을 떠받칩니다. `--cross-vendor`는 **어디서나 opt-in**이며 CLI가 2개 미만 설치된 경우 단일 벤더로 우아하게 폴백합니다 — 단일 벤더가 빠르고 저렴한 기본값으로 유지됩니다:

| 계층 | 플러그인 | `--cross-vendor`가 하는 일 |
|------|----------|---------------------------|
| Primitive | x-agent fan-out/broadcast | 병렬 에이전트 각각을 다른 벤더에서 실행 |
| 생성 | x-solver | 후보/가설을 여러 모델 패밀리로 생성 |
| 계획 | x-build consensus | architect/critic/planner/security 역할을 벤더별로 분산 |
| 심의 | x-op debate/council | PRO/CON/JUDGE가 진짜 다른 모델 |
| 리뷰 | x-review | finding 교차 검증 — 합의 vs 다양성 |
| 평가 | x-eval | 다른 벤더의 심판으로 편향 완화 채점 |
| 엔진 | x-panel | 크로스-모델 적대 패널 그 자체 |

모든 계층은 **하나의** provider 정의를 공유합니다: 어떤 CLI가 존재하고 각각을 어떻게 spawn하는지는 config가 아니라 panel의 adapters(코드)에 있습니다. 플러그인별 provider 설정은 없습니다 — `panel.*` config는 panel review만 조정하고(models/judge/stream), cross 경로는 `timeout_s`만 공유합니다. 벤더를 추가하거나 바꾸려면 그 단일 정의를 수정하면 모든 계층이 따라옵니다.

이 CLI들 중 일부는 그 자체로 멀티벤더 게이트웨이입니다 — `cursor`와 `kiro`는 Kimi·DeepSeek·GLM·Gemini·Grok 등을 프론트합니다 — 따라서 `--models cursor:kimi-k2.5`가 그대로 동작합니다. 모델 카탈로그는 빠르게 바뀌므로 xm은 이를 하드코딩하지 **않습니다**: `xm panel types`로 설치된 각 CLI의 라이브 모델 조회 커맨드를 확인하세요.

**config로 기본값 설정.** cross-vendor는 실행마다 opt-in입니다. 특정 소비자의 기본값으로 만들려면 `.xm/config.json`에 설정:

```json
{ "cross_vendor": { "default": false, "review": true, "eval": true } }
```

우선순위: `--cross-vendor` / `--no-cross-vendor` 플래그 > `cross_vendor.<consumer>` > `cross_vendor.default` > false. 소비자: `review`, `op`, `eval`, `solver`, `build`, `agent`. config 기본값이 켜져도 설치+인증된 벤더가 2개 이상이어야 하며(`xm panel doctor`), 아니면 단일 벤더로 loud 폴백합니다.

x-review에서 x-panel은 두 번째 리뷰가 아니라 선택적인 Phase 3 백엔드입니다. 렌즈·심각도·
finding 생명주기·판정·수렴 정책은 계속 x-review가 소유합니다. 멀티모델 게이트웨이가 있는
머신만 `cross_vendor.review`를 켜고 `review.models`에 정확한 슬롯(예:
`codex:gpt-5.6-sol:xhigh`, `codex:claude-sonnet-5`)을 둘 수 있습니다. 다른 머신은 기존
자동 감지와 단일 런타임 기본값을 유지합니다. 같은 provider의 두 슬롯은 서로 다른 모델
소스이지, 서로 다른 벤더라고 부르지 않습니다.

이것은 오늘 사용 가능한 *능력*입니다. 이 능력이 측정 가능한 더 나은 성과를 낸다는 입증은 별개의 진행 중 과제입니다 (`docs/strategy/xm-differentiation.md` 참조).

---

## 플러그인

18개 플러그인, 각각 개별 설치 또는 `xm` 번들로 한 번에 설치 가능.

| 플러그인 | 용도 | 주요 커맨드 |
|--------|---------|-------------|
| [x-plan](#x-plan) | 계획 엔진 — plan + PlanEnvelope, lifecycle 없음 | `/xm:plan "목표"` |
| [x-build](#x-build) | 저장소 기반 계획 → native 실행 | `/xm:build "목표"` |
| [x-op](#x-op) | 18가지 멀티 에이전트 전략 | `/xm:op debate "A vs B"` |
| [x-review](#x-review) | 판단 기반 코드 리뷰 | `/xm:review diff` |
| [x-solver](#x-solver) | 구조화된 문제 해결 | `/xm:solver init "버그"` |
| [x-probe](#x-probe) | 근거 기반 전제 검증 | `/xm:probe "아이디어"` |
| [x-eval](#x-eval) | 품질 평가 & 벤치마크 | `/xm:eval score file` |
| [x-humble](#x-humble) | 구조화된 회고 | `/xm:humble reflect` |
| [x-agent](#x-agent) | 에이전트 기본 도구 & 팀 | `/xm:agent fan-out "작업"` |
| [x-trace](#x-trace) | 실행 추적 & 비용 | `xm trace list` |
| [x-memory](#x-memory) | 세션 간 메모리 | `/xm:memory inject` |
| [x-dashboard](#x-dashboard) | .xm 상태 웹 대시보드 | `/xm:dashboard start` |
| [x-humanize](#x-humanize) | AI 글쓰기 패턴 제거 (v0.10.2, 안정화 전) | `/xm:humanize audit text` |
| [x-recall](#x-recall) | 세션 간 산출물 인덱스 | `xm recall list` |
| [x-panel](#x-panel) | 크로스 모델 적대 리뷰 | `xm panel` |
| [x-wt](#x-wt) | 세션 worktree — 격리, PR, 정리 | `/xm:wt` |
| [x-remote](#x-remote) | 원격 호스트 세션을 Discord에서 조종 | `xm remote start` |
| xm | 번들 + 설정 + 파이프라인 | `/xm pipeline release` |

**`xm` 코어에 번들됨 (별도 marketplace 플러그인 아님):** `/xm:ship` 릴리스 자동화 · `/xm:write` PR·issue·릴리스 문서 작성 · `/xm:writing-muse` 직접 쓰는 글의 편집자 · `x-sync` 멀티 머신 동기화 서버 · `/xm:toss` + `/xm:inbox` 프로젝트 간 버그 핸드오프 · `/xm:relay` 로컬 Claude·Codex 세션 메시지와 AGY 세션 메시지 — 아래 [x-ship](#x-ship), [xm:write](#xmwrite), [xm:writing-muse](#xmwriting-muse), [x-sync](#x-sync), [toss / inbox](#프로젝트-간-핸드오프--toss--inbox) 참고.
`/xm:mutate`도 같은 방식으로 번들됩니다 — 코어에 함께 들어 있는 `xm mutate` 명령을 실행하기 때문입니다. Codex에서는 `$xm:mutate`로 노출되고, 평면 별칭 `$xm-mutate`도 그대로 씁니다. [뮤테이션 테스팅](#뮤테이션-테스팅--xmmutate) 참고.
`/xm:batch`도 같은 방식으로 번들됩니다. x-build의 `xm batch` 명령을 실행합니다. [topic별 병렬 PR](#topic별-병렬-pr--xmbatch) 참고.
`/xm:what-if`도 같은 방식으로 번들됩니다. `xm what-if` 명령을 실행합니다. [극한 목표](#극한-목표--xmwhat-if) 참고.

---

### x-plan

계획 엔진입니다. xm에서 계획이 필요한 모든 작업이, x-build를 포함해 여기를 거칩니다.

x-plan은 무언가를 쓰기 전에 저장소부터 읽습니다. 코드가 이미 무엇을 하는지, 어떤 계약이 있는지, 테스트가 지금 무엇을 덮고 있는지. 그리고 요청을 지시가 아니라 가설로 다룹니다. 그래서 요청한 기능이 저장소에 이미 있거나 더 작은 길로 같은 목표에 닿을 수 있으면 그 사실을 먼저 말합니다. 결과물은 읽을 수 있는 Markdown 계획과, `.xm/plan/` 아래에 저장되는 기계 검증용 `PlanEnvelope`입니다.

```bash
/xm:plan "refresh-token rotation 추가"
xm plan --recommend --json "<요구사항>"   # 어떤 모드가 맞는지: Quick / Standard / Ultra
```

Quick은 결정적 스캐폴드만 만들고 끝냅니다. Standard는 저장소 조사, 좁은 범위의 인터뷰, 비평 패스를 더합니다. Ultra는 여기에 멀티 모델 architect/implementer/critic 합성을 얹습니다. 모드나 세션 옵션 없이 `/xm:plan`을 실행했을 때 조사 결과 기존 테스트로 확인되는 작은 변경이면, Standard는 조사 단계에서 끝나고 세 줄 계획만 보여 주며 산출물을 저장하지 않습니다.

검증된 저장소 사실, 추론, 그리고 사용자가 결정해야 할 항목은 출력에서 서로 분리해 둡니다. 경로·API·검증 명령을 추측해서 계획을 실행 가능 상태로 만드는 일은 없습니다.

---

### x-build

x-build는 x-plan을 감싸는 lean 실행 workflow입니다. 저장소 근거를 조사하고 계획은 x-plan에만 맡긴 뒤, native agent로 실행하며 변경 위험을 직접 확인하는 검증만 고릅니다.

계획이 두 task 사이의 인터페이스를 확정했다면 그 dependency를 `contract_deps`에 적을 수 있습니다. x-build는 그 두 task를 함께 시작하고, dependency 쪽을 먼저 검증합니다.

기본은 항상 계획을 세우는 방식이 아니라 adaptive입니다. 범위가 작고 파일이 독립적이며 위험도가 낮은 작업은 direct route로 가되, failure mode를 결정적으로 검증할 gate가 이미 있을 때만 그렇습니다. 공유 상태를 건드리거나 위험도가 높거나 관측이 어려운 작업은 planned route로 갑니다. 설정된 planner model로 x-plan Standard를 돌리고, 계획이 성공하면 설정된 executor model에 실행을 넘깁니다. Plan artifact가 없거나 실행할 수 없으면 Execute 전에 멈춥니다.

x-build는 계획이나 실행을 시작하기 전에 모델을 한 번 확인합니다. 설정된 planner·executor model을 보여 주고 한 번 묻습니다. direct route에서는 executor model만 묻습니다. `--plan <model>`과 `--exec <model>`을 주면 묻지 않습니다. 이 선택은 이번 실행에만 적용되고 config를 바꾸지 않습니다. `xm build route confirm`이 선택을 기록하고, `route start`는 기록이 없는 decision을 거부합니다. Claude Code에서는 세션 모델이 planner model과 같은 tier이면 planner agent를 띄우지 않고 현재 세션에서 계획합니다. Codex에서는 세션의 model과 effort가 planner spec과 모두 같아야 합니다. 실행은 항상 executor agent가 맡아, root 세션이 변경을 독립적으로 확인할 수 있게 합니다. Codex 비대화형 실행처럼 답할 사람이 없으면 설정된 모델을 그대로 쓰고 `source=default`로 기록하며, `route finish`가 이 source를 보여 줍니다. `/xm:plan`을 직접 실행해도 같은 방식으로 planner model을 묻고, `--plan-model <model>`을 주면 묻지 않습니다.

같은 질문에서 실행을 어디까지 할지도 묻습니다. 구현만, PR까지, `/xm:land`로 머지까지 중에서 고릅니다. 머지까지를 고르면 reviewer 체크가 나타나지 않을 때 멈출지, 세션에서 리뷰할지도 함께 고릅니다. `--finish impl|pr|land`와(`land`일 때) `--on-missing stop|here`를 주면 묻지 않습니다. x-build는 `route finish` 뒤에 실행한 파일을 기능 브랜치에 커밋하고, `xm:write`로 PR을 열고, 머지까지를 골랐다면 `/xm:land`를 시작합니다. 한 단계가 실패하면 그 뒤 단계는 실행하지 않습니다.

`route start → verify → finish`는 결정과 baseline commit, 예상 파일, CLI가 실행한 gate, byte hash, 실제 시간과 비용 event를 묶습니다. Direct 검증 실패는 clean planned fallback으로 한 번만 재개합니다. Receipt가 없거나 오래된 상태는 fail-closed로 처리합니다. planned 실행이 모든 gate를 통과했지만 gate에 필요한 선언 밖 파일을 바꿨다면 `xm build route close --decision-id <id>`로 lease를 닫습니다. 이때 사유와 파일 목록만 남기고 outcome은 기록하지 않습니다. `--gate-cmd`는 gate마다 한 번만 넘기고, 한 gate에 명령이 여러 개면 `&&`로 묶습니다. `route start`는 HEAD를 baseline으로 기록하므로 커밋이 하나 이상 있는 git 저장소가 필요합니다. 커밋이 없으면 첫 오류가 그 사실을 알립니다. `route start`는 작업 트리가 깨끗해야 시작합니다. `docs/` 아래의 PRD처럼 커밋하지 않은 파일이 있는 채로 시작하려면 `--allow-dirty`를 붙입니다. 그러면 baseline에 그 파일들의 hash가 기록됩니다. `.xm/` 아래의 추적되지 않는 파일은 xm 상태이므로 route 명령이 세지 않습니다. git이 추적하는 `.xm/` 아래 파일은 그대로 셉니다. `route start`는 변경 전에 gate를 한 번씩 실행해 통과 여부도 기록합니다. `route verify`의 receipt는 변경 전에도 통과했고 지금도 통과하는 gate를 `gates_passing_before_change`로 알려 줍니다. 이 gate들은 이번 변경을 관측하지 못한 것입니다. 이 목록 때문에 실행이 실패하지는 않습니다. 변경 전 실행에서 gate가 `git status`에 나타나는 파일을 바꾸면 `route start`는 lease를 만들지 않고, 바뀐 파일을 알려 주며 실패합니다. ignored 경로에 쓰는 것은 괜찮습니다. `xm build route <verb> --help`는 명령을 실행하지 않고 그 하위 명령의 옵션만 보여 줍니다.

```bash
xm build route decide --kind bugfix --scope bounded --independent \
  --files src/a.mjs,test/a.test.mjs --risk low --failure-modes 2 \
  --gates test,boundary --json
xm build route confirm --decision-id <id> --host claude --session-model claude-opus-5-5 \
  --source asked
xm build route start --decision-id <id> --expected-files src/a.mjs,test/a.test.mjs \
  --gate-cmd 'test=bun test test/a.test.mjs' --gate-cmd 'boundary=node scripts/check-boundary.mjs'
# native agent가 파일 수정
xm build route verify --decision-id <id> --json
xm build route finish --decision-id <id> --json
```

측정 범위도 명시합니다. 독립 모듈·설정 fixture를 각각 10쌍 비교했을 때 양쪽 모두 10/10 검증을 통과했고 blind 품질 열세 없이 p50 비용은 약 48%, p50 시간은 65~69% 줄었습니다. 반면 ReDoS fixture는 매번 escalation되어 더 느리고 비쌌으므로 해당 유형은 planned route로 보냅니다. `xm build route prove`는 최소 pair coverage, 품질 비열등, 비용 20%, p50 시간 15% 기준을 기계적으로 확인합니다.

```bash
/xm:build "JWT 인증이 포함된 REST API 만들기"  # 계획 + native 실행
/xm:plan "JWT 인증이 포함된 REST API 만들기"   # Standard 계획만
xm build plan --mode quick "..."                 # xm plan의 deprecated alias
```

계획 artifact는 `.xm/plan`에 저장됩니다. 기본 경로는 x-build project, 중복 PRD, phase state, task DB, worktree 또는 meta-gate를 만들지 않습니다.

`xm build progress`는 실행 가능한 plan에서 끝난 task를 기록합니다. x-build 스킬은 에이전트가 task를 시작하기 전에 `start`를, 작업을 마친 뒤에 `verify`를 실행하도록 지시합니다.

```bash
xm build progress start --plan <run-id> --task T1
# native agent가 T1의 expected file을 수정
xm build progress verify --plan <run-id> --task T1
xm build progress show --plan <run-id>
```

`verify`는 `start` 이후 expected file 중 하나 이상이 바뀌었고 실행한 명령이 모두 0으로 끝날 때만 task를 체크합니다. `verify_commands`가 있는 task는 그 명령을 실행하고, plan의 `validation.commands`는 마지막으로 남은 task를 검증할 때 함께 실행합니다. `verify_commands`가 없는 task는 plan의 `validation.commands`를 실행합니다. 다른 task가 아직 남아 있는데 이 명령이 실패하면 `verify`는 종료 코드 0으로 끝나고 task를 보류(deferred)로 기록합니다. 보류된 task에 의존하는 task도 보류됩니다. 보류된 task는 체크되지 않습니다. plan의 `validation.commands`가 통과하고, 자기 명령이 다시 통과하고, expected file 중 하나 이상이 `start` 시점과 여전히 다를 때 체크됩니다. 이 조건 중 하나라도 맞지 않으면 task는 보류로 남고, `verify`가 `still_deferred`에 이유와 함께 표시합니다. 명령마다 120초 제한이 있으며, plan의 `execution.command_timeout_seconds`로 바꿀 수 있습니다. 그 밖의 경우에 `verify`를 호출한 task의 명령이 실패하면 종료 코드 2로 끝나고 그 task에 대해 아무것도 기록하지 않습니다. 상태는 `.xm/plan/<run-id>/progress.json`에 저장되고, 같은 디렉터리의 `tasks.md`가 이를 체크 목록으로 보여 줍니다. 두 파일은 직접 고치지 마세요.

plan이 `execution.lanes: true`를 설정하면 task를 병렬로 실행합니다. `xm build progress next --plan <run-id>`는 지금 시작할 수 있는 task를 알려 줍니다. 완료된 task의 작업이 체크아웃된 브랜치에 없으면 그 task도 알려 줍니다(`--json` 출력에서는 `missing_work`). 파일 중 일부만 빠진 task는 알려 주지 않습니다. 의존하는 task가 모두 검증되었거나 보류 상태이고, 같은 파일을 쓰는 앞선 task가 모두 끝났으면 시작할 수 있습니다. 앞 step의 나머지 task는 기다리지 않습니다. `contract_deps`에 적은 의존 task와는 동시에 시작할 수 있습니다.

다른 task와 동시에 실행될 수 있는 task는 별도의 git worktree(lane)에서 실행하고, 항상 혼자 실행되는 task는 루트에서 실행합니다. lane은 `HEAD`에서 갈라지므로 루트에서 한 작업은 새 파일까지 포함해 lane을 시작하기 전에 커밋하세요. `start`는 이 작업이 커밋되지 않았으면 lane을 시작하지 않고, 아직 다른 task를 기다려야 해서 `next`에 나오지 않는 task도 시작하지 않습니다. 체크아웃된 브랜치에 그 task가 필요로 하는 앞선 task의 작업이 없을 때도 시작하지 않습니다. `start`가 lane 경로를 알려 주고, `verify`는 lane 안에서 그 task의 `verify_commands`를 실행합니다. `verify`는 task의 `expected_files` 밖의 파일을 바꾼 lane을 거부하고, 현재 루트를 lane에 병합합니다. `contract_deps`가 있는 task는 의존 task가 검증되거나 보류되고 그 작업이 루트에 있을 때까지 거부합니다.

`xm build progress merge --plan <run-id> --task <id>`를 task 하나씩 실행한 뒤 `next`를 다시 실행합니다. `merge`는 task의 `expected_files` 밖의 파일을 바꾼 lane을 거부합니다. lane을 커밋하고 현재 브랜치에 병합한 뒤 그 task의 `verify_commands`를 다시 실행합니다. 병합한 git 트리가 `verify`에서 검사한 트리와 파일 모드와 심볼릭 링크까지 같으면 다시 실행하지 않습니다. 루트에 추적되지 않은 파일이 있으면 다시 실행합니다. 무시된 파일은 비교하지 않습니다. 병합이 충돌하거나 명령이 실패하면 `merge`는 병합을 취소하고 종료 코드 2로 끝나며, 다른 lane은 계속 병합할 수 있습니다.

`xm build plan`은 같은 x-plan entry point로 위임하며 deprecated입니다. 기존 PRD·task·phase planner는 명시적 호환 경로 `xm build legacy-plan`으로만 남아 있습니다.

```
저장소 근거 → x-plan → PlanEnvelope → native 실행 → 선택 검증
```

<details>
<summary>Legacy lifecycle 호환 기능과 커맨드</summary>

아래 명령은 사용자가 명시적으로 호출할 때만 사용합니다. x-build 기본 workflow가 자동 선택하지 않습니다.

| 기능 | 설명 |
|---------|-------------|
| **다중 모드 토론** | `discuss`에 5가지 모드: interview, assumptions, validate, critique, adapt |
| **PRD 생성** | 리서치 산출물에서 8개 섹션 PRD 자동 생성 |
| **PRD 품질 게이트** | 요청 시 심사 — 평가 기준 기반 점수 + 가이드 |
| **계획 원칙** | 제외로 스코프 정의, 리스크 우선 일정, 계획은 가설, 의도 > 구현, 검증 못 하면 출시 못 함 |
| **합의 리뷰** | 4명 에이전트 리뷰 (architect, critic, planner, security) 합의까지 |
| **완료 조건** | 태스크별 `done_criteria` — PRD에서 자동 도출, 종료 시 검증 |
| **전략 태그 태스크** | `--strategy` 플래그 태스크는 x-op으로 품질 검증과 함께 실행 |
| **팀 실행** | `--team`으로 계층적 팀 (x-agent 팀 시스템)에 라우팅 |
| **DAG 실행** | 의존성 순서로 태스크 실행, 가능한 경우 병렬 |
| **비용 예측** | 태스크별 $ 예측, 복잡도 보정된 신뢰도 |
| **품질 대시보드** | 태스크별 점수 + 프로젝트 평균 status 출력 |
| **추적성 매트릭스** | R# ↔ Task ↔ AC ↔ Done Criteria, 갭 탐지 |
| **범위 초과 감지** | 새 태스크가 PRD "범위 밖" 항목과 겹치면 경고 |
| **에러 복구** | 지수 백오프 자동 재시도, 서킷 브레이커 |
| **plan-check (15차원)** | 원자성, 의존성, 커버리지 (done_criteria 포함), 세분도 (상한 >15), 완전성, 컨텍스트, 네이밍 (44-동사 사전), 기술 누출, 스코프 명확성 (범위 밖 매칭), 리스크 순서 (DAG 기반), expected-files, failure-mode-coverage, delegation-contract, review-groups, 종합 |
| **도메인별 done_criteria** | 태스크 도메인, 크기, PRD 비기능 요구사항 기반 자동 생성 |
| **실패 모드 열거** | PRD §7.5가 요구사항별 병적/적대 입력을 강제 (`[R#] <실패모드> → 검증: <방법>`). `tasks done-criteria`가 스트레스 검증으로 주입하고, `plan-check`의 `failure-mode-coverage`가 위험 도메인 태스크에 누락 시 경고. 실측상 저렴한 실행 모델이 견고성에서 고비용 모델을 따라잡게 함 — `docs/phase-model-routing-experiment.md` 참고 |
| **워크트리 실행** | `run --worktrees`가 병렬 안전한 태스크를 독립된 `git-kit` 워크트리로 나눠 실행. 각 태스크 patch는 머지 전 `gate-panel`(크로스 모델 패널 리뷰 게이트)을 통과해야 함 — [워크트리 파이프라인](#worktree-pipeline-ko) 참고 |
| **그룹 단위 리뷰** | `build.review_scope`(기본 `group` / `task`)가 리뷰 그룹의 태스크를 태스크별이 아닌 리뷰 1회 실행으로 묶습니다. `build.review_mode`(기본 `manual` / `auto`)가 그룹 리뷰를 선택적(노출만, 비차단)으로 둘지 Execute→Verify 필수 경계로 둘지, `build.review_depth`(기본 `solo` / `checks-only` / `panel`)가 리뷰 중량을 결정합니다 — `solo`는 reviewer 에이전트 1명이 그룹 패치를 리뷰하고 `review-group <name> --verdict pass\|fail`로 판정을 기록하며, `checks-only`는 test/lint만으로 통과, 크로스벤더 `panel`은 명시적 `review-group <name> --depth panel [--rounds 2]`일 때만 실행됩니다. |
| **강제 페이즈 게이트** | exit 게이트를 config-schema 기본값 위에 설정을 머지해 해석하고, 각 페이즈 `status.json`에 판정을 기록(`status --json`에 노출), 막히면 non-zero exit — "에이전트가 말로 못 넘는 게이트"가 실제로 작동(no-op 아님) |
| **Blocking hooks** | `hooks install`이 네이티브 Claude Code 훅을 설치: review-fix 중 `triage.fix_scope.allowed_files` 밖 편집을 막는 PreToolUse **scope-guard**, 미해결 Critical/High가 있으면 턴 종료를 막는 Stop **stop-gate**, 같은 세션에서 기록된 `route start` 실패 뒤의 Agent 호출을 막는 PreToolUse **lease-guard**. lease-guard는 이후 start가 성공하거나 `route abandon`을 실행하면 풀림. lease-guard는 `xm setup`이 모든 프로젝트에 설치하고, `hooks install`은 한 프로젝트에 추가함. 디스크만 읽고 fail-open; `XM_BUILD_HOOKS_OFF=1`로 우회 |
| **ROI 라우팅 신호** | `roi`가 model/role/strategy별 실측 기반 quality-per-dollar(Score/$)를 보고하고 `model_overrides` 변경을 제안 — 단 calibrated 데이터(실측 비용 **및** 점수 있는 태스크 ≥5개)에서만. 추정치로 추측하거나 config를 자동 수정하지 않음 |
| **보정된 비용 실측** | `forecast update`가 실측 토큰 비용을 재집계해 forecast가 실측 기반으로 산정; `forecast`는 각 추정을 `estimate-only` vs `calibrated`로 라벨 |
| **워크플로 효과 측정** | `plan --profile light\|standard\|deep`으로 빌드에 들일 절차 무게를 고르고, `effectiveness`가 그 선택이 값을 했는지 측정 — 계획 소요 시간, research 변경률, 재계획/재오픈률, verify 1회 통과율, 완료율을 빌드 단위로 귀속. 근거가 얇으면 `sufficient_sample`(빌드 ≥10)로 표시하고, 집계에서 제외된 이벤트는 조용히 버리지 않고 coverage 줄에 보고 |

| 카테고리 | 커맨드 |
|----------|----------|
| **프로젝트** | `init`, `list`, `status`, `next [--json]`, `close`, `dashboard` |
| **페이즈** | `phase next/set`, `gate pass [--advance]/fail` (`--advance`는 `phase next`까지 체인), `checkpoint`, `handoff --full`, `handon` |
| **계획** | `plan "목표" [--profile light\|standard\|deep] [--quick]`, `plan-check [--strict]`, `prd-gate [--threshold N]`, `consensus [--round N]` |
| **태스크** | `tasks add [--desc] [--deps] [--size] [--strategy] [--team] [--done-criteria] [--expected-files]`, `tasks done-criteria`, `tasks list`, `tasks remove [--cascade]`, `tasks update [--desc] [--expected-files]`, `tasks reopen <id> --reason "..." [--cascade]`, `later add/list/promote/dismiss/verify-scope` |
| **스텝** | `steps compute/status/next` |
| **거버넌스** | `hooks install/uninstall/status` (네이티브 blocking hooks; `XM_BUILD_HOOKS_OFF=1`로 우회) |
| **실행** | `run`, `run --worktrees [--dry-run] [--max-parallel N]`, `run --json`, `run-status` |
| **워크트리** | `worktrees plan/status/resume/cleanup`, `gate-panel --project --task --phase --patch`, `review-integration [--base --target]` |
| **배치** | `batch init/add/plan/status`, `batch run <id> [--dry-run] [--base X] [--max-parallel N]`, `batch approve/collect/seal/verify/resume`, `batch publish/merge [--dry-run\|--yes]` (topic plan마다 worktree와 PR을 하나씩 사용, `xm batch`로도 실행) |
| **검증** | `quality`, `verify-coverage`, `verify-traceability`, `verify-contracts`, `verify-review-fix [--init]`, `verify-tests [--since 90d] [--limit N]` (버그 수정 커밋의 테스트를 부모 커밋에서 다시 돌려 그 버그를 실제로 잡는지 확인), `review-precision [--since 30d\|--last N] [--min-precision 0.7]` (통과한 게이트마다 쌓이는 triage 원장으로 렌즈별 `fix_now / (fix_now + false_positive)` 집계; dashboard Reviews 페이지에도 표시) |
| **분석** | `forecast`, `forecast update`, `roi [--by model\|role\|strategy]`, `effectiveness [--since Nd] [--profile a,b] [--compare a,b]`, `metrics`, `decisions`, `summarize` |
| **내보내기** | `export --format md/csv/jira/confluence`, `import` |
| **릴리스** | `release detect`, `release squash`, `release bump`, `release commit`, `release test`, `release trace`, `release diff-report` |
| **설정** | `mode developer/normal`, `config set/get/show` |

</details>

<a id="worktree-pipeline-ko"></a>
<details>
<summary>Legacy opt-in: 워크트리 파이프라인 (병렬 실행, 패널 게이트)</summary>

서로 다른 파일을 건드리는 태스크가 2개 이상(`tasks add --expected-files`로 선언)이면, `run --worktrees`는 메인 트리에서 순차 실행하는 대신 태스크마다 독립된 `git-kit` 워크트리에서 실행합니다:

```bash
/xm:build run --worktrees --dry-run    # 계획만 — git-kit 호출 없음, batch와 branch명만 출력
/xm:build run --worktrees              # 워크트리 확보, 태스크를 RUNNING으로 마킹
# ... 에이전트가 각자 워크트리에서 구현·커밋 ...
/xm:build worktrees resume             # 완료된 워크트리를 순차로 게이트·머지
```

- **게이트**: 워크트리 branch가 머지되기 전, 패치가 `gate-panel`(크로스 모델 `xm panel` 리뷰)을 거칩니다 — policy 심각도 이상의 `confirmed`/`unreviewed`/`contested` finding이 있으면 CLI가 죽는 게 아니라 머지가 차단됩니다(`NEEDS_FIX`). 기본 per-task 정책은 **critical/high만 블로킹**하며, confirmed medium은 비블로킹 `advisory_findings`로 기록되고 릴리스 페이즈 리뷰에서 다시 블로킹됩니다(`gate_policy` 페이즈 오버레이).
- **라운드 경제성**: 게이트 fail 시 finding이 워크트리의 `TASK-CONTEXT.md`에 자동 주입되고(수동 릴레이 불필요), 연속 패널-fail 라운드가 `gate_max_rounds`(기본 2)를 넘으면 medium이 advisory로 자동 강등되며, 선택적 `pre_gate` 명령이 비싼 패널 전에 싼 결함을 fail-fast로 걸러냅니다.
- **직렬화**: 게이트가 도는 동안 target branch가 잠기므로 머지(`git-kit worktree finish`)는 한 번에 하나씩 직렬화됩니다 — 태스크 구현 자체는 여전히 병렬입니다.
- **배치 선정**: `expected_files` 겹침 여부로 병렬 가능 여부를 판단하고, 모르거나 겹치는 태스크는 순차로 폴백합니다.
- **릴리스 전 점검**: `review-integration --base main --target develop`이 누적된 전체 diff에 게이트를 다시 돌려, 개별 태스크 게이트로는 못 잡는 교차 회귀를 잡습니다. `gate_phase: release`로 설정하면 per-task 머지는 게이트를 건너뛰고 이 통합 리뷰가 유일한 게이트가 됩니다(`worktrees status`가 pending/stale/pass 상태를 표시).

설정은 `.xm/config.json`의 `worktree` 키(`base`, `branch_prefix`, `max_parallel`, `gate_policy`, `gate_max_rounds`, `pre_gate`)에 있습니다. 전체 스키마는 `x-build/skills/build/references/data-model.md`, 게이트 설계는 `docs/worktree-gate-optimization-plan.md`를 참고하세요.

</details>

---

### topic별 병렬 PR — `/xm:batch`

`/xm:batch`는 서로 독립된 기능 여러 개를 각각의 PR로 만듭니다. 기능을 topic으로 묶고, topic마다 plan을 하나씩 작성한 뒤, 각 topic을 별도 worktree에서 병렬로 구현합니다. 그다음 PR을 만들고, 합친 결과를 검증한 뒤, 정해진 순서대로 merge합니다.

인자 없이 실행하면 새 batch를 시작하거나 진행 중인 batch를 이어 갑니다. 사용자에게는 네 번만 묻습니다.

1. plan 에이전트를 띄우기 전: topic 구성과 base branch
2. 구현 에이전트를 띄우기 전: plan 승인
3. push 전: PR 생성
4. merge 전: merge 순서

```bash
/xm:batch                         # 새 batch를 시작하거나 진행 중인 batch를 이어 감
/xm:batch 로그인 API, 검색 화면      # 이 텍스트를 기능 목록으로 사용
/xm:batch 20261001-auth-search    # 해당 batch를 이어서 진행
xm batch list --json              # 저장된 batch 목록 (최신순)
xm batch candidates --json        # 아직 어떤 batch에도 쓰이지 않은 실행 가능한 plan
xm batch status <id> --json       # topic, wave, seal, 통합 검증, merge 상태
```

**topic 출처.** 기능을 나열하거나 `.xm/plan/`에 저장된 실행 가능한 plan을 고릅니다. 이미 batch에 등록된 plan은 다시 나오지 않습니다.

**제한.** topic끼리 서로 의존하면 안 됩니다. 기능 B가 기능 A를 필요로 하면 두 기능을 한 topic에 넣거나 B를 다음 batch로 미룹니다. 각 topic 에이전트는 자기 task를 순서대로 실행합니다. 각 topic PR에는 plan에 적힌 파일만 들어갈 수 있습니다. 그 밖의 파일이 커밋되면 `collect`와 `publish`가 막습니다.

---

### x-op

18가지 멀티 에이전트 전략 — 오케스트레이션 패턴 17개에, 나머지가 이겨야 할 단일 에이전트 기준선 `direct`를 더한 숫자입니다. 결과물은 스스로 점수를 매기고, 필요하면 x-eval에 품질 검증을 위임합니다.

```bash
/xm:op refine "결제 API 설계" --rounds 4 --verify
/xm:op tournament "최적 접근법" --agents 6 --bracket double
/xm:op debate "REST vs GraphQL"
/xm:op investigate "Redis vs Memcached" --depth deep
/xm:op compose "brainstorm | tournament | refine" --topic "v2 계획"
```

| 카테고리 | 전략 |
|----------|-----------|
| **협력** | refine, brainstorm, socratic |
| **경쟁** | tournament, debate, council |
| **파이프라인** | chain, distribute, scaffold, compose, decompose |
| **분석** | review, red-team, persona, hypothesis, investigate |
| **메타** | monitor |
| **기준선** | direct |

**품질 기능:**
- **Confidence Gate**: 사전 4-question 체크리스트 — 불명확한 작업을 에이전트 실행 전에 차단
- **Self-Score + 4Q 체크**: 모든 전략이 자동 채점(1-10) 후 증거/요구사항/가정/일관성 검증
- **--verify**: 전략별 기본 rubric으로 x-eval에 품질 검증 위임
- **결과 저장**: 전략 결과를 `.xm/op/`에 자동 저장 — x-dashboard에서 조회 가능
- **Compose 프리셋**: `--preset analysis-deep`, `--preset security-audit`, `--preset consensus`
- **출력 품질 계약**: 근거 기반, 검증 가능한 주장 + 항목별 태그와 기준 앵커

<details>
<summary>전체 18가지 전략</summary>

| 전략 | 패턴 | 적합한 상황 |
|----------|---------|----------|
| **direct** | 에이전트 하나, 호출 한 번, 오케스트레이션 없음 | 답이 하나로 정해지는 좁은 작업. 다른 전략이 넘어서야 할 기준선 |
| **refine** | 발산 → 수렴 → 검증 | 설계 반복 개선 |
| **tournament** | 경쟁 → 시드 → 토너먼트 → 우승 | 최적 해법 선택 |
| **chain** | A → B → C 조건부 분기 | 다단계 분석 |
| **review** | 병렬 다관점 (동적 스케일링) | 코드 리뷰 |
| **debate** | 찬성 vs 반대 + 심판 → 판정 | 트레이드오프 결정 |
| **red-team** | 공격 → 방어 → 재공격 | 보안 강화 |
| **brainstorm** | 자유 발상 → 클러스터링 → 투표 | 기능 탐색 |
| **distribute** | 분할 → 병렬 → 병합 | 대규모 병렬 작업 |
| **council** | 가중치 토론 → 합의 | 다수 이해관계자 결정 |
| **socratic** | 질문 기반 심층 탐구 | 가정에 도전 |
| **persona** | 다역할 관점 분석 | 모든 각도의 요구사항 |
| **scaffold** | 설계 → 배분 → 통합 | 하향식 구현 |
| **compose** | 전략 파이핑 (A \| B \| C) | 복합 워크플로 |
| **decompose** | 재귀 분할 → 리프 병렬 → 조립 | 대규모 구현 |
| **hypothesis** | 생성 → 반증 → 채택 | 버그 진단, 근본 원인 |
| **investigate** | 다각도 → 교차 검증 → 갭 분석 | 미지 영역 탐색 |
| **monitor** | 관찰 → 분석 → 자동 디스패치 | 변경 감시 |

</details>

<details>
<summary>어떤 전략을 써야 할까?</summary>

| 상황 | 전략 | 이유 |
|-----------|----------|-----|
| 설계 반복 개선 | `refine` | 발산 → 수렴 → 검증 |
| 최적 해법 선택 | `tournament` | 경쟁 → 익명 투표 |
| 코드 리뷰 | `review` | 다관점 병렬 리뷰 |
| REST vs GraphQL 트레이드오프 | `debate` | 찬반 + 심판 판정 |
| 버그 근본 원인 찾기 | `hypothesis` | 생성 → 반증 → 채택 |
| 대규모 기능 구현 | `decompose` | 재귀 분할 → 병렬 → 병합 |
| 보안 강화 | `red-team` | 공격 → 방어 → 보고 |
| 기능 브레인스토밍 | `brainstorm` | 자유 발상 → 클러스터링 → 투표 |
| 미지 영역 탐색 | `investigate` | 다각도 → 갭 분석 |

잘 모르겠다면? `/xm:op list`로 모든 전략과 설명을 확인하세요.

</details>

<details>
<summary>옵션</summary>

```
--rounds N              라운드 수 (기본 4)
--preset quick|thorough|deep|analysis-deep|security-audit|consensus
--agents N              에이전트 수 (기본: agent_max_count)
--model sonnet|opus     에이전트 모델
--target <file>         리뷰/레드팀/모니터 대상
--depth shallow|deep|exhaustive   조사 깊이
--verify                x-eval에 품질 검증 위임
--threshold N           품질 기준점 (기본 7)
--vote                  투표 활성화 (brainstorm)
--dry-run               실행 계획만 표시
--resume                체크포인트에서 재개
--explain               의사결정 추적 포함
--pipe <strategy>       전략 체이닝 (compose)
```

</details>

---

### x-review

`xm review prepare target.patch --review-plan-file plan.json --json`으로 기능별 리뷰 계획을 전달할 수 있습니다. `run` 명령도 같은 옵션을 지원합니다.

계획에는 `schema_version: 1`, `target_hash`, `summary`, `groups`를 넣습니다. 각 그룹에는 `id`, `summary`, `files`를 지정하며, 모든 변경 파일을 최대 12개 그룹 중 정확히 하나에 배정해야 합니다.

각 그룹은 파일 개수 예산과 관계없이 유지됩니다. 잘못된 계획, 오래된 해시, token 예산을 초과한 그룹은 오류로 거절합니다. manifest에 계획 해시를 고정하고 모든 리뷰 프롬프트에 공통 맥락을 전달합니다.

체크리스트로 패턴을 맞히는 대신, 발견 하나하나의 맥락을 따져 보는 다관점 코드 리뷰.

큰 리뷰도 임의의 줄 수에서 중단하지 않습니다. frozen target을 예상 token과 파일 분산도로 예산화하고 파일 → hunk → line range 순서로 나누며, 선택한 모든 profile × chunk 보고서를 요구합니다. validator는 전체 frozen-target hash와 각 chunk hash를 다시 계산하고, 안전하지 않은 chunk 경로·누락된 보고서·불완전한 파일 coverage를 fail-closed로 거부합니다.

```bash
/xm:review diff                     # 마지막 커밋 리뷰
/xm:review diff HEAD~3              # 최근 3개 커밋 리뷰
/xm:review pr 142                   # GitHub PR 리뷰
/xm:review file src/auth.ts         # 특정 파일 리뷰
/xm:review diff --specialists       # 도메인 전문가 에이전트로 렌즈 강화
```

| 기능 | 설명 |
|---------|-------------|
| **기본 7개 렌즈** | security, logic, perf, errors, tests, architecture, docs (migrations는 `--agents 8`부터; silent-failures / type-design / comments-stale은 `--lenses`로 opt-in) |
| **--specialists** | 매칭되는 전문가 에이전트 규칙을 렌즈 서문으로 주입 |
| **판단 프레임워크** | 렌즈별 원칙, 판단 기준, 심각도 보정, 무시 조건 |
| **Why-line 필수** | 모든 발견은 어떤 심각도 기준이 적용되는지 명시해야 함 |
| **Challenge 단계** | 리더가 각 발견의 심각도를 최종 보고 전 검증 |
| **합의 상향** | 2+ 에이전트가 같은 이슈 보고 → 한 단계 승격 + `[consensus]` 태그. Critical은 원래 High였을 때만이라 합의만으로 Low가 Block이 되지 않음 |
| **Recall Boost** | 심각도 필터링 후 2차 패스로 6개 카테고리(스텁, 모순, 교차 참조, 무음 동작 변경, 누락된 에러 경로, off-by-one)를 `[Observation]` 태그로 포착 |
| **--thorough** | 별도 recall 에이전트가 fresh context로 스캔, 최대 10개 observation, 적극적 자동 승격 |
| **심각도 판별** | Architecture 렌즈: "이 diff가 도입" → Medium vs "기존 컨벤션 따름" → Low |
| **판정** | LGTM (Critical 0, High 0, Medium ≤ 3) / Request Changes (High 1-2 또는 Medium > 3) / Block (Critical 1+ 또는 High > 2) |
| **태스크별 예산** | 워킹트리 태스크마다 `full=1, fix=1, delta=1`. 더 필요하면 `--exception KIND --approved-by USER --reason TEXT`로 승인하며, 예외는 태스크당 **1회**입니다. 그 이상은 멈추고 리뷰를 넘깁니다 |
| **검증된 해결** | `--reverify ID --outcome resolved`에는 `--command "<검사>"`도 필요합니다. 게이트가 그 명령을 실행해 종료 코드를 기록하고, 0이 아니거나 타임아웃이거나 검사 대상 바이트를 명령이 고쳐 쓰면 `resolved`를 거부합니다. `persistent`와 `regression`은 명령이 필요 없습니다 |
| **기명 면제** | Critical·High finding의 `accept_risk`·`false_positive`에는 evidence와 함께 `approved_by`가 필요합니다. 아무도 고치지 않은 채 finding을 닫는 결정이므로 이름을 남깁니다. Medium은 evidence만 필요합니다 |
| **태스크 정체성** | `--task-id`는 자유 문자열이지만, 같은 바이트에 이미 full 리뷰를 쓴 태스크가 있으면 새 id를 거부합니다. 그 태스크를 delta로 이어가거나 `--exception full`로 승인하세요 |
| **규칙 검증 게이트** | 리뷰 전에 고정된 입력에서 명시한 규칙과 변이를 검사합니다. 실패하면 리뷰어를 호출하지 않습니다. 일반 mutation survivor는 참고 정보로만 다룹니다 |
| **종료 영수증** | 모든 실행은 검증된 영수증으로 끝납니다. 영수증이 없는 실행은 resume 또는 close 전까지 새 리뷰를 막습니다 |

**리뷰 원칙:** 맥락이 심각도를 결정 · 근거 없으면 발견 아님 · 수정 방향 없으면 발견 아님 · 확신 없으면 낮추기

**2.10.x에서 올릴 때:** 이전 버전에서 만들어진 실행은 예산 기록이 없습니다. 먼저 연결한 뒤 닫으세요. 연결은 예산을 쓰지 않습니다.

```bash
xm review associate <run-id> --task-id <id> --reason "pre-budget run"
xm review close <run-id> --reason "old run is no longer needed"
```

---

### PR 머지 — `xm pr land`

`xm pr land`는 열린 PR 하나를 체크 확인부터 base 동기화까지 처리합니다. `--yes`가 없으면 계획만 출력하고 종료 코드 2로 끝나며, 머지는 `--yes`를 줄 때만 합니다.

```bash
xm pr land 42 --dry-run                     # 체크, 리뷰 상태, 머지 명령 표시
xm pr land 42 --yes                         # 모든 체크가 통과했으면 머지
xm pr land --wait --require-review --yes    # 현재 브랜치의 PR: 체크를 기다리고 LGTM 리뷰를 요구
xm pr land 42 --yes --cleanup               # head 브랜치의 워크트리까지 제거
xm pr land 42 --wait --require-check reviewer --yes   # `reviewer` 체크가 통과해야 머지
xm pr land 42 --wait-required --require-check reviewer --dry-run   # `reviewer` 판정이 나오면 다른 체크를 기다리지 않고 반환
```

1. `gh`로 PR과 체크를 읽습니다. 실패했거나 진행 중인 체크가 있으면 머지하지 않습니다. 체크가 하나도 없는 PR은 `--allow-no-checks`를 줄 때만 머지합니다. `--wait`를 주면 체크가 끝나거나, PR이 닫히거나 draft가 되거나, `--timeout`(기본 1800초)이 지날 때까지 기다립니다.
   `--require-check <name>`을 주면 PR head에서 그 이름과 정확히 같은 체크가 통과해야 합니다. 이 플래그는 여러 번 쓸 수 있습니다. 필수 체크가 없으면 진행 중으로 셉니다. `--wait`와 함께 쓰면 체크가 통과하거나 timeout이 지날 때까지 기다립니다. `--allow-no-checks`로는 이 조건을 면제할 수 없습니다.
   `--wait-required`를 주면 필수 체크마다 통과나 실패 판정이 나올 때까지만 기다리고, 나머지 체크는 기다리지 않습니다. 진행 중이거나 실패한 체크가 있으면 머지하지 않는 것은 같습니다.
2. `--require-review`를 주면 같은 head 커밋을 대상으로 끝난 `xm review` 실행 중 판정이 `LGTM`인 기록이 있어야 합니다. 이 명령이 리뷰를 실행하지는 않습니다.
3. `gh pr merge <n> --merge --match-head-commit <head>`를 실행합니다. 체크를 확인한 뒤 head가 바뀌었으면 GitHub가 머지를 거부합니다.
4. base 브랜치를 체크아웃한 워크트리를 `git-kit pull --strategy ff-only --no-autostash`로 빨리감기합니다. `--cleanup`을 주면 head 브랜치의 워크트리를 `git-kit worktree remove`로 제거하며, 변경 사항이 남은 워크트리는 제거하지 않습니다. PR이 같은 저장소에서 왔고 워크트리가 머지된 head 커밋에 있을 때만 제거합니다. 현재 체크아웃이 PR의 저장소가 아니면 이 단계를 건너뜁니다. 동기화나 제거가 실패하면 종료 코드 1로 끝납니다.

PR이 이미 머지됐으면 머지를 건너뛰고, `--yes`를 준 경우에만 4단계를 실행합니다. 원격 브랜치 삭제, `main` 빨리감기, 릴리스는 하지 않습니다.

`/xm:land`는 열린 PR 하나를 현재 세션에서 머지까지 진행합니다. `--wait-required`로 외부 reviewer 체크의 판정을 기다리고, 리뷰를 읽고, 항목을 고친 뒤 `xm pr land <pr> --wait --require-check reviewer --yes`를 실행합니다.

```bash
/xm:land 42 --review reviewer --merge here --check reviewer
```

- `--review reviewer|here|none`: 리뷰 출처입니다. 기본값 `reviewer`는 외부 리뷰어이고, `here`는 이 세션에서 `xm:review`를 실행하며, `none`은 리뷰 게이트를 건너뜁니다.
- `--merge here|none`: 마지막 단계입니다. 기본값은 `here`이고, `none`은 리뷰가 깨끗해지면 멈춥니다.
- `--check <name>`: 필수 체크 이름입니다. 기본값은 `reviewer`입니다.
- `--on-missing stop|here`: 체크가 끝내 나타나지 않을 때의 동작입니다. 기본값은 `stop`이고, `here`는 세션에서 리뷰합니다.

수정 push는 최대 두 번입니다. 차단 항목을 받아들일 때는 항상 사용자에게 먼저 묻습니다.

---

### 다음 작업 고르기 — `xm next`

`xm next`는 열린 작업을 모아 끝나기에 가장 가까운 세 개를 이유, 다음 명령과 함께 출력합니다. 읽기만 합니다.

```bash
xm next                 # 상위 세 개
xm next --limit 10      # 더 많이
xm next --json          # 후보, 출처, batch 명령을 JSON으로
```

순서는 현재 저장소에서 내가 연 PR, 처리 중이거나 새로 온 inbox 항목, 모든 x-build 프로젝트의 열린 later 항목입니다. 체크가 통과한 PR이 맨 앞에 옵니다. GitHub가 머지 가능 여부를 아직 계산하지 않은 PR도 `xm pr land`가 다시 확인하므로 머지할 수 있는 PR로 봅니다. later 항목은 영향도가 `unknown`이나 `low`인 것이 `none`보다 앞서고, 같은 단계 안에서는 오래된 것이 먼저 옵니다. 고른 항목 중 PR이 아닌 것이 두 개 이상이면 그 항목들을 넘기는 `/xm:batch` 명령도 출력합니다. 서로 독립적인지는 `xm:batch`가 판단합니다. `gh`가 실패하면 그 사실을 알리고 나머지 출처의 후보만 보여 줍니다.

---

### 극한 목표 — `/xm:what-if`

`/xm:what-if`은 100배 속도처럼 극단적인 목표를 정해 기존 코드를 고치거나 검증합니다. 모델이 자기 결과를 판정하지 않고, `xm what-if` 명령이 지정한 명령을 실행해 판정을 기록합니다.

인자 없이 `/xm:what-if`를 호출하면 도전 과제가 최소 여섯 개 나옵니다. 기존 CLI 명령 `xm extreme`은 별칭으로 유지되며, 이전 실행 기록도 읽을 수 있습니다.

```bash
/xm:what-if faster 전체 테스트                 # 기본 목표: 100배
/xm:what-if smaller 50% src/parser           # 기본 목표: 코드 50% 감소
/xm:what-if break 설정 저장                    # 경쟁 상태, 느린 상대, 자원 고갈 재현
/xm:what-if bugs src/parser                  # 과거 버그 수정을 속성 테스트로 변환
/xm:what-if prove "모든 계획 순서는 의존 관계를 지킨다"
/xm:what-if 숨은 10배 찾기                     # 실측 시간과 개선 상한이 붙은 후보
/xm:what-if 숨은 규칙 찾기                     # 테스트가 강제하지 않는 규칙과 근거
xm what-if status                            # 시도나 주장별 판정
xm what-if recheck                           # 수정한 뒤 재현된 주장을 다시 실행
```

- 숨은 10배와 숨은 규칙 찾기는 저장소를 읽고 안전한 명령의 시간만 잽니다. 후보를 고른 뒤에만 실행을 시작합니다.
- `faster`와 `smaller`는 커밋을 하나씩 채점합니다. 점수가 좋아지고 검사도 통과한 시도만 남깁니다. 마지막에는 최적화할 때 쓰지 않은 별도 검사로 가장 좋은 커밋을 확인합니다. `--broken PATCH`를 주면 일부러 망가뜨린 버전에서 이 검사가 실패해야만 통과합니다.
- `break`, `bugs`, `prove`는 주장을 하나씩 검증합니다. 증거가 부족한 주장은 미확인으로 남습니다. `proved`는 직접 정한 유한한 범위에서만 유효합니다.
- 수정을 커밋한 뒤 `xm what-if recheck`를 실행하면 재현된 `break` 주장의 명령을 다시 실행하고, `fixed`, `still_failing`, `inconclusive` 중 하나로 기록합니다.

`.xm/`을 `.gitignore`에 넣고 별도 브랜치나 worktree에서 실행하세요. 커밋하지 않은 변경이 있으면 명령이 실행을 거부합니다.

과제를 시작한 뒤 추가 질문 없이 끝까지 실행하려면 `/xm:what-if-loop`를 씁니다.

```bash
/xm:what-if-loop                             # 주제를 고른 뒤 과제 하나 또는 전부 선택
/xm:what-if-loop 설정 저장 --all               # 한 번 탐색하고 찾은 과제를 모두 실행
/xm:what-if-loop 병렬 빌드 --rounds 10         # 최대 10회, 대기열이 비면 다시 탐색
/xm:what-if-loop --resume                    # 중단된 지점부터 재개
```

주제 없이 실행하면 먼저 주제를 묻고, 과제를 찾은 뒤 무엇을 실행할지 묻습니다. 주제를 주면 승인만 한 번 받습니다. 회차마다 새 에이전트가 별도 작업 폴더에서 과제 하나를 수행하고, CLI가 기록된 판정을 읽습니다. 확인된 결함의 수정은 로컬 브랜치에 커밋하며 푸시하지 않습니다. 횟수나 시간 한도에 도달하거나, 3회 연속으로 새 결함이나 개선이 없거나, 오류가 두 번 이어지면 멈춥니다. 끝나면 회차별 결과, 브랜치, 사용자가 정할 사항을 보고합니다.

### 뮤테이션 테스팅 — `/xm:mutate`

테스트가 전부 통과했다는 건 테스트가 돌았다는 뜻이지, 코드가 틀렸을 때 알아챘을 거라는 뜻은 아닙니다. `/xm:mutate`가 그 차이를 확인합니다. 브랜치가 바꾼 줄을 조금씩 변형하고 기존 테스트를 다시 돌립니다. **killed**된 뮤턴트는 테스트가 잡아냈다는 뜻이고, **survived**한 뮤턴트는 어떤 테스트도 알아채지 못했다는 뜻입니다. 그 줄이 테스트를 보강할 후보입니다.

기존 테스트를 검사할 뿐, 테스트를 만들어 주지는 않습니다.

```bash
xm mutate --diff main                        # main과의 merge base 이후 바뀐 줄을 변형
xm mutate --diff main --lang rust,go --json  # 언어를 제한하고 리포트를 JSON으로 출력
/xm:mutate                                   # diff 모드로 실행하며 기준만 물어봄
xm build mutate --list --json                # 바뀐 파일이 있는 x-build 작업 목록 (읽기 전용)
xm build mutate --project my-app --task t3   # 같은 검사를 작업의 worktree에서 실행
```

xm은 뮤턴트를 직접 만들지 않습니다. 언어마다 외부 도구가 코드를 파싱하고 프로젝트 복사본에서 뮤턴트를 실행합니다. 빌드되지 않는 뮤턴트는 `unviable`로 따로 보고합니다.

| 언어 | 도구 | 범위 지정 | 설치 |
|------|------|-----------|------|
| Rust | [cargo-mutants](https://mutants.rs) | `--in-diff` | `cargo install --locked cargo-mutants` |
| JavaScript / TypeScript | [StrykerJS](https://stryker-mutator.io) | `mutate`의 줄 범위 | `npm install --save-dev @stryker-mutator/core` |
| Go | [gomutants](https://github.com/szhekpisov/gomutants) | `-changed-since` | `go install github.com/szhekpisov/gomutants@latest` |
| Swift | [Muter](https://github.com/muter-mutation-testing/muter) | 파일 단위로 실행한 뒤 xm이 바뀐 줄만 남김 | `brew install muter-mutation-testing/formulae/muter` |

**변경 범위:** merge base부터 작업 트리까지의 `git diff`를 씁니다. 커밋하지 않은 추적 파일의 수정은 포함하고, 추적하지 않는 새 파일은 포함하지 않습니다. 대신 도구가 다뤘을 추적 안 된 파일은 이름을 출력하고 보고서의 `untracked_files`에 남기므로, 새 파일이 조용히 빠지지 않습니다. 파일마다 해당 언어의 도구를 가장 가까운 `Cargo.toml`, `package.json`, `go.mod`, `muter.conf.yml` / `Package.swift` 디렉터리에서 실행합니다. 결과에서는 바뀐 줄에 걸친 뮤턴트만 남깁니다.

**도구가 없을 때:** 도구가 설치돼 있지 않으면 그 언어는 `unavailable` 상태와 설치 명령으로 보고됩니다. 설정 파일이나 매니페스트가 없을 때도 `unavailable`이지만, 설치 명령 대신 만들어야 할 파일 이름이 이유에 담깁니다. 예를 들어 `muter.conf.yml`입니다. 내장 엔진으로 대신 실행하지 않습니다. 명령은 종료 코드 1로 끝나지만, 다른 언어의 결과는 그대로 유효합니다.

**도구별 참고:**
- StrykerJS는 `package.json`의 `test` 스크립트로 command runner를 씁니다. command runner는 뮤턴트마다 전체 테스트를 다시 돌리므로, 테스트가 크면 느립니다.
- Muter에는 `muter.conf.yml`이 필요합니다. 먼저 프로젝트 루트에서 `muter init`을 실행하세요. Muter는 프로젝트 옆에 복사본(`<root>_mutated`)을 만들고, 프로젝트 안에 `muter_logs/`를 남깁니다.
- Java, Kotlin, Python, C#, PHP용 어댑터는 없습니다.

**한도:** `--timeout-ms`는 실행 전체의 시간 상한이고 기본값은 30분입니다. 뮤턴트별 timeout은 각 도구가 기준 실행 시간을 보고 정합니다. 스위트가 이미 실패하면 cargo-mutants는 `baseline_failed`로 보고하고, StrykerJS·gomutants·Muter는 변형을 시작하기 전에 멈춰 `error`와 도구 출력으로 보고됩니다. 어느 쪽도 뮤테이션 결과가 아닙니다.

실행별 보고서는 파일명 끝에 고유 run ID를 붙여 보존합니다. 기존 head/base·task 경로는 최신 결과를 가리키는 호환 경로입니다. 보고서에는 입력·실행 명령·도구 버전·환경의 해시와 측정 완료 여부를 기록합니다. 누락이나 미해결 결과가 있으면 종료 코드는 1이며, survivor 자체는 머지 차단 사유가 아닙니다. 캡처한 입력이 삭제된 경우에도 gate가 파일의 부재를 검증할 수 없으므로 측정 미완료로 보고합니다.

JavaScript에서는 `--test-command 'bun test test/sync.test.mjs'`로 검사할 테스트를 명시할 수 있습니다. `--reuse-report FILE --reuse-sha256 HASH`는 입력과 실행 조건이 동일한 신뢰된 결과만 재사용하며, 불일치하면 중단합니다. 현재 외부 도구 어댑터는 변이 개수 제한을 보장하지 못하므로 `--max-mutants N` 요청을 실행 전에 거절합니다. sync 전용 gate는 변이 7개를 명시해 검사합니다.


diff 보고서는 `.xm/review/mutate-diff/<head>-<merge-base>-<run-id>.json`에, 작업 보고서는 `.xm/review/mutate/<project>/<task>-<run-id>.json`에 보존됩니다. 입력이 유지된 작업에서 살아남은 변이는 attention 큐에 추가됩니다. 작업을 실행하려면 연결된 worktree artifact에 `base`가 기록되어 있거나 `--base <ref>`를 넘겨야 합니다.

> 이 검사는 관찰용입니다. 생존한 뮤턴트는 들여다볼 후보이지 테스트가 없다는 증거가 아니며, 머지를 막지도 않습니다.

---

### x-solver

문제를 풀어 가는 3가지 전략. 문제의 모양을 보고 어떤 전략으로 갈지 자동으로 골라 줍니다.

```bash
/xm:solver init "React 컴포넌트 메모리 누수"
/xm:solver classify          # 전략 자동 추천
/xm:solver solve             # 에이전트로 실행
```

| 전략 | 패턴 | 적합한 상황 |
|----------|---------|----------|
| **decompose** | 분해 → 리프 해결 → 병합 | 복합적 다면 문제 |
| **iterate** | 진단 → 가설 → 테스트 → 개선 | 버그, 디버깅, 근본 원인 |
| **constrain** | 도출 → 후보 → 채점 → 선택 | 설계 결정, 트레이드오프 |

```
재현 → 진단 → 가설 → 테스트 → 개선 → 해결 → x-humble
[재현+마커] [상태+baseline] [검증 가능] [변수 하나] [전환/복원] [수정+회귀 증명] [왜 늦었나?]
```

iterate 전략에서는 가설마다 확인 방법(`--check`)을 기록합니다. 확인 방법이 없는 가설이 남아 있으면 `test` 단계로 넘어가지 않습니다.

재현된 문제나 간헐적인 문제를 `xm solver verify`로 닫으려면 회귀 테스트가 필요합니다. `xm solver repro verify --regression-cmd "<명령>" --regression-marker "<문자열>"`로 테스트를 고정하면, CLI가 `repro set` 때 기록한 기준 코드와 현재 코드에서 명령을 차례로 실행합니다. 테스트는 기준 코드에서 마커와 함께 실패하고 현재 코드에서 통과해야 합니다. 테스트로 고정할 수 없는 수정이면 `--regression-waiver "<이유>"`로 이유를 남깁니다.

`x-build hooks install`로 scope guard를 설치했다면, 진행 중인 iterate 문제가 편집 범위를 제한합니다. `resolve` 전에는 `xm solver instrument add <파일>`로 등록한 파일만 고칠 수 있고, `resolve`에서는 Scope Contract의 파일과 테스트도 고칠 수 있습니다. 24시간 동안 진행이 없는 문제는 편집을 막지 않습니다. Bash로 쓰는 파일은 감시하지 않습니다.

---

### x-probe

이걸 만들어야 할까? 코드에 손대기 전에 한 번 흔들어 봅니다. 모든 전제에 근거 등급을 매기고, 사전부검을 돌리고, 치명적 가정이 남지 않을 때만 진행 판정을 내립니다.

```bash
/xm:probe "결제 시스템 만들기"          # 전체 검증 세션
/xm:probe grill "<결정>"               # 방어 리허설 — 내린 결정을 압박 심문
/xm:probe verdict                      # 마지막 판정 보기
/xm:probe list                         # 과거 검증 목록
```

```
FRAME ──→ PROBE ──→ STRESS ──→ VERDICT
[전제 추출]  [소크라틱]  [사전부검]  [진행/재검토/중단]
                        [반론]
                        [대안]
```

<details>
<summary>기능</summary>

| 기능 | 설명 |
|---------|-------------|
| **6가지 사고 원칙** | 기본은 NO, 가장 쉬운 질문으로 검증, 출처와 날짜가 있는 근거, 사전부검, 코드는 비싸다, 답하지 말고 물어라 |
| **전제 추출** | 3-7개 가정을 자동 식별, 근거 등급(가정/경험/데이터/검증됨)과 취약도 순 정렬 |
| **소크라틱 검증** | 등급 보정된 질문 — 가정에 집중, 검증된 전제에는 가볍게 |
| **3-에이전트 스트레스 테스트** | 사전부검 (실패 시나리오) + 반론 (하지 말아야 할 이유) + 대안 (코드 없이) |
| **도메인 감지** | 아이디어 도메인 자동 분류 (기술/비즈니스/시장) → 전문 질문 |
| **재분류 트리거** | 사용자 근거에 따라 등급 자동 상향/하향 |
| **판정** | 진행 / 재검토 / 중단 + 근거 요약 — 핵심+가정이면 진행 차단 |
| **x-build 연동** | 진행 판정 시 검증된 전제를 CONTEXT.md에 자동 주입 |
| **Verdict 스키마 v2** | 도메인, 근거 등급, 갭이 포함된 구조화 JSON — x-solver/x-humble/x-memory가 소비 |
| **x-humble 연동** | 중단 판정 시 아이디어가 왜 검증 단계까지 왔는지 회고 트리거 |

</details>

---

### x-eval

결과물에 루브릭으로 점수를 매깁니다. 전략끼리 맞붙여 비교하고, 커밋 사이에 품질이 어떻게 움직였는지도 측정합니다.

```bash
/xm:eval score output.md --rubric code-quality     # 심사 패널 채점
/xm:eval score output.md --rubric code-quality \
  --assert "빈 입력 처리" \
  --assert "전역 상태 없음"              # + 이진 결과 단언 (HARD FAIL 게이트)
/xm:eval compare old.md new.md --judges 5          # A/B 비교
/xm:eval bench "버그 찾기" --strategies "refine,debate,tournament" --trials 5
                                                  # pass@k/pass^k 신뢰성 지표
/xm:eval diff --from abc1234 --quality              # 변경 측정
/xm:eval diff --baseline v1.5.0                     # 고정 태그 대비 회귀 감지
/xm:eval consistency x-review                       # 특정 플러그인 일관성 테스트
/xm:eval report --sample-transcript 2              # 점수 감사용 심사위원 판단 근거 출력
/xm:eval calibrate --rubric code-quality            # 인간 vs 심사위원 편향 점검
```

**실행형 절반 (`xm eval`).** 명령으로 판정할 수 있는 조건은 심사위원에게 묻지 않고 실제로 실행해 단언합니다. 케이스 셋은 일회성 벤치마크를 단일 에이전트 대조군이 있는 회귀 스위트로 바꿉니다.

```bash
xm eval assert --cmd 'tests=bun test test/auth.test.mjs' --grep 'no-eval=!eval\(:src/auth.ts'
                                                  # 셸 없이 실행, HARD_FAIL이면 exit 1; score --assert-cmd가 사용
xm eval case add --prompt-file task.md --rubric general --tag op --risk high
                                                  # 실제 실패를 .xm/eval/cases로 승격 (멱등)
xm eval bench plan --set op --strategies "refine,debate"   # jobs = 케이스 × arm × trial; `direct` 대조군 기본 포함
xm eval bench record --run <id> --job <job> --score-file metrics.json --run-assertions
xm eval bench finish --run <id> --baseline latest # pass@k / pass^k / σ / Δ vs direct 집계 후 회귀 게이트 (exit 3)
```

<details>
<summary>커맨드 & 루브릭</summary>

| 커맨드 | 기능 |
|---------|-------------|
| **score** | N명 심사위원이 평가 기준으로 채점 (1-10, 가중 평균); `--assert`로 이진 HARD FAIL 게이트 추가; 근거 불충분 기준은 `N/A` 반환 (가중치 재정규화) |
| **compare** | 위치 편향 완화된 A/B 비교 |
| **bench** | 전략 × 모델 × 시행 매트릭스, `pass@k`/`pass^k` 신뢰성 지표, σ 기반 추천, broken-task 경고, Score/$ 최적화 |
| **diff** | Git 기반 변경 분석 + 선택적 전후 품질 비교; `--baseline <tag>`으로 회귀 감지 (delta ≤ -0.5 → ⛔, CI 게이트 용) |
| **consistency** | 반복 실행 간 플러그인 출력 일관성 측정 |
| **rubric** | 커스텀 평가 기준 생성/목록 |
| **report** | 집계된 평가 이력 |
| **calibrate** | 인간 vs 심사위원 편향 루프: 기준별 편향(과대/과소평가) 측정; 체계적 편향 ≥ 1.0 시 심사위원 지침 제공; \|Δ\| ≥ 1.5인 고비중 기준은 자동화 게이팅 차단 |

**내장 평가 기준:** `code-quality`, `review-quality`, `plan-quality`, `general` — 각 루브릭은 `pass_threshold`(7.0–8.0)를 선언하고, `bench`가 이를 기준으로 pass@k / pass^k를 계산합니다. 커스텀 루브릭은 `pass_threshold` 필드로 재정의 가능.

**감사 추적:** `score`/`bench`는 심사위원별 판단 근거를 `.xm/eval/results/`에 보존합니다. `report --sample-transcript N`로 읽어서 점수가 단순 집계 분위기가 아닌지 검증하세요.

**도메인 프리셋:** `api-design`, `frontend-design`, `data-pipeline`, `security-audit`, `architecture-review`

**편향 점검 심사:** 높은 신뢰도의 x-humble 레슨 (확인 3회+)이 심사 컨텍스트로 제공

</details>

---

### x-humble

실패에서 같이 배우는 자리입니다. 끝에 남는 규칙이 아니라, 회고하는 그 과정이 핵심입니다.

```bash
/xm:humble reflect              # 전체 세션 회고
/xm:humble review "왜 scaffold?"  # 특정 결정 심층 분석
/xm:humble lessons              # 축적된 레슨 보기
/xm:humble apply L3             # 레슨을 CLAUDE.md에 적용
```

```
CHECK-IN ──→ RECALL ──→ IDENTIFY ──→ ANALYZE ──→ ALTERNATIVE ──→ COMMIT
[책임 확인]    [요약]    [실패 식별]   [근본 원인]   [대안 강화]    [유지/중단/시작]
```

<details>
<summary>기능</summary>

| 기능 | 설명 |
|---------|-------------|
| **Phase 0 Check-In** | 새 회고 전 이전 COMMIT 항목 이행 확인 |
| **근본 원인 분석** | 왜 발생했나 · 왜 늦게 발견했나 · 프로세스에서 뭘 바꿀까 |
| **편향 분석** | 7가지 인지 편향 탐지 (앵커링, 확증, 매몰 비용, ...) |
| **세션 간 패턴** | 반복되는 편향 태그 자동 감지 |
| **강화 반론** | 사용자가 먼저 대안 제시, 에이전트가 논리를 강화 |
| **건설적 도전** | 에이전트가 자기 합리화에 직접 도전 |
| **유지/중단/시작** | 레슨 저장, 선택적으로 CLAUDE.md에 적용 |
| **x-solver 연동** | 문제 해결 후 비자명한 문제에 회고 자동 제안 |
| **액션 품질 계약** | 모든 액션은 검증 가능, 범위 한정, 근본 원인 추적. 액션 유형: PROCESS, PROMPT, CONTEXT, TOOL, CALIBRATION |

</details>

---

### x-dashboard

`.xm/` 프로젝트 상태를 보는 웹 대시보드. 빌드, 프로브, 솔버, **리뷰, 평가, humble 레슨**, 트레이스, 메모리, 비용을 한 화면에서 둘러봅니다. 빌드 단계 없이 그냥 띄우면 동작합니다.

> **스키마 기반 Config 에디터** — Config 탭이 `config-schema` 레지스트리의 모든 키(65개)를 타입별 폼으로 렌더링합니다: enum 드롭다운, nullable boolean 3상 토글, `worktree.gate_policy` severity 그리드, 기본값 강조 + 원클릭 리셋. 3개 tier(global / project / **build-local**), CLI 위저드와 동일한 딥머지 저장 규칙(`setNestedKey` 공유), `If-Match` 낙관적 충돌 감지, 하드 위반 저장 차단(422) — 레지스트리에 키를 추가하면 UI 수정 없이 폼에 자동으로 나타납니다.

<p align="center">
  <img src="docs/images/dashboard.png" alt="x-dashboard" width="800" />
</p>

```bash
bun x-dashboard/lib/x-dashboard-server.mjs              # 시작 (독립 실행)
bun x-dashboard/lib/x-dashboard-server.mjs --stop       # 중지
/xm:dashboard                                       # Claude Code에서 시작
```

```
브라우저 ──→ Bun HTTP :19841 ──→ .xm/ (읽기 전용)
  │
  ├── 홈 (요약 + 비용 위젯)
  ├── 빌드 (프로젝트 목록 + 상세 + 태스크 + 문서 + PRD)
  ├── PRD (PRD + x-plan 세션 + task 진행 상태)
  ├── 프로브 (히스토리 + 상세 + 두 결과 비교)
  ├── 솔버 (목록 + 상세 + 페이즈 데이터)
  ├── 트레이스 (타임라인 + 스팬별 토큰/비용)
  ├── 메모리 (결정 검색/필터)
  └── 설정
```

<details>
<summary>기능</summary>

| 기능 | 설명 |
|------|------|
| **멀티루트 워크스페이스** | `--scan ~/work` 또는 `~/.xm/config.json`의 `scan_roots` — 여러 디렉토리의 프로젝트를 한곳에서 조회 |
| **x-plan 세션** | PRD 탭에서 `.xm/plan` 세션을 PRD와 구분해 표시. x-build가 import할 수 없는 plan에는 `plan draft` badge, `xm build progress` 상태는 `N/M verified`와 체크 목록으로 표시 |
| **프로브 verdict 비교** | 두 프로브 실행 결과를 사이드바이사이드로 비교, 가정 변화 하이라이트 |
| **비용/토큰 대시보드** | 모델별(haiku/sonnet/opus), 날짜별 비용 집계 |
| **Brutalism UI** | 하드 그림자, 모노스페이스 악센트, 다크/라이트 토글 |
| **검색** | 프로젝트, 태스크, 프로브, 솔버, 문서 통합 검색 |
| **내보내기** | 프로젝트/프로브/솔버 상세를 마크다운으로 다운로드 |
| **자동 갱신** | 3초 폴링 + ETag/304 — 스크롤/포커스 유지 |
| **접근성** | 스킵 링크, ARIA 라벨, 키보드 탐색, 포커스 표시 |
| **세션 핸드오프 카드** | 전체 핸드오프 표시 — 커밋, 결정, 품질 점수, 테스트 상태, 차단 요인, stash (접이식) |
| **멀티루트 세션 상태** | 모든 워크스페이스에서 핸드오프를 병렬로 가져와 최신 항목 표시 |
| **의존성 제로** | Vanilla HTML/JS/CSS, Bun HTTP 서버, npm 패키지 없음 |

</details>

---

### x-agent

Claude Code Agent 도구 위에 얹은 프리미티브와 자율 행동입니다. 단계를 직접 통제하고 싶을 땐 프리미티브를, 경로 자체를 에이전트에게 맡기고 싶을 땐 자율 행동을 씁니다 (공유 보드를 통한 stigmergy).

```bash
# 프리미티브
/xm:agent fan-out "이 코드에서 버그 찾기" --agents 5
/xm:agent delegate security "src/auth.ts 리뷰"
/xm:agent broadcast "이 PR 리뷰" --roles "security,perf,logic"

# 자율 행동
/xm:agent research "Redis pub/sub 한계" --budget 5
/xm:agent solve "CI에서만 실패하는 auth 테스트" --agents 3
/xm:agent consensus "JWT vs Session 인증 방식" --agents 4
/xm:agent swarm "테스트 커버리지 80% 달성" --agents 5

# 팀
/xm:agent team create eng --template engineering
/xm:agent team assign eng "결제 시스템 만들기"

# Flow (Workflow 백엔드 — 최대 병렬)
/xm:agent flow "토큰 캡처 경로에 미치는 리팩터링 영향 분석" --agents 6
/xm:agent flow --op review --target HEAD
```

| 레이어 | 커맨드 | 기능 |
|--------|--------|------|
| **Primitives** | fan-out, delegate, broadcast | 직접 에이전트 제어 — 병렬, 전문가, 역할 기반 |
| **Autonomous** | research, solve, consensus, swarm | 목표 기반 — 에이전트가 탐색, 적응, 수렴 |
| **Team** | team create/assign/status | 계층 구조: Team Leader (opus) → Members |
| **Flow** | flow "&lt;목표&gt;" [--op] | 결정론적 **Workflow 도구** 백엔드 — 분해 → topo-batch fan-out (큐잉, 최대 1000 에이전트) → 스키마 강제 병합, 백그라운드 + 재개 |
| **Presets** | 15개 역할 프리셋 | 모든 레이어에 적용되는 역할 |

**핵심 차이**: x-op = 지휘자와 악보 (리더가 모든 단계 제어). x-agent = 재즈 밴드 (에이전트가 서로 듣고 적응).

**자율 행동 옵션**: `--budget N` (최대 라운드), `--depth shallow|deep|exhaustive`, `--focus <hint>`, `--web` (웹 검색 허용).

**Flow vs 프리미티브**: `flow`는 수동 Agent-tool 호출 대신 Workflow 도구로 fan-out을 실행합니다 — 메시지당 한계를 넘어 큐잉하고, JSON 스키마로 병합 출력을 강제하며, 의존성 레벨을 지키는 작업을 백그라운드로 돌립니다. 무인 diverge→merge에 쓰세요. 중간에 사용자 확인이 필요한 x-op 전략을 **대체하지는 않습니다**.

모델 자동 라우팅: `architect` → opus, `executor` → sonnet, `scanner` → haiku. `--model`로 오버라이드.

---

### x-trace

에이전트가 실제로 뭘 했는지 봅니다. 타임라인과 비용을 확인하고 재실행 준비 artifact를 만들 수 있습니다. `replay` 명령은 에이전트를 호출하지 않습니다.

```bash
xm trace list                   # 최근 트레이스 세션: 스킬, 상태, 에이전트 수, 소요 시간
xm trace show <session-id>      # 세션 하나와 기록된 agent_step 전체
/xm:trace cost                  # 에이전트별 토큰/비용 분석
/xm:trace replay <id> --span <span-id>  # 재실행 manifest와 snapshot 준비
/xm:trace diff <id1> <id2>      # 두 실행 비교
```

**활동 원장 (터미널 CLI).** 세션별 trace 외에, x-trace는 도구 전반의 "마지막 활동" 포인터를 `.xm/last.json`에 유지합니다. review / build / panel / op / eval / ship 중 무엇이 마지막으로 어떤 커밋에서 실행됐는지, 그 뒤 `HEAD`가 얼마나 이동했는지 기록합니다. `xm` 디스패처가 상태를 바꾸는 명령마다 자동으로 항목을 남기고, x-review 같은 도구는 명시적으로도 기록합니다.

```bash
xm last                                    # 도구별 마지막 활동 (ref, status, 경과)
xm last review --json                      # 한 도구의 기록을 JSON으로
xm status                                  # 각 도구가 마지막으로 활동한 이후 HEAD 커밋 수
xm trace record review --ref HEAD --status done   # 활동 포인터 기록
xm trace since <ref>                       # <ref> 이후 활동한 도구 + trace 세션
xm trace doctor --rebuild                  # git 정보가 담긴 trace로 last.json 재구성
xm trace drift --window 7d --baseline 28d  # 키별 p50 지연/토큰, 오류율, 심사 품질, 리뷰 정밀도, 추정 비용을
                                           # 최근 창과 그 직전 구간으로 비교; CI에서는 --fail-on-flag
```

커버리지는 best-effort입니다. `xm` 디스패처를 거치거나 명시적 `xm trace record`로 들어온 활동만 기록됩니다. `node …-cli.mjs` 파일을 직접 호출해 실행한 도구나, CLI를 전혀 건드리지 않는 LLM 전용 스킬은 원장에 항목을 남기지 않습니다.

---

### x-memory

세션 간 결정과 패턴을 유지. 시작 시 관련 컨텍스트를 자동 주입.

```bash
/xm:memory save --type decision "캐싱에 Redis — ACID 불필요, 읽기 중심"
/xm:memory save --type failure "Auth 미들웨어 순서 중요 — rate limiter 전에 적용"
/xm:memory list                 # 전체 메모리 목록 (--type, --tag 필터)
/xm:memory show mem-001         # 메모리 상세 보기
/xm:memory recall "auth"        # 과거 결정과 패턴 검색
/xm:memory forget mem-003       # 메모리 삭제
/xm:memory inject               # 관련 메모리를 현재 컨텍스트에 자동 주입
/xm:memory export --format json # JSON 또는 Markdown으로 내보내기
/xm:memory import backup.json   # 메모리 가져오기 (중복 건너뜀)
/xm:memory stats                # 유형별 메모리 통계
```

| 유형 | 용도 | 자동 주입 |
|------|---------|--------------|
| **decision** | 아키텍처/기술 선택과 근거 | 관련 파일 변경 시 |
| **failure** | 과거 실수와 교훈 | 유사 패턴 시 |
| **pattern** | 재사용 가능한 해법 | 매칭 컨텍스트 시 |

---

### x-sync

여러 머신의 `.xm/` 프로젝트 데이터를 중앙 API 서버로 동기화합니다.

#### 서버 배포

**방법 A: Docker (원격 서버 권장)**
```bash
# 원클릭 배포
XM_SYNC_API_KEY=secret docker compose -f x-sync/docker-compose.yml up -d

# 또는 GHCR에서 직접 실행
docker run -d -p 19842:19842 -e XM_SYNC_API_KEY=secret \
  -v x-sync-data:/root/.xm/sync jinwoo/xm:sync:latest
```

**방법 B: 직접 설치**
```bash
# ~/.local/bin/x-sync-server로 설치
curl -fsSL https://raw.githubusercontent.com/x-mesh/xm/main/x-sync/install.sh | bash -s server

# 실행
XM_SYNC_API_KEY=secret x-sync-server --port 19842
```

#### 클라이언트 설정

```bash
# CLI 설치
curl -fsSL https://raw.githubusercontent.com/x-mesh/xm/main/x-sync/install.sh | bash -s client

# 설정
x-sync setup

# 사용
x-sync push       # 현재 프로젝트의 .xm/만 push (cwd 기반)
x-sync pull       # 현재 프로젝트의 데이터만 pull
x-sync push-all   # ~/work 아래 모든 .xm/ 프로젝트 push (--root 로 변경 가능)
x-sync pull-all   # ~/work 아래 모든 .xm/ 프로젝트 pull
x-sync status     # 설정 + 현재 cwd projectId + 마지막 pull/push 상태
x-sync push --if-configured   # sync가 설정되지 않았으면 종료 코드 2 (pull도 지원)
x-sync push --handoff-only    # .xm/build/SESSION-STATE.json만 push, 원격 파일은 지우지 않음
```

`handoff`는 이기종 머신 동기화를 지원합니다. `push`는 canonical
`SESSION-STATE.json`/`HANDOFF.md`를 보내고, `pull`은 `handoff_generation`과
`saved_at` fallback으로 가장 최신의 유효한 handoff를 canonical 로컬 경로에
승격합니다. 일반 `.xm` 충돌 파일은 기존처럼 머신별 namespaced 경로를 사용합니다.

`/xm:handoff`는 세션 상태를 저장한 뒤 sync 서버로 push하고, `/xm:handon`은
복원하기 전에 pull합니다. 그래서 다른 머신에서도 세션을 복원할 수 있습니다.
CLI에서는 `xm build handoff --full --sync`와 `xm build handon --sync`로 같은
동작을 실행하며, 각 명령은 `🔄 sync:` 줄을 하나 출력합니다. sync가 실패해도
handoff는 실패하지 않습니다.

sync 프로젝트 id는 `.xm`의 위치에 따라 정해집니다. `.xm`이 git 루트에 있으면
mem-mesh 프로젝트 id(`.mem-mesh/project-id` 또는 `git config mem-mesh.project-id`)를
사용하므로, 머신마다 폴더 이름이 달라도 같은 프로젝트로 맞춰집니다. 중첩된 `.xm`은
폴더 이름을 사용합니다. `MEM_MESH_PROJECT_ID`는 무시합니다.

Claude Code 안에서도 사용 가능: `/xm:sync push`, `/xm:sync pull`, `/xm:sync setup`

| 기능 | 상세 |
|------|------|
| **Push** | SHA-256 해시 중복 제거, batch POST |
| **Pull** | cursor 기반 증분, 자기 머신 데이터 skip, 최신 handoff 승격 |
| **인증** | API key (`X-Api-Key` 헤더) |
| **저장** | 서버 SQLite WAL |
| **오프라인** | SessionEnd hook이 `.sync-queue/`에 저장, 다음 push 시 drain |
| **머신 ID** | hostname 기반 자동 생성, `~/.xm/sync.json`에 저장 |

---

### x-ship

릴리스 자동화: WIP 커밋을 정리하고, 버전을 올리고, 푸시까지 합니다. xm 마켓플레이스 플러그인은 물론 독립 프로젝트(Node.js, Rust, Python, Go)에서도 동작합니다.

```bash
/xm:ship                # 인터랙티브: 테스트 → 리뷰 → 릴리스
/xm:ship auto           # 스쿼시 + 범프 + 푸시 (게이트 없이)
/xm:ship status         # 마지막 릴리스 이후 커밋 확인
/xm:ship patch          # 명시적 패치 범프
```

| 기능 | 설명 |
|------|------|
| **릴리스 CLI** | 7개 서브커맨드: `detect`, `diff-report`, `squash`, `bump`, `test`, `commit`, `trace` |
| **태그 릴리스** | `release commit --tag v1.2.0 --push` — annotated 태그를 만들고 `--follow-tags`로 함께 푸시. CI가 `push: tags`로 트리거되는 프로젝트는 태그를 푸시해야 릴리스가 성립합니다(브랜치 푸시만으로는 워크플로가 안 돎). 기존 태그는 절대 옮기지 않음 |
| **WIP 스쿼시** | WIP 커밋(`wip:`, `fixup!`, `tmp`)만 스쿼시. atomic한 conventional 커밋은 **보존** — 정리된 히스토리는 공들인 작업의 결과물이고, 푸시 후에는 un-squash가 불가능합니다 |
| **품질 게이트** | 릴리스 전 선택적 테스트 + 리뷰 게이트 |
| **독립 프로젝트 지원** | package.json, Cargo.toml, pyproject.toml, go.mod 자동 감지. 버전 파일이 없으면 git 태그가 곧 버전 |
| **릴리스 메트릭** | 버전, 범프 타입, 테스트/리뷰 결과를 `.xm/traces/`에 기록 |
| **Diff 기반 분석** | 커밋별 diff 리포트로 지능적 스쿼시 그루핑 |
| **릴리스 문서** | 커밋 메시지, `CHANGELOG.md` 항목, 릴리스 노트를 `/xm:write`가 같은 근거로 한 번에 작성 |
| **GitHub 릴리스** | 태그를 푸시한 뒤 `gh release create --verify-tag`로 릴리스를 만듭니다. 이미 GitHub 릴리스를 쓰는 저장소에서만 동작 |

---

### xm:write

`/xm:write`는 현재 코드를 근거로 저장소 README를 진단·작성·개선하고, 변경이 남기는 문서도 작성합니다. 새로 쓰거나 고친 README 문단에서는 상투적이고 반복적인 표현도 덜어냅니다. 사실 주장은 저장소나 세션의 근거와 맞아야 합니다.

```bash
/xm:write readme audit   # README 구성, 첫 실행 경로, 사실 관계 진단
/xm:write readme improve # README를 수정하고 검증 결과 보고
/xm:write readme create  # 저장소 근거로 README 작성
/xm:write pr            # 브랜치 diff로 PR을 작성하고 gh로 올림
/xm:write pr 42         # PR #42 본문을 다시 작성
/xm:write issue "..."   # bug·feature issue를 작성하고 gh로 올림
/xm:write release       # 릴리스 노트 (텍스트만)
/xm:write changelog     # CHANGELOG.md 항목 (텍스트만)
```

`pr`과 `issue`는 최종 제목과 본문을 보여 주고 한 번 확인받은 뒤 `gh`로 올리고, GitHub에 저장된 내용을 다시 읽어 확인합니다. 원격에 아직 없는 브랜치에서 "PR 올려"처럼 새 PR을 직접 요청하면 본문만 보여 주고 확인 없이 올립니다. 이때도 GitHub에 저장된 내용을 다시 읽어 확인합니다. `release`, `changelog`, `commit`은 텍스트만 돌려줍니다. 커밋, 태그, 릴리스는 `/xm:ship`이 맡기 때문입니다.

저장소에 GitHub PR·issue 템플릿이 있으면 그 템플릿을 쓰고, 없으면 조직이나 계정의 기본 템플릿을 씁니다. 둘 다 없을 때만 x-kit 기본 형식을 씁니다.

문서 언어는 채팅 언어가 아니라 저장소의 언어를 따릅니다. 언어를 직접 지정하면 그 언어로 씁니다. 검증 항목에는 이번 세션에서 실행한 명령과 PR의 CI 체크 결과만 적습니다.


### xm:writing-muse

`/xm:writing-muse`는 직접 쓰는 글을 돕는 편집자입니다. 모델은 질문하고, 구조 안을 제안하고, 초안을 처음 읽는 독자로서 읽습니다. 본문은 쓰지 않습니다. 설계 문서, 제안서, 블로그처럼 자기 주장을 담은 글에 쓰고, 모델이 글을 써야 할 때는 `/xm:write`를 씁니다.

```bash
/xm:writing-muse                 # 시작: 무엇을 쓰고 싶은지 말하기
/xm:writing-muse shape           # 직접 쓴 개요를 보고 구조 안 3~4개 제안
/xm:writing-muse read draft.md   # 새 에이전트가 첫 독자로 초안 읽기
/xm:writing-muse trim draft.md   # 얼버무림, 빈 강조어, 예고만 하는 문장 표시
/xm:writing-muse vary "<구절>"    # 고른 구절 하나의 대안 5개
```

첫 독자는 새 에이전트이고, 프롬프트에는 초안과 독자 설명만 넣습니다. 그 독자가 이해한 주장을 글쓴이가 의도한 주장과 나란히 보여 줍니다. 초안 파일은 읽기만 하고 고치지 않으며, 글을 대신 써 달라고 해도 쓰지 않습니다. `/xm:writing-muse` 없이 요청하라고 안내하거나, 직접 쓰도록 독자가 누구인지 묻습니다. 방법은 [The Slop Machine Is a Great Editor](https://felixrieseberg.com/the-slop-machine-is-a-great-editor)를 따랐습니다.

---

### x-humanize

AI 글쓰기 패턴을 감지해 자연스러운 한국어/영어 문체로 재작성. 영어 카탈로그는 Wikipedia "Signs of AI writing" 가이드, 한국어는 실전 LLM 출력에서 관찰된 슬롭 패턴을 SSOT로 정리.

```bash
/xm:humanize audit <텍스트>         # AI 패턴 리포트만 (재작성 없음)
/xm:humanize light <텍스트>         # 최소 편집, 원본 구조 유지
/xm:humanize <텍스트>               # 기본: medium 강도 재작성
/xm:humanize strong <텍스트>        # 문장 전면 재구성, 사실은 보존
/xm:humanize ui <문자열>            # 한국어·영문 UI·CLI 문자열 — 의미 확인 후 형식 정리, JSON 배열 입출력
/xm:humanize ui <화면·파일>         # 코드베이스의 화면 문구 — 전체 문자열 검토, 용어 통일, 반영 전 보고
/xm:humanize ui glossary [경로]      # 앱 문구로 .xm/ui-glossary.json 초안 작성 — 모든 항목 미확정, 승인 후 저장
/xm:humanize voice <파일> <텍스트>  # 샘플 파일 문체에 맞춰 재작성
/xm:humanize --lang ko <텍스트>     # 한국어 출력 강제
```

| 기능 | 설명 |
|------|------|
| **패턴 카탈로그** | 한국어 KO-1 ~ KO-41 + 영어 EN-1 ~ EN-22, 심각도(High/Medium/Low) 표기. 한국어는 번역투, 기계적 병렬, hedging 버릇, 격식체 과잉, 이모지 불릿 등을 커버. |
| **장르 인식 필터** | 6개 장르(column / report / blog / formal / marketing / README) — 해당 장르가 정당하게 사용하는 패턴은 자동 드롭 (예: 공적 문서의 격식체, README의 `1) 2) 3)` 인덱싱, 에세이의 em-dash). 임계값 조정(KO-26 권고형 결말 5→8 in formal, KO-39 따옴표 5→8 in marketing). |
| **변경률 가드레일** | < 30% 진행 · 30–50% 경고 + fact inventory 재검증 · > 50% 강제 중단(출력 거부). 짧은 입력은 절대 카운트(5 / 10) 임계값 적용. |
| **Auto-downshift** | KO-26 (권고형 결말) 5회+ + KO-31 (단문 일변도) 5+ 연속 동시 검출 시 사용자가 `medium`/`strong`을 요청해도 강제 `light`로 다운시프트 — 한 단락이 변경률 예산을 폭증시키는 것을 방지. |
| **Fact inventory** | 고유명사·수치·날짜·인용을 재작성 전에 기록. 누락된 사실은 복원하고, 새 사실은 절대 추가하지 않음. 모호한 주장은 모호하게 유지(임의로 구체화 금지). |
| **Voice calibration** | Voice 샘플이 있으면 장르 룰을 덮어씀 — 사용자의 문장 길이 분포·어휘 수준·전환 습관에 맞춤. "깔끔하지만 영혼 없는" 출력 회피. |
| **분야 용어** | 네트워크·데이터베이스 같은 분야의 용어는 그 분야가 쓰는 형태로 둡니다. window scale을 `창 배율`로 낱말 그대로 옮긴 문구는 고칠 대상이고(S1-11, KO-41), 그 분야가 한국어로 쓰는 용어를 음차한 문구도 마찬가지입니다. `.xm/ui-glossary.json`에 `"$audience": "expert"`를 두면 `ui` 모드가 분야 어휘를 그대로 두고, 용어마다 `avoid`로 쓰지 않을 말을 적을 수 있습니다. |
| **Anti-AI audit pass** | Step 5 필수 — "여전히 AI처럼 들리는 부분이 무엇인가?" 자문 후 1회 재수정. 잔존 em-dash, 사대주의적 도입부, 챗봇 잔재 종결문을 잡음. |

**원칙:** 의미 100% 보존 · span 단위 수술적 수정(처방 없는 finding은 보고 안 함) · 장르 보존(칼럼 ↛ 에세이) · 과윤문 금지(변경률 50% 이상 차단)

---

### x-recall

세션 간 산출물 인덱스. 모든 xm 도구는 결과를 `.xm/`에 저장하는데, `x-recall`은 그 산출물을 세션·도구를 넘나들며 **찾고 읽는** 단일 진입점입니다.

CLI가 `.xm/`를 직접 읽으므로 도구 중립적입니다 — 같은 repo의 이후 **Codex**나 **Cursor** 세션이 평범한 bash로 `xm recall …`을 실행해 Claude 세션의 산출물을 이어받습니다.

```bash
xm recall list --type review --since 7d   # 최신순 조회
xm recall list --repo headroom --type plan # 등록된 다른 저장소 조회
xm recall show review --last              # 최근 코드 리뷰 읽기
xm recall search "sql injection"          # 전문 + 메타데이터 검색
xm recall handoff-md                      # 상세 도구중립 .xm/build/HANDOFF.summary.md 생성
```

산출물 타입: `review op plan eval probe humble solver research prd handoff`. 호스트 변종 사본은 하나의 정본으로 중복 제거됩니다. handoff는 `.xm/build/SESSION-STATE.json`을 atomic canonical state로 저장하고, `.xm/build/HANDOFF.md`는 이를 가리키는 안정적인 tool-neutral pointer로 생성합니다. 상세 평문 Markdown 요약이 필요하면 handoff skill 없이 `xm recall handoff-md`를 실행해 `.xm/build/HANDOFF.summary.md`를 생성합니다.

---

### x-panel

크로스 모델 리뷰 패널. 여러 모델 CLI(claude/codex/agy/cursor)를 같은 타깃에 돌려 **합의**(N/M 동의 — 신뢰도)와 **다양성**(한 모델만 잡은 것)을 분리한 verdict를 종합합니다. 기본은 1라운드(독립 실행, 상호 반박 없음)이고, `--rounds 2`를 주면 적대적 모드로 전환해 각 모델이 서로의 finding을 반박한 뒤 최종 verdict를 냅니다. 오케스트레이터가 도구 중립 CLI라 리더가 고정 모델이 아닙니다.

```bash
/xm:panel                        # 인터랙티브(Claude Code 스킬): 모델 선택 후 리뷰
xm panel                         # CLI: 현재 git diff를 기본 모델로 리뷰
xm panel ./file --full           # 설치된 모든 모델 CLI
xm panel --models codex:gpt-5.2,cursor:gpt-5.3-codex,claude:opus
xm panel --models kiro:glm-4.6:high,codex:gpt-5.2:xhigh   # 모델별 추론 강도 — name:model:effort
xm panel models                  # 인터랙티브 모델 피커(provider → model); `<vendor>` = 해당 벤더 라이브 카탈로그; `--all`은 전체 덤프
xm panel --stream                # 라이브: 모델별 토큰·비용·스트리밍 텍스트
xm panel --rounds 2              # 2라운드: round-2 반박 추가 (기본 1라운드: 독립 합의만, 반박 없음)
xm panel setup --models codex,agy --global   # 기본값 저장
xm panel doctor                  # 준비상태: 각 provider 설치+인증 확인 (모델 호출 없음)
xm panel preflight               # 라이브 점검: 설정된 각 모델(cursor:kimi, kiro:glm…)에 실호출 전 확인
xm panel watch --lines 4            # 라이브 보드 alias: 에이전트별 상태 + 해석된 출력 tail
xm panel status --watch --lines 4   # 동일한 long form
                                    # (findings/verdicts를 줄 단위 요약, 프롬프트 에코 숨김)
xm panel gate <run> [--policy '{…}']  # run의 verdict를 머지 게이트 EXIT CODE로(0 통과 / 1 차단 / 2 에러) — CI용
xm panel stats [--roi]              # 벤더별 생존율·잡은 이슈·(실측 비용 있으면) catch당 $ 를 전체 run에 걸쳐 집계
xm panel review <target> --grounded # 리포를 읽을 수 있는 라운드2 refuter(현재 codex)가 인용 파일을 직접 열어 검증
xm panel followup <run>             # 디베이트 라운드: 각 저자 세션을 resume해 반박당한 finding을 HOLD/CONCEDE/REVISE
xm panel status <run> --logs        # RAW 이벤트 로그(events.jsonl) 스트리밍: 마지막 N줄(--lines, 기본 200),
                                    # 또는 --watch로 tail -f. 해석된 보드와 달리 아무것도 요약하지 않음
```

`--models name:model[:effort]`로 모델별 선택. 선택적 `:effort`는 모델별 추론 강도 — codex `minimal|low|medium|high|xhigh`(→ `model_reasoning_effort`), kiro `low|medium|high|xhigh|max`(→ `--effort`); 벤더마다 레벨 집합이 다르고, 알 수 없는 레벨은 경고 후 무시(run은 막지 않음). 인자 없는 `xm panel models`는 provider→model 2단계 피커(`--json`으로 구조화; 라이브 카탈로그 벤더 agy/cursor/kiro vs 고정 ID claude/codex). named `presets`, 병렬 호출, 결과는 `.xm/panel/`에 저장(`xm recall`로 조회). 벤더마다 못 보는 지점이 다릅니다. 하나가 아니라 여럿에게 묻는 이유가 그것입니다.

패널은 provider가 사용량을 노출할 때 실측치를 캡처합니다. Claude는 기본적으로 `--output-format stream-json`, codex는 `exec --json` 이벤트 스트림, kiro는 stderr의 credits를 사용합니다. 다른 provider의 run에는 사용량이 없을 수 있으며, 빈 값을 비용 0으로 해석하면 안 됩니다. 완료된 run마다 모델별 행을 **disagreement ledger**(`.xm/panel/history.jsonl`)에 append하고, `xm panel stats [--roi]`가 이를 벤더별 생존율(confirmed/raised)과 catch당 비용으로 집계 — stateless API council이 쌓을 수 없는 per-repo 데이터 해자입니다. Claude는 기본적으로 분석·도구 실행·응답 작성 이벤트를 watch에 표시합니다. 완료된 모델은 `완료 · 소요 시간`으로 표시하며, `--no-stream`으로 최종 결과 모드를 선택할 수 있습니다. `--stream`은 cursor에도 토큰 단위 라이브 텍스트를 더합니다(`--partial`, 기본 on, 초대형 타깃에선 자동 off). 모델이 JSON 계약 대신 구조화된 마크다운 리뷰를 내면(agy/Gemini가 간헐적으로 그럼) 패널이 `### [severity] file:line — title` + Why/Fix 형태에서 findings를 건져내 "no JSON"으로 버리지 않습니다. 아예 쓸 만한 답이 없으면 CLI stderr의 실제 이유를 노출합니다. timeout은 타깃 크기에 따라 자동 상향(`--timeout`으로 고정). kiro는 MCP 없는 자동 프로비저닝 agent(`~/.kiro/agents/xm-panel-review.json`)로 띄웁니다 — kiro가 전역 `mcp.json`을 로드하면 top-level `oneOf`/`allOf`/`anyOf` 스키마를 가진 MCP tool 하나 때문에 Bedrock이 요청 전체를 거부하기 때문입니다. 직접 만든 agent를 쓰려면 `panel.kiro_agent`로 지정하세요.

두 개의 adversarial 애드온이 의견을 검증된 사실로 바꿉니다. **`--grounded`**는 리포를 실제로 읽을 수 있는 라운드2 refuter(현재 codex — repo cwd에서 `exec --sandbox read-only`)가 인용된 파일을 직접 열어 실제 코드와 대조해 finding을 검증하고 verdict에 `{checked, observed}`를 태깅하게 합니다. 텍스트만 보는 벤더에는 절대 요청하지 않습니다(파일을 못 읽는 벤더에게 "열어보라"고 하면 `checked:true`를 지어낼 뿐입니다). **`xm panel followup <run>`**은 디베이트 라운드를 돌립니다 — 각 저자의 세션을 resume해 반박당한 finding을 `HOLD` / `CONCEDE` / `REVISE`하게 합니다. *held*(두 모델이 서로 굽히지 않음)는 사람이 판단해야 할 진짜 불일치, *conceded*는 해소된 것입니다. additive(`followup-N.json`, verdict.json은 건드리지 않음)이며 리뷰가 `--session-reuse`(claude/codex)로 돌아갔어야 합니다.

`xm panel cross`는 이 엔진을 재사용 가능한 primitive로 노출합니다 — N개 벤더에 한 프롬프트, 각 벤더의 원시 출력 반환 — 이것이 x-agent·x-solver·x-build·x-op·x-review·x-eval의 opt-in `--cross-vendor` 모드를 떠받칩니다. [크로스-벤더 검증](#크로스-벤더-검증) 참조.

---

### x-wt

세션 worktree. **현재 세션 전체**를 `develop`에서 갈라진 git-kit worktree에서 돌리고, 작업을 PR로 올린 뒤 PR이 병합되면 worktree를 지웁니다. `/xm:build run --worktrees`(task마다 worktree 하나, gate 포함)와 달리 `/xm:wt`는 task DAG 없는 얇은 래퍼이고 게이트도 없습니다.

```
/xm:wt start fix/x  # git-kit refresh → develop에서 worktree 생성 → 세션을 그 안으로 전환
/xm:wt pr           # 검증 → xm:write pr --base develop (push + PR), 리뷰 반영을 위해 worktree 유지
/xm:wt land         # PR 병합 확인 → develop 갱신 → worktree와 브랜치 삭제
/xm:wt status       # 세션 위치, 부모 브랜치, PR 상태
```

`git-kit worktree acquire <branch> --from develop`이 `~/.gk/worktree/<project>/<branch>`에 worktree를 만들고, `develop`을 `branch.<name>.gk-parent`로 기록합니다. 하네스의 `EnterWorktree(path)`/`ExitWorktree`는 세션 cwd만 옮깁니다. `git-kit refresh`는 `main`과 `develop`을 각자의 원격으로 fast-forward할 뿐, `main`을 `develop`으로 옮기지 않습니다. PR이 없는 브랜치라면 `land`가 `git-kit worktree finish`로 부모에 로컬 머지하고 push하지 않습니다. 원격 브랜치는 물어본 뒤에만 지웁니다. worktree를 지우기 전에는 worktree의 `.xm/`(리뷰 실행 결과, triage, `later` 항목)을 메인 checkout의 `.xm/archive/wt/<branch>`로 옮깁니다.

---

### x-remote

원격 Linux 호스트에서 오래 도는 세션을 term-mesh 없이 Discord로 지켜보고 조종합니다. x-remote가 호스트에 managed Claude 또는 Codex 세션을 띄우고, 무슨 일이 벌어지는지 Discord 채널로 흘려보내고, 거기서 넣은 steer / interrupt / decision 입력을 다시 세션으로 전달합니다.

```bash
xm remote setup            # 인터랙티브 설정 위저드
xm remote doctor           # 설정과 런타임 점검
xm remote start            # gateway + host 동시 기동
```

요구사항, 질문, phase gate, 리뷰 결정은 원문 그대로 전달됩니다. 요약본이 아니라 실제 프롬프트에 답하게 하려는 것입니다. 비밀번호·토큰 같은 민감 입력은 Discord에 노출하지도 받지도 않고 `local input required`로 표시되어 호스트에 남습니다. x-remote는 자기가 띄운 세션만 제어하며, 기존 tmux나 shell 프로세스를 가져오지 않습니다.

> PoC의 agent command 권한은 고정된 full-access입니다 (Claude는 `--dangerously-skip-permissions`, Codex는 `approvalPolicy=never` + `sandbox=danger-full-access`). 개별 shell command를 Discord 승인 대상으로 만들지 않습니다. 그래도 괜찮은 호스트에서만 쓰세요.

---

### 프로젝트 간 핸드오프 — toss / inbox

프로젝트 A에서 찾은 재현 사례가 실제로는 프로젝트 B의 문제인 경우가 많습니다. `/xm:toss`는 세션이나 디렉토리를 바꾸지 않고 B에 리포트를 넣고, `/xm:inbox`는 받는 쪽입니다.

```
/xm:toss git-kit "worktree add가 gitignore된 상태를 빠뜨림"   # 등록된 다른 프로젝트로 리포트 전송
/xm:inbox                                                     # 다른 프로젝트가 보낸 항목 확인
```

toss는 재현 명령과 **실제 출력**(시크릿 마스킹, 뒷부분만 보존), 그리고 구체적인 수정 방향을 함께 담습니다 — 재현 없는 "조심하세요" 수준의 리포트는 거부합니다. 보내는 쪽은 자기 `.xm/outbox/<id>.json`에 기록을 남기고 대상의 `.xm/`은 절대 건드리지 않습니다. 대상 mem-mesh 공간으로의 전달은 스킬 자신의 MCP 호출로 이루어지며, 반환된 id는 `xm inbox record`로 되돌려 기록합니다. 이 분리가 중요한 이유는 CLI에 MCP 세션이 없기 때문입니다 — 원장에 남지 않은 id는 대화가 끝나는 순간 사라집니다.

스킬은 리포트 본문을 먼저 저장하고, 그다음에 전달 pin을 만듭니다. pin 끝에는 본문의 memory id가 붙어 있어서, 받는 쪽은 검색하지 않고 그 id로 본문을 바로 가져옵니다. mem-mesh 기본 검색은 본문 없이 요약만 돌려주고, toss id를 언급한 다른 memory가 본문보다 앞 순위에 올 수 있기 때문입니다. 받는 쪽은 보내는 쪽의 outbox를 읽지 않으므로, 같은 mem-mesh 서버를 쓰기만 하면 두 쪽이 서로 다른 머신에 있어도 됩니다.

대상 프로젝트가 보내는 머신에 체크아웃되어 있지 않다면 `--remote`로 그 프로젝트의 mem-mesh 프로젝트 id를 지정합니다. 스킬은 먼저 그 mem-mesh 공간에 memory가 하나 이상 있는지 확인합니다.

`/xm:relay`는 현재 실행 중인 로컬 Claude·Codex·AGY 세션만 provider별로 보여 줍니다. 목록 맨 위에는 이 세션의 주소(provider와 전체 UUID)를 먼저 보여 줍니다. `--provider cursor`는 최근 7일 안에 쓴 Cursor Agent 채팅을 보여 주며, 여기로 보내면 읽기 전용 `cursor-agent` 턴을 한 번 실행해 그 답을 답장으로 돌려줍니다. 저장된 대화나 종료된 세션은 목록에 넣지 않습니다. Codex는 실제로 실행 중인 CLI 프로세스를 확인합니다. CLI가 UUID별 파일을 직접 열고 있거나, 같은 디렉터리에서 실행 중인 CLI를 대신해 공유 daemon이 열고 있어야 합니다. 실행 중인 CLI가 없는 daemon thread는 제외합니다. 한 provider의 목록은 `/xm:relay sessions --provider claude|codex|agy`로 확인합니다. 짧은 메시지는 `send`, 작업 요약은 `handoff`로 보냅니다. Claude Code에서는 `/relay-chat`으로 relay로 주고받는 세션별 대화창을 엽니다. 이 대화창은 플러그인 mod를 불러오는 Claude Code 버전에서만 보이고, 그 밖의 버전에서도 xm의 나머지 기능은 그대로 동작합니다. 메시지가 오면 toast와 입력창 위 띠에 내용 앞부분이 보이고, 띠는 대화창을 열 때까지 남습니다. 상태 줄에는 읽지 않은 메시지를 보낸 상대와 상대별 건수가 나옵니다. 한 Claude 세션이 이름과 소켓처럼 여러 주소로 보낸 메시지는 대화 하나에 모입니다. 대화창 맨 위 줄에는 다른 세션의 상대 목록에 보이는 이 세션의 이름과 세션 id 앞 8자리가 나옵니다. 같은 Claude 대화를 여러 터미널에서 열면 relay가 보낼 프로세스를 고를 수 없으므로, 대화창은 그 대화를 한 번만 보여 주고 전송 불가로 표시합니다. `/relay-chat <상대> <메시지>`는 입력한 메시지를 그대로 보냅니다. 상대 이름 뒤에 조사를 붙여도 됩니다(`/relay-chat reviewer-33에게 …`). `/relay-ctx <상대> [요청]`과 대화창의 `맥락 공유`는 이 세션의 맥락을 상대에게 보냅니다. 이 세션의 모델이 목표, 현재 상태, 근거, 남은 질문을 담은 브리핑을 써서 `xm relay send` 한 번으로 보냅니다. 요청을 붙이면 브리핑 끝에 요청을 적고 답장을 요청합니다. 대화창에서는 입력란에 써 둔 글이 요청이 됩니다. `페어 지정`은 Claude나 Codex 세션을 이 프로젝트의 리뷰어로 정합니다. 대화창이 아직 리뷰하지 않은 커밋을 모아 보여 주고, `리뷰 요청`은 그 커밋들을 `xm:review diff` 요청 하나로 페어에게 보냅니다. `자동 리뷰` 옵션을 켜면 턴이 끝날 때 가벼운 검토 요청을 보내되, 쿨다운마다 한 번, diff 크기 상한 아래에서만 보냅니다(`/config`의 `xm.relayChatAutoReviewCooldownMinutes`, `xm.relayChatAutoReviewMaxLines`). 그 답장은 `모델에게 전달`을 누를 때까지 대화창에만 남습니다.

macOS와 Linux에서 셸 adapter는 Claude의 비공개 로컬 inbox에 메시지를 제출하고, Codex 메시지는 공유 daemon의 queue에 넣습니다. 어느 쪽도 상대가 읽었다는 보장은 아닙니다. Windows named pipe는 지원하지 않습니다.

```sh
xm relay sessions --provider claude
xm relay send --provider claude --session <recipient-uuid> --message-file <path>
xm relay chat [--project <id>]
```

`xm relay chat`은 현재 터미널에서 메시지를 보낼 대상을 선택합니다. ↑↓로 실행 중인 세션을 고르고 Enter로 확정한 다음 메시지·명령을 입력합니다. `r`은 목록 갱신, `q`는 종료, 입력 중 `/back`은 대상 변경, `/quit`은 종료입니다. tmux나 상대 CLI 화면을 열지 않습니다. `/xm:relay ...`는 수신 에이전트에 명령 수행 요청으로 전달하며 TUI slash command를 직접 실행하지 않습니다. `chat --message-file <path>`는 대상 선택 후 파일을 한 번 전송하고 종료합니다.

발신 UUID를 확인할 수 있으면 메시지에 provider·전체 UUID·확인된 작업 경로·수신 주소·답장 명령 예시를 포함합니다. Codex는 `CODEX_THREAD_ID`를 자동으로 사용합니다. Claude 발신자는 현재 세션의 정확한 UUID를 지정합니다.

```sh
xm relay send --provider codex --thread <recipient-uuid> --from-provider claude --from-session <current-uuid> --message-file <path>
```

AGY는 실행 프로세스와 로컬 메타데이터를 확인한 뒤 `agentapi send-message`로 전송합니다. 실행 중인 backend의 `ANTIGRAVITY_LS_ADDRESS`와 정상 인증 환경이 필요합니다. backend context가 없는 호출자는 해당 세션을 전송 불가로 표시합니다. AGY 프로세스를 시작하거나 대화를 재개해 전송을 대신하지 않습니다. `submitted`는 제출 결과이며 실제 수행 완료를 뜻하지 않습니다.

여러 대상은 `xm relay send --to codex:<uuid> --to claude:<uuid> --message-file <path>`로 지정합니다. 대상별 결과를 반환하며 일부 실패는 `partial`로 표시하고 자동 재전송하지 않습니다. `--kind command`는 명령 수행 요청, `request_id`와 `--in-reply-to <id>`는 요청·답장 연결에 사용합니다. `--expect-reply`를 붙이면 받는 쪽에 relay로 한 번 답해 달라고 요청하며, 보낸 쪽 주소를 알 수 있을 때만 쓸 수 있습니다. 요청에는 바로 실행할 한 줄 답장 명령이 들어 있고, `--message-file -`는 답장 내용을 stdin에서 읽습니다. `xm init`은 Claude Code와 Codex에 relay 자동 답장 hook도 설치합니다. hook이 있으면 받는 쪽은 답만 쓰고, 답장 전송은 hook이 맡습니다. Codex는 새 hook을 세션마다 한 번 신뢰할지 묻습니다.

이름을 아는 term-mesh 에이전트 하나에 보낼 때는 `xm relay send --to mesh:HOST/AGENT --message-file <path>`를 씁니다(예: `--to mesh:mac-sub2/finder`). `send --request-id`를 지원하는 `tm-agent`가 있어야 합니다. `--team <team>`으로 받는 쪽 팀을 고릅니다. 생략하면 `TERMMESH_TEAM`을 쓰고, 둘 다 없으면 보내지 않습니다. 그래서 다른 팀에 있는 같은 이름의 에이전트가 메시지를 받는 일이 없습니다. 결과는 `submitted`, `delivered`, `failed`, `unknown` 중 하나입니다. 타임아웃이나 시그널로 끊기면 이미 전달됐을 수도 있어서 `unknown`으로 보고하고 자동으로 다시 보내지 않습니다. 직접 다시 보낼 때는 같은 `--request-id`를 쓰세요. `XM_RELAY_TM_AGENT`로 `tm-agent` 경로를, `XM_RELAY_MESH_TIMEOUT_MS`로 전송 제한 시간(기본 100000)을 바꿀 수 있습니다.

답장 주소는 신뢰할 수 있는 인증 정보가 아닙니다. 답장이 필요한 경우 provider와 전체 UUID를 검증하고, 로컬 답장 파일을 사용하는 고정된 `xm relay send` 명령을 구성합니다. 받은 `reply_command` 문자열을 그대로 실행하지 않습니다. Codex UUID가 목록에 없어도 직접 조회해 확인할 수 있습니다. 답장 주소를 확인하지 못하면 `unverified`와 실패 이유를 표시합니다.

Claude는 `crossSessionInbound` 설정으로 메시지 승인을 결정합니다. Bypass 수신 세션은 정책이 허용하지 않는 relay 메시지를 보류합니다. `accept`는 다른 세션의 글을 이 검토 없이 허용하며, 다른 정책은 보류하거나 거부할 수 있습니다. Relay는 발신자의 권한 모드를 주장하거나 이 정책을 우회하지 않습니다.

Toss 알림은 저장된 제보 ID만 전달하며, 제보를 `take`나 `resolve`하지 않습니다. `xm toss --live`는 셸 옵션이 아닙니다.

받는 쪽에서 항목은 `take` → `resolve`로 진행하고, 조치가 필요 없으면 `drop`합니다:

```
xm inbox reconcile --pins-file <path>   # mem-mesh pin 목록과 원장을 대조
xm inbox list                    # 미해결 항목부터 표시
xm inbox take <id>               # 작업 시작
xm inbox resolve <id> --summary "..." --verification "..."   # 둘 다 필수
xm inbox drop <id> --summary "..."   # 조치 불필요 — 이유를 남김
xm inbox dedupe                  # 보관된 항목이 되살아난 사본 표시, --yes로 삭제
xm inbox receipt status <id>     # 보낸 쪽이 실제로 수신했는지 확인
```

받는 쪽은 mem-mesh만 읽으므로, mem-mesh에 전달되지 않은 toss는 받는 쪽에 보이지 않습니다. 보내는 쪽에서는 등록된 프로젝트 전체에서 아직 전달되지 않은 항목을 확인할 수 있습니다:

```
xm inbox pending --all --json    # pin이나 memory id가 기록되지 않은 outbox 항목
```

각 항목에는 다음에 할 MCP 호출 하나가 들어 있습니다. 본문이 빠졌으면 본문을, 그다음에 pin을 보냅니다. Claude Code 새 세션을 열면 다시 보낼 수 있는 항목을 알려 줍니다. 대상을 찾지 못한 항목은 `pending`에만 남고 알리지 않습니다.

머신마다 `.xm/inbox`가 따로 있으므로, `take`, `resolve`, `drop`은 받는 쪽 mem-mesh 공간에 상태 pin도 남깁니다. `/xm:inbox`는 대조하기 전에 `xm inbox state`로 이 pin을 읽습니다. 그래서 다른 머신이 맡은 toss는 `take --force`로만 맡을 수 있고, 다른 머신이 닫은 toss는 맡을 수 없으며, 그 완료된 전달 pin을 다시 만들지 않습니다. 맡기 표시는 권고일 뿐이어서 두 머신이 같은 순간에 맡으면 둘 다 성공합니다.

```
xm inbox sent --all              # 이 머신에서 보낸 toss 전체, 전달 여부 포함
xm inbox remote-status <toss-id> --pins-file <path>   # 어느 머신에서든 보는 발신 측 상태
```

`remote-status`는 대상 공간에서 toss id 태그가 붙은 pin을 읽으므로 outbox가 필요 없습니다. toss를 보낸 프로젝트에서 실행하면 전달 pin과 받는 쪽 상태를 outbox에 기록하고, 이후 `xm inbox pending`은 그 toss를 미전달로 알리지 않습니다. 기록된 상태는 전달됐다는 증거일 뿐이며, toss를 닫는 것은 receipt입니다. 이 태그가 생기기 전에 전달된 toss는 `unknown`으로 나옵니다. `/xm:toss`는 mem-mesh에 같은 항목이 이미 있는지 먼저 확인하고, 없는 것만 다시 보낸 뒤 outbox가 있는 프로젝트 디렉터리에서 id를 기록합니다.

`take`는 항목을 집어들었다는 표시일 뿐이고, 닫는 것은 `resolve`입니다 — `--summary`와 `--verification` 없이는 전이를 거부합니다. receipt는 보낸 쪽이 보는 유일한 것이라, 근거 없이 "resolved"라고 주장하는 receipt는 존재하지 않을 수도 있는 수정에 대고 리포트를 닫아버립니다. `--verification`에는 요약을 되풀이하지 말고 실제로 돌린 검사를 적습니다. resolve는 보낸 쪽에 receipt를 보내는 동시에 배달 pin을 닫는 `pin_complete` 호출을 반환합니다 — 이를 건너뛰면 이후 모든 세션 시작에서 이미 닫힌 리포트가 계속 알림으로 뜹니다. receipt 전달이 실패하면 성공한 척하지 않고 `xm inbox receipt retry <id>`로 재전송합니다.

`reconcile`은 `list`보다 먼저 실행합니다. 이 CLI는 네트워크를 호출하지 않으므로 본문이 디스크에 올라오기 전에는 배달의 존재 자체를 알 수 없습니다 — 로컬 파일이 끝내 안 만들어졌거나 유실된 pin은 다른 모든 읽기 경로에서 보이지 않습니다. 스킬이 받은 `pin_list` 결과를 넘기면 양방향을 id로 대조해 `materialize`(살아 있는 pin, 로컬 항목 없음), `renotify`(미종결 항목, 죽은 pin), `unmappable`(toss id 이전 포맷 pin — 추측하지 말고 재전달 요청)로 분류합니다. pin 목록이 잘렸다면 `--partial`을 붙여 "목록에 없음"을 "pin이 죽었다"로 읽지 않게 합니다.

---

## 품질 & 학습 파이프라인

한 플러그인의 사고 원칙은 다음 플러그인의 입력이 됩니다. 리뷰에서 잡힌 것은 다음 계획의 제약이 되고, solve에서 막힌 것은 humble 레슨이 됩니다.

**예시: 결제 API 만들기**
1. `x-probe`가 요청한 결제 흐름의 전제와 필요성을 검토합니다.
2. `x-plan`이 저장소를 조사하고 실행 가능한 PlanEnvelope 하나를 만듭니다.
3. `x-build`가 승인된 계획을 native agent로 실행합니다. plan이 `execution.lanes`를 설정하면 worktree에서 병렬로, 그 밖에는 순차 실행을 기본으로 합니다.
4. 확인된 위험을 직접 관측하는 검증만 실행하고, diff 위험이 있을 때 `x-review`를 사용합니다.
5. 실패하면 `x-solver`가 정상 baseline부터 진단하고 `x-humble`이 재사용할 레슨을 저장합니다.

<details>
<summary>전체 파이프라인 다이어그램</summary>

```
x-probe → 전제 검증
     ↓
x-plan → 저장소 근거 + PlanEnvelope
     ↓
x-build → native 실행 (lane 병렬 또는 순차 기본)
     ↓
명시된 위험에 맞는 test/lint/build/review 선택
     ↓
x-solver / x-humble → 진단과 재사용 레슨
```

| 컴포넌트 | 메커니즘 |
|-----------|-----------|
| **자체 채점** | 모든 x-op 전략이 평가 기준 대비 자동 채점 |
| **--verify 루프** | 심사 패널 (편향 인식) → 실패 → 피드백 → 재실행 (최대 2회) |
| **단일 planner** | x-plan이 저장소 조사, 읽기 쉬운 계획, PlanEnvelope 검증과 `.xm/plan` 저장을 소유 |
| **Lean 실행** | x-build가 native로 실행하며 기본 경로에서는 phase/task/gate 상태를 만들지 않음 |
| **위험 기반 검증** | test/lint/build/review를 고정 checklist로 쓰지 않고 변경이 만들 수 있는 실패에 따라 선택 |
| **Legacy 호환** | `xm build legacy-plan`과 lifecycle 명령은 명시적 opt-in으로 유지 |
| **도메인 평가 기준** | 5가지 프리셋 (api-design, frontend, data-pipeline, security, architecture) |
| **편향 점검 심사** | x-humble 레슨 (확인 3회+)이 심사 컨텍스트에 반영 |
| **x-eval diff** | 스킬 변경 사항 + 품질 델타 측정 |

</details>

---

## 벤치마크

선택한 플러그인 7개의 과거 내부 일관성 측정입니다. `/xm:eval consistency`로 실행합니다.

| 플러그인 | 전략 | 일관성 | 상태 |
|--------|----------|:-----------:|--------|
| x-eval | rubric-scoring | **0.957** | PASS |
| x-humble | retrospective | **0.950** | PASS |
| x-op | debate | **0.930** | PASS |
| x-solver | decompose | **0.917** | PASS |
| x-review | multi-lens review | **0.890** | PASS |
| x-probe | premise-extraction | **0.826** | PASS |
| x-build | legacy planning benchmark | **0.950** | PASS |

**평균: 0.917** | 측정된 7개 legacy/plugin 전략 전부 PASS | 판정 일관성: 100%

x-build 행은 x-plan 단일 planner 전환 이전 측정이며 현재 lean native 실행 workflow의 효용을 측정한 값이 아닙니다.

A/B vs 기본 Claude Code: xm이 기본 F1 (0.857)에 매칭하면서 precision은 더 높음 (1.0 vs 0.75).

전체 데이터: [`benchmarks/`](./benchmarks/SUMMARY.md)

---

## 아키텍처

```
xm/                              마켓플레이스 레포
├── x-plan/                         단일 planning engine + PlanEnvelope
├── x-build/                        Lean native 실행 + legacy lifecycle 호환
├── x-op/                           전략 오케스트레이션 (18가지 전략)
├── x-eval/                         품질 평가 + diff
├── x-humble/                       구조화된 회고
├── x-solver/                       문제 해결 (3가지 전략)
├── x-agent/                        에이전트 기본 도구 & 팀
├── x-probe/                        전제 검증 (만들기 전에 검증)
├── x-review/                       코드 리뷰 오케스트레이터
├── x-trace/                        실행 추적
├── x-memory/                       세션 간 메모리
├── x-sync/                         멀티 머신 .xm/ 동기화 서버
├── xm/                          번들 (전체 스킬) + 공유 설정 + 서버
└── .claude-plugin/marketplace.json  17개 플러그인 + xm 코어 등록
```

<details>
<summary>동작 원리</summary>

```
x-plan → .xm/plan/PlanEnvelope
   ↓
x-build Skill → native agent → 선택 검증
   └─ 명시적 legacy 명령 → .xm/build 상태
```

- **x-plan**: 유일한 planning engine. 읽기 쉬운 계획과 검증된 PlanEnvelope를 `.xm/plan/`에 저장합니다.
- **x-build Skill**: 기본 실행 workflow. native agent, plan이 허용하는 lane 병렬 실행, 구체적 위험에 맞춘 검증을 사용합니다.
- **x-build CLI**: 명시적인 phase/task/worktree 명령을 위한 호환 표면. 해당 명령은 `.xm/build/`에 상태를 저장합니다.
- **영속 서버**: Bun HTTP 서버가 CLI 호출을 캐시하여 반복 응답 가속. 요청별 격리에 AsyncLocalStorage 사용.
- **번들 동기화**: `scripts/sync-bundle.sh`가 standalone ↔ bundle 파일 동기화를 강제.

</details>

---

## 에이전트 카탈로그

xm은 37개 전문가 에이전트를 함께 가지고 다닙니다. 코어 역할군과 도메인 전문가로 나뉘어 있고, 플러그인이 필요한 맥락에 맞춰 자동으로 끌어 씁니다. x-op refine은 주제에 따라 전문가를 주입하고, x-review는 `--specialists`로 직접 호출합니다.

```bash
/xm agents list                        # 37개 전문가 목록
/xm agents match "결제 API 설계"       # 주제에 맞는 에이전트 찾기
/xm agents get security --slim         # 전문가 규칙 보기
```

| 티어 | 에이전트 |
|------|--------|
| **코어** | api-designer, compliance, database, dependency-manager, deslop, developer-experience, devops, docs, frontend, performance, qa, refactor, reviewer, security, sre, tech-lead, ux-reviewer |
| **도메인** | ai-coding-dx, analytics, blockchain, data-pipeline, data-visualization, eks, embedded-iot, event-driven, finops, gamedev, i18n, kubernetes, macos, mlops, mobile, monorepo, oke, prompt-engineer, search, serverless |

카탈로그 위치: `xm/agent-catalog/catalog.json`. 각 에이전트에 전체 규칙 파일과 슬림 버전 (~30줄)이 있습니다.

---

## 설정

`xm config`는 모든 도구(x-build, x-solver, x-op)가 읽는 공유 설정을 관리합니다. 인자 없이 실행하면 인터랙티브 위저드가 열리고, `show` / `get` / `set` / `phase` / `reset` 서브커맨드로 직접 다룰 수도 있습니다. 키·타입·기본 스코프는 단일 레지스트리(`config-schema.mjs`, 65개 키)에 선언되어 있습니다.

```bash
/xm config                                     # 인터랙티브 위저드 (7개 카테고리)
/xm config set agent_max_count 10              # 병렬 에이전트 10개
/xm config set model_profile economy           # 비용 프로필
/xm config get mode                            # 병합된 값 + 출처 tier (stderr)
/xm config show                                # global + local + effective
```

### 인터랙티브 위저드

서브커맨드 없이 `xm config`를 실행하면 7개 카테고리의 메뉴형 위저드가 열립니다:

| # | 카테고리 | 다루는 설정 |
|---|----------|------------|
| 1 | 모델 | `model_profile` · 역할별 `model_overrides` · 페이즈별 모델 (plan / implement / review) · `lang` (`ko`/`en`, 미설정 시 locale 자동 감지) |
| 2 | 예산 | `budget.max_usd` · `budget.window_hours` · 프로젝트별 `budget.projects` |
| 3 | 실행 | `agent_max_count` (1–10) |
| 4 | 게이트 | 페이즈 종료 게이트 5개 (`research/plan/execute/verify/close-exit`) — `auto` / `human-verify` / `quality` / `decision` · `autopilot`(기본값 `true`)은 `human-verify`만 통과시키고 `quality`·`decision`은 건드리지 않음. 모든 확인 게이트를 되살리려면 `autopilot: false`(한 번만 끌 때는 `XMB_AUTOPILOT=0`) (`plan-exit` 기본값이 `decision` — 잘 짜인 계획이 엉뚱한 목표를 향하는 건 사람만 잡을 수 있음) |
| 5 | worktree | 병렬 worktree 키를 3-tier 스코프(build-local > shared > global)로 편집 + `gate_policy` severity 목록 |
| 6 | 기타 | `mode` · `drift.drift_threshold` · `scan_roots` · `pipelines` · `memmesh.mirror` (`false`면 파일 전용 — handoff가 mem-mesh 미러를 아예 만들지 않음) |
| 7 | panel | cross-vendor 프로바이더 — `models` / `judge`는 `xm panel setup`에 위임, `timeout_s` / `model_overrides`는 직접 저장 |

각 항목은 **effective 값과 그 값이 온 tier**를 표시하고, **쓰기 스코프를 선택**할 수 있으며(스키마 기본값 제안), **상위 tier가 쓰기를 가리는 경우 경고**합니다. `set`은 모든 키를 레지스트리로 검증합니다: 미등록 키나 범위를 벗어난 값은 경고를 출력하되 저장은 유지합니다(하위호환). 위저드는 TTY가 필요합니다 — 파이프·리다이렉트 환경에서 서브커맨드 없는 `xm config`는 행 없이 종료하며 `show` / `get` / `set` / `phase` 서브커맨드를 안내합니다.

### 스코프

| 플래그 | 기록 위치 |
|--------|-----------|
| (기본) | `~/.xm/config.json` (global) |
| `--local` | `.xm/config.json` (프로젝트) |
| `--global` | `~/.xm/config.json` (명시적) |

기본값은 스키마를 따릅니다: `budget.*`는 local에 기록되고, `worktree.*`는 자체 3-tier 체인(`.xm/build/config.json` > `.xm/config.json` > `~/.xm/config.json` > 기본값)으로 해석되며, 나머지는 global입니다. `xm config get <key>`는 병합된 effective 값을 출처 tier와 함께 알려줍니다.

### 멀티 벤더 모델

모델 라우팅은 3개의 정규 tier — `haiku` / `sonnet` / `opus` (표시 라벨 *light* / *standard* / *max*) — 로 말합니다. 기본적으로 각 tier는 대응하는 Claude 모델로 매핑되지만, xm은 tier를 다른 벤더의 모델로 라우팅할 수 있습니다. 내장 테이블(cost-engine의 `VENDOR_MODELS`)은 Claude와 Codex를 제공하며, 두 개의 config 키가 그 위에 오버라이드를 얹습니다:

```bash
/xm config set vendor_models.codex.opus "gpt-5.5:high"   # tier → model[:effort]
/xm config set vendor_profiles.codex economy             # 벤더별 프로필 (미설정 → model_profile 상속)
```

`vendor_models`는 `{ vendor: { tier: "model[:effort]" } }` 형식입니다. 선택적 `:effort` 접미사(`minimal`/`low`/`medium`/`high`/`xhigh`)는 저장 시 검증됩니다. 해석 우선순위는 `vendor_models[vendor][tier]` → 내장 테이블 → claude 패스스루입니다. 위저드의 **모델** 카테고리에는 **vendor 모델 매핑** 메뉴가 추가되어, 감지된 harness를 표시하고 effort 접미사를 검증하며 `clear`로 오버라이드를 제거할 수 있습니다.

**Codex 지원.** `xm install --target codex`는 `$xm-op` 같은 검색 가능한 standalone alias와 `$xm:op`로 직접 호출하는 native `xm` Plugin을 만들고, 역할별 에이전트 config(`<.codex>/xm/agents/xm-{planner,executor,reviewer}.config.toml`)와 프로필별 config(`<.codex>/xm-{economy,default,max}.config.toml`)를 생성하며, multi-agent 기능을 게이트하고 `build` Skill에 Codex Orchestration Overlay를 추가합니다. Codex 라우팅의 정본은 x-build JSON의 additive vendor spec입니다: `prd_writer.model_by_vendor.codex`, `research.agents_spec[*].model_by_vendor.codex`, `consensus.agents[*].model_by_vendor.codex`, 그리고 각 Execute 태스크의 `task.model_by_vendor.codex`. Static named-agent config는 exact match일 때만 사용합니다(`planner/plan`, `reviewer/review`, `executor/implement`). 그 외에는 JSON에 들어 있는 exact model과 선택적 `model_reasoning_effort`로 `codex exec`에 fallback합니다. Build-group panel의 bare provider 우선순위는 `explicit provider:model > panel.model_overrides > build reviewer route > provider default`이며, routed fallback은 provider roster를 바꾸지 않습니다. Codex spec이 없거나 malformed면 loud warning 후 Claude tier를 추측하지 않고 provider default를 사용하며, deterministic gate와 human approval gate는 LLM routing 대상이 아니고, `inherit`는 Codex에 리터럴로 전달하지 않습니다. `resume` 시에는 여전히 exec 플래그가 `resume` 서브커맨드보다 앞에 옵니다.

### 비용 효율화

지출은 두 손잡이로 잡습니다. **모델 프로필**은 어떤 역할에 어떤 모델을 쓸지 정하고, **예산 가드**는 한도를 넘어가려는 실행을 멈춥니다.

```bash
/xm config set model_profile economy           # Sonnet 중심, 최대 절약 — 전 역할 고정
/xm config set model_profile default           # 기본값 — 판단 역할은 세션 모델 상속
/xm config set model_profile max               # 품질 최우선 — 판단 상속 + 실행 opus
/xm config set budget '{"max_usd": 5.0}'       # 세션 예산 한도 설정
```

`model_profile`은 **비용 의도**(얼마나 쓸지)를 단일 축으로 표현합니다. 기존 이름 `balanced`, `performance`는 각각 `default`, `max`로 자동 매핑됩니다.

| 프로필 | architect | executor | designer | explorer | writer | 비고 |
|--------|-----------|----------|----------|----------|--------|------|
| economy | sonnet | sonnet | sonnet | haiku | haiku | default 대비 ~70-85% 절감 — inherit 없음 |
| default | inherit | sonnet | sonnet | sonnet | haiku | 판단은 세션 모델 상속, sonnet 실행은 실측 스윗스팟 |
| max | inherit | opus | opus | sonnet | haiku | 판단 상속 + 실행 opus |

**`inherit`는 "사용자가 `/model`로 고른 세션 모델로 실행"을 뜻합니다** — 프로필은 *어디서 아낄지*를, `/model`은 *품질이 무엇을 의미하는지*를 정합니다. inherit는 과금 tier가 아니며 항상 **부재**로 표현됩니다: 판단형 스킬의 frontmatter에 `model:` 필드 없음, Agent 도구 호출에 `model` 파라미터 없음 (리터럴 문자열 `"inherit"` 전달 금지). 판단 역할(architect, reviewer, security, planner, critic, debugger, deep-executor)이 default/max에서 상속되고, economy는 전 역할 고정입니다 — 지출 상한 프로필이 임의로 비싼 세션 모델을 상속할 수는 없으므로 `model_overrides`로도 불가합니다. 비용 예측은 inherit 태스크를 opus 상한 단가로 잡고(과소평가 방지), 완료 시 `tasks update <id> --status completed --resolved-model <haiku|sonnet|opus>`로 실제 모델을 보고합니다.

스크립트 전용 명령(`config show`, `version`, `agents list` 등)은 프로필과 무관하게 항상 haiku로 라우팅됩니다 (`xm/skills/kit/SKILL.md`의 Model Guardrail 참고).

프로필 변경 시 SKILL.md frontmatter의 `model:` 필드와 본문 마커(`<!-- managed-model: <role> -->`)가 `xm/lib/skill-frontmatter-sync.mjs`를 통해 자동으로 재작성됩니다 — 타깃이 `inherit`이면 `model:` 필드와 예시의 `model` 토큰을 아예 **제거**합니다(부재 = 세션 모델). 매핑 테이블: `xm/lib/skill-model-map.json`.

주요 역할만 표시. 전체 매핑(reviewer, security, designer, debugger, writer 포함)은 소스의 `MODEL_PROFILES` 참조.

역할별 오버라이드: `/xm config set model_overrides '{"architect": "opus"}'`로 프로필 위에 개별 설정 가능.

역할을 tier가 아니라 **정확한 벤더 모델**로 고정할 수도 있습니다. `review.models`와 같은 `provider:model[:effort]` 문법에 선택적 `@tier`가 붙습니다:

```bash
/xm config set model_overrides '{
  "planner":  "codex:gpt-5.6-sol:high",
  "executor": "codex:gpt-5.6-luna:xhigh"
}'
```

tier는 아는 모델이면 `VENDOR_MODELS` 역인덱스로 **추론**하고(`codex:gpt-5.6-luna` → `haiku`), 모르는 모델이면 `@tier`가 **필수**입니다(`codex:gpt-6-new:high@sonnet`). tier를 추측하는 경로는 없습니다 — 추론 불가하거나 형식이 깨진 핀은 stderr에 경고하고 프로필 기본값으로 되돌아가며, 반쯤 파싱된 상태로 디스패치되지 않습니다. 핀이 여전히 tier를 들고 다니는 이유는 비용 추정, `opus → sonnet → haiku` 예산 강등 사다리, `model_profile`이 모두 tier를 키로 쓰기 때문입니다. 그래서 `getModelForRole`은 모든 입력에 대해 tier만 반환하고, 정확한 스펙은 벤더별 디스패치 필드(`model_by_vendor`)만 봅니다. tier를 공유하는 *모든* 역할을 함께 바꾸는 `vendor_models`와 달리, 핀은 역할 하나에만 적용됩니다.

예산 가드는 80% 사용 시 경고하고, 100%에서 실행을 차단하며 세션 메트릭으로 추적됩니다. 롤링 지출은 `.xm/metrics.jsonl`에서 설정 가능한 윈도우(`budget.window_hours`, 기본값 24h) 단위로 계산되며, `0`으로 설정하면 윈도우가 꺼지고 평생 지출 캐시(`.xm/spend-cache.json`)를 사용합니다. 프로젝트별 상한은 `budget.projects`로 설정합니다:

```bash
/xm config set budget '{"max_usd": 5.0, "window_hours": 48, "projects": {"my-proj": {"max_usd": 2.0}}}'
```

#### 비용 대비 품질 벤치마크

동일한 코딩 태스크(`rateLimiter` — 슬라이딩 윈도우)를 세 모델로 실행한 결과:

| 기준 | haiku | sonnet | opus |
|------|:-:|:-:|:-:|
| 정확성 | ✅ 동작 | ✅ 동작 | ✅ 동작 |
| 엣지케이스 (0, 음수) | 부분 | ✅ 완전 | ✅ 완전 |
| 엣지케이스 (NaN, Infinity, 소수) | ✗ | ✗ | ✅ isFinite + floor |
| 코드 품질 | 6/10 | 8/10 | 9/10 |
| **예상 비용 (medium 태스크)** | **$0.07** | **$0.81** | **$4.05** |

> **핵심:** haiku는 돌아가는 코드를 줍니다. 다만 엣지케이스는 직접 챙겨야 합니다. sonnet 정도면 대부분의 프로덕션 작업이 끝납니다. opus는 비용을 감수하더라도 견고함이 우선일 때 꺼내 드는 카드입니다. 프로필로 트레이드오프를 고르세요: `economy`(Sonnet 중심), `default`(Opus 중심), `max`(전부 Opus). 워크로드별 추정치는 `/xm:build forecast`로 봅니다.

#### 자동 모델 라우팅

xm은 요청을 처리할 수 있는 가장 저렴한 모델을 자동으로 고릅니다. 단순 조회/표시는 **haiku** (~78% 저렴)로 떨어지고, 판단 작업은 세션 모델로 실행됩니다 — 하향 없음.

| 작업 유형 | 모델 | 예시 |
|----------|-------|------|
| 조회/표시 | **haiku** | `config show`, `version`, `agents list`, `status`, `task list` |
| 인터랙티브 위자드 | **session** (리더) | `config` (인터랙티브), `init`, `setup`, auto-route 확인 |
| 추론/판단 | **session** (inherit — `/model`로 고른 그 모델) | `plan`, `run`, 전략 실행, 코드 리뷰 |

> 원칙: 출력이 스크립트에 의해 결정되면 (LLM 추론이 아니면) haiku를 사용합니다. 모델은 전달자이지 사고자가 아닙니다.

#### 비용 인지 라우팅

선택 체인은 세 단계입니다: `model_overrides → profile → fallback`. 결정마다 상관 ID(`ce-XXXXXXXX`)가 찍히기 때문에, 나중에 결과 메트릭과 거꾸로 맞춰 볼 수 있습니다. 특정 역할을 프로필과 무관하게 고정하고 싶을 때는 `model_overrides`를 쓰세요.

---

## 문제 해결

<details>
<summary>Circuit breaker가 OPEN</summary>

```bash
/xm:build circuit-breaker reset    # 수동 리셋
```

</details>

<details>
<summary>"No steps computed"</summary>

```bash
/xm:build steps compute            # 태스크 실행 순서 계산
```

</details>

<details>
<summary>plan-check에서 에러 표시</summary>

1. 각 에러 메시지 읽기
2. 수정: `/xm:build tasks update <id> --done-criteria "..."` 또는 누락 태스크 추가
3. 재실행: `/xm:build plan-check`

</details>

<details>
<summary>"Cannot run — current phase is Plan"</summary>

```bash
/xm:build phase next               # Execute 페이즈로 진행
/xm:build run                      # 그다음 실행
```

</details>

<details>
<summary>태스크가 RUNNING 상태에서 멈춤</summary>

```bash
/xm:build tasks update <id> --status failed --error-msg "timeout"
/xm:build run                      # 재시도 또는 스킵
```

</details>

<details>
<summary>Claude Code가 <code>Use skill "xm:op"?</code>를 묻거나 xm 스킬을 거부함</summary>

Claude가 `allowed-tools`를 선언한 스킬을 Skill 도구로 시작하면 Claude Code가 승인을 요청합니다. xm 스킬 대부분이 `allowed-tools`를 선언합니다. `/xm <subcommand>`를 입력했을 때와 Claude가 요청에 맞는 xm 스킬을 스스로 골랐을 때 일어납니다. 직접 입력한 `/xm:<name>`은 묻지 않습니다. `/xm:ship`처럼 `allowed-tools`가 없는 스킬도 묻지 않습니다.

- 수동 모드와 `acceptEdits` 모드는 호출할 때마다 승인 창을 띄웁니다.
- `dontAsk` 모드는 호출을 거부합니다. 이 세 모드로 실행한 `claude -p`도 거부합니다.
- auto, plan, `bypassPermissions` 모드는 묻지 않습니다.

모든 xm 스킬에서 승인 창을 없애려면 `~/.claude/settings.json`에 이 규칙을 추가합니다:

```json
{
  "permissions": {
    "allow": ["Skill(xm:*)"]
  }
}
```

스킬이 실행되면 그 턴 동안 Claude Code는 그 스킬의 `allowed-tools`에 적힌 도구를 쓸 때 묻지 않습니다. 그래서 위 규칙은 그 도구들도 함께 승인합니다. `/xm:batch`, `/xm:dashboard`, `/xm:mutate`, `/xm:remote`, `/xm:wt`는 Bash를 적고, `/xm:humanize`는 Write와 Edit를 적습니다. 스킬 하나만 승인하려면 `Skill(xm:op)`처럼 그 이름을 씁니다.

</details>

---

## 기여하기

기여를 환영합니다. [이슈 페이지](https://github.com/x-mesh/xm/issues)에서 열린 작업을 확인하세요.

변경을 올리기 전에 아래 명령을 실행하세요:

```bash
bun run verify
```

PR CI는 [핵심 contract 테스트](./.github/workflows/core-contracts.yml)와 bundle·Skill checksum drift를 확인합니다. `bun run verify`는 로컬 전체 suite입니다.

- [변경 이력 / 릴리스](https://github.com/x-mesh/xm/releases)
- [버그 신고](https://github.com/x-mesh/xm/issues/new)

---

## 요구사항

- Claude Code (Node.js >= 18 번들)
- macOS, Linux, 또는 Windows
- 외부 의존성 없음

## 라이선스

MIT © [x-mesh](https://github.com/x-mesh)
