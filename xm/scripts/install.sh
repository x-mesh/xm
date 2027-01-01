#!/usr/bin/env bash
# xm umbrella installer for Claude Code and Codex CLI.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/x-mesh/xm/main/xm/scripts/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/x-mesh/xm/main/xm/scripts/install.sh | bash -s -- --yes
#   bash xm/scripts/install.sh
#   XM_BIN_DIR=~/bin bash xm/scripts/install.sh

set -euo pipefail

ASSUME_YES=0
ASSUME_NO=0
for arg in "$@"; do
  case "$arg" in
    --yes|-y) ASSUME_YES=1 ;;
    --no|-n)  ASSUME_NO=1 ;;
    --help|-h)
      echo "Usage: install.sh [--yes|--no]"
      echo "  --yes  accept an available update without prompting"
      echo "  --no   decline an available update without prompting"
      exit 0
      ;;
    *) echo "xm install: unknown option '$arg'" >&2; exit 2 ;;
  esac
done
if [ "$ASSUME_YES" = "1" ] && [ "$ASSUME_NO" = "1" ]; then
  echo "xm install: --yes and --no cannot be used together" >&2
  exit 2
fi

BIN_DIR="${XM_BIN_DIR:-$HOME/.local/bin}"
CLAUDE_HOME="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
CLAUDE_PLUGINS_DIR="$CLAUDE_HOME/plugins"
REPO_RAW_URL="${XM_REPO_URL:-https://raw.githubusercontent.com/x-mesh/xm/main}"
REPO_ARCHIVE_URL="${XM_REPO_ARCHIVE_URL:-https://codeload.github.com/x-mesh/xm/tar.gz/refs/heads/main}"
SCRIPT_PATH="${BASH_SOURCE[0]:-}"
SCRIPT_DIR=""
REPO_ROOT=""
TEMP_BUNDLE=""

if [ -n "$SCRIPT_PATH" ] && [ -f "$SCRIPT_PATH" ]; then
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
  if [ -f "$SCRIPT_DIR/../../package.json" ] && [ -f "$SCRIPT_DIR/xm" ]; then
    REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
  fi
fi

info()  { printf '\033[0;34m[xm]\033[0m %s\n' "$1"; }
ok()    { printf '\033[0;32m[xm]\033[0m %s\n' "$1"; }
warn()  { printf '\033[0;33m[xm]\033[0m %s\n' "$1"; }
error() { printf '\033[0;31m[xm]\033[0m %s\n' "$1" >&2; }

cleanup() {
  if [ -n "$TEMP_BUNDLE" ] && [ -d "$TEMP_BUNDLE" ]; then
    rm -rf -- "$TEMP_BUNDLE"
  fi
}
trap cleanup EXIT INT TERM

read_json_version() {
  local path="$1"
  [ -f "$path" ] || return 0
  node -e 'try { const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(j.version||""); } catch {}' "$path" 2>/dev/null
}

installed_version() {
  local version=""
  if [ -f "$CLAUDE_PLUGINS_DIR/installed_plugins.json" ]; then
    version="$(node -e '
      try {
        const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
        const raw=(d.plugins||{})["xm@xm"];
        const entry=Array.isArray(raw)?raw[0]:raw;
        process.stdout.write(entry?.version||"");
      } catch {}
    ' "$CLAUDE_PLUGINS_DIR/installed_plugins.json" 2>/dev/null)"
  fi
  if [ -z "$version" ]; then
    version="$(read_json_version "$HOME/plugins/xm/.codex-plugin/plugin.json")"
    version="${version%%+*}"
  fi
  printf '%s' "$version"
}

marketplace_xm_version() {
  local path="$1"
  [ -f "$path" ] || return 0
  node -e 'try { const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write((j.plugins||[]).find(p=>p.name==="xm")?.version||""); } catch {}' "$path" 2>/dev/null
}

version_is_newer() {
  node -e '
    const parse=(v)=>String(v).split("+",1)[0].split("-",1)[0].split(".").map(Number);
    const a=parse(process.argv[1]), b=parse(process.argv[2]);
    for(let i=0;i<3;i++){ if((b[i]||0)>(a[i]||0)) process.exit(0); if((b[i]||0)<(a[i]||0)) process.exit(1); }
    process.exit(1);
  ' "$1" "$2"
}

confirm_update() {
  local current="$1" latest="$2" answer=""
  if [ "$ASSUME_YES" = "1" ]; then return 0; fi
  if [ "$ASSUME_NO" = "1" ]; then return 1; fi
  if [ -r /dev/tty ] && [ -w /dev/tty ]; then
    printf '[xm] Update available: %s -> %s. Update now? [Y/n] ' "$current" "$latest" > /dev/tty
    IFS= read -r answer < /dev/tty || true
    case "$answer" in
      ""|y|Y|yes|YES|Yes) return 0 ;;
      *) return 1 ;;
    esac
  fi
  error "Update available: $current -> $latest. Re-run with --yes to update or --no to keep the current installation."
  exit 2
}

ensure_bundle() {
  if [ -n "$REPO_ROOT" ] && [ -f "$REPO_ROOT/xm/lib/install/install-cli.mjs" ]; then
    printf '%s' "$REPO_ROOT"
    return 0
  fi

  # Only the cache of the target release qualifies. After a Claude update that
  # did not take effect, the newest cache is still the previous release, and a
  # Codex install from it rewrites nothing while it reports success.
  local cache_cli="$CLAUDE_PLUGINS_DIR/cache/xm/xm/$TARGET_VERSION/lib/install/install-cli.mjs"
  if [ -n "$TARGET_VERSION" ] && [ -f "$cache_cli" ]; then
    cd "$(dirname "$cache_cli")/../.." && pwd
    return 0
  fi

  command -v curl >/dev/null 2>&1 || { error "curl is required to install Codex support"; return 1; }
  command -v tar >/dev/null 2>&1 || { error "tar is required to install Codex support"; return 1; }
  TEMP_BUNDLE="$(mktemp -d "${TMPDIR:-/tmp}/xm-install-XXXXXX")"
  info "Downloading xm bundle for Codex..." >&2
  curl -fsSL "$REPO_ARCHIVE_URL" | tar -xz --strip-components=1 -C "$TEMP_BUNDLE"
  printf '%s' "$TEMP_BUNDLE"
}

# --- Preflight and source metadata ---
command -v node >/dev/null || { error "node not found — install Node.js first"; exit 1; }
command -v bun >/dev/null || warn "bun not found — required for 'xm dashboard'. Install: curl -fsSL https://bun.sh/install | bash"

MARKETPLACE_JSON=""
TARGET_VERSION=""
if [ -n "$REPO_ROOT" ]; then
  MARKETPLACE_JSON="$(<"$REPO_ROOT/.claude-plugin/marketplace.json")"
  TARGET_VERSION="$(read_json_version "$REPO_ROOT/package.json")"
else
  command -v curl >/dev/null 2>&1 || { error "curl is required for a remote install"; exit 1; }
  MARKETPLACE_JSON="$(curl -fsSL "$REPO_RAW_URL/.claude-plugin/marketplace.json" 2>/dev/null || true)"
  TARGET_VERSION="$(printf '%s' "$MARKETPLACE_JSON" | node -e '
    let s=""; process.stdin.on("data",c=>s+=c).on("end",()=>{
      try { const j=JSON.parse(s); process.stdout.write((j.plugins||[]).find(p=>p.name==="xm")?.version||""); } catch {}
    });
  ' 2>/dev/null)"
fi
if [ -z "$TARGET_VERSION" ]; then
  error "Could not determine the xm version to install"
  exit 1
fi

CURRENT_VERSION="$(installed_version)"
if [ -n "$CURRENT_VERSION" ] && version_is_newer "$CURRENT_VERSION" "$TARGET_VERSION"; then
  if ! confirm_update "$CURRENT_VERSION" "$TARGET_VERSION"; then
    ok "Kept xm $CURRENT_VERSION. No files were changed."
    exit 0
  fi
  DO_UPDATE=1
else
  DO_UPDATE=0
  if [ -n "$CURRENT_VERSION" ] && [ "${CURRENT_VERSION%%+*}" != "${TARGET_VERSION%%+*}" ]; then
    warn "Installed xm $CURRENT_VERSION is newer than installer $TARGET_VERSION; no files were changed."
    exit 0
  fi
fi

# --- Install dispatcher ---
mkdir -p "$BIN_DIR"
DEST="$BIN_DIR/xm"
if [ -n "$REPO_ROOT" ]; then
  info "Local install from $REPO_ROOT/xm/scripts/xm"
  cp "$REPO_ROOT/xm/scripts/xm" "$DEST"
else
  info "Downloading dispatcher..."
  curl -fsSL "$REPO_RAW_URL/xm/scripts/xm" -o "$DEST"
fi
chmod +x "$DEST"
ok "Installed dispatcher: $DEST"

if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
  warn "$BIN_DIR is not on PATH."
  warn "Add to your shell profile: export PATH=\"$BIN_DIR:\$PATH\""
fi

# --- Install or update Claude marketplace plugins ---
PLUGINS=""
if [ -n "$MARKETPLACE_JSON" ]; then
  PLUGINS="$(printf '%s' "$MARKETPLACE_JSON" | node -e '
    let s=""; process.stdin.on("data",c=>s+=c).on("end",()=>{
      try { const j=JSON.parse(s); process.stdout.write((j.plugins||[]).map(p=>p.name).join(" ")); } catch {}
    });
  ' 2>/dev/null)"
fi

if command -v claude >/dev/null 2>&1; then
  info "Registering xm marketplace..."
  claude plugin marketplace add x-mesh/xm >/dev/null 2>&1 || true
  if [ "$DO_UPDATE" = "1" ]; then
    info "Updating xm marketplace and installed plugins..."
    if ! MARKET_OUT="$(claude plugin marketplace update xm 2>&1)"; then
      warn "Marketplace refresh failed; continuing with cached metadata."
      [ -z "$MARKET_OUT" ] || warn "  $(printf '%s' "$MARKET_OUT" | tail -1)"
    fi
  else
    info "Installing missing xm plugins via claude CLI..."
  fi

  INSTALLED_REG="$CLAUDE_PLUGINS_DIR/installed_plugins.json"
  # Prefer the marketplace clone refreshed above: its versions are what claude will install.
  CACHED_MARKETPLACE="$CLAUDE_PLUGINS_DIR/marketplaces/xm/.claude-plugin/marketplace.json"
  PLAN_SOURCE="$CACHED_MARKETPLACE"
  if [ ! -f "$PLAN_SOURCE" ]; then
    PLAN_SOURCE=""
  fi

  # claude installs from the clone, so a refresh that exits 0 without moving it
  # leaves every plugin on the old release while the plan below calls it current.
  CLONE_VERSION="$(marketplace_xm_version "$CACHED_MARKETPLACE")"
  if [ "$DO_UPDATE" = "1" ] && [ -n "$CLONE_VERSION" ] && version_is_newer "$CLONE_VERSION" "$TARGET_VERSION"; then
    CLAUDE_INCOMPLETE=1
    error "The xm marketplace clone is still at $CLONE_VERSION, but $TARGET_VERSION is released; claude installs from that clone."
  fi

  # Emit one "action|plugin|from|to" line per plugin. A pipe delimiter is used
  # instead of a tab because bash treats tabs as IFS whitespace and collapses
  # consecutive ones, which silently shifts an empty "from" field.
  # A plugin is skipped only when the registry version matches the marketplace
  # version AND its installPath still exists, so a pruned cache re-installs.
  # The plan covers the UNION of the fetched marketplace and the local clone:
  # the clone supplies the versions claude will actually install, but planning
  # from the clone alone drops any plugin it has not picked up yet (the clone is
  # only refreshed on an update run), which would silently never install it.
  # stderr is deliberately not silenced, and the status is neutralized so that
  # `set -e` cannot abort before the empty-plan fallback below gets to run.
  PLUGIN_PLAN="$(printf '%s' "$MARKETPLACE_JSON" | node -e '
    const fs=require("fs");
    const readJson=(p)=>{ try { return JSON.parse(fs.readFileSync(p,"utf8")); } catch { return null; } };
    const planSource=process.argv[1]||"";
    const regPath=process.argv[2]||"";
    const allowUpdate=process.argv[3]==="1";
    let stdin="";
    process.stdin.on("data",(c)=>stdin+=c).on("end",()=>{
      const listOf=(m)=>(m&&Array.isArray(m.plugins))?m.plugins:[];
      const clone=planSource?readJson(planSource):null;
      const fetched=(()=>{ try { return JSON.parse(stdin); } catch { return null; } })();
      const want=new Map();
      for (const p of listOf(fetched)) if (p&&p.name) want.set(p.name,p.version||"");
      for (const p of listOf(clone)) if (p&&p.name) want.set(p.name,p.version||"");
      const reg=readJson(regPath)||{};
      const entries=reg.plugins||{};
      const out=[];
      for (const [name,wantV] of want) {
        const raw=entries[name+"@xm"];
        const list=Array.isArray(raw)?raw:(raw?[raw]:[]);
        // install.sh only ever acts with `-s user`, so judge the user-scope
        // record; a project/local entry must not mask a stale user install.
        const entry=list.find((e)=>e&&e.scope==="user")||(list.length===1?list[0]:null);
        if (!entry) { out.push(["install",name,"",wantV]); continue; }
        const have=entry.version||"";
        const onDisk=entry.installPath?fs.existsSync(entry.installPath):false;
        if (have&&wantV&&have===wantV&&onDisk) { out.push(["current",name,have,wantV]); continue; }
        if (!onDisk) { out.push(["install",name,have,wantV]); continue; }
        out.push([allowUpdate?"update":"held",name,have,wantV]);
      }
      process.stdout.write(out.map((r)=>r.join("|")).join("\n"));
    });
  ' "$PLAN_SOURCE" "$INSTALLED_REG" "$DO_UPDATE")" || PLUGIN_PLAN=""

  if [ -z "$PLUGIN_PLAN" ]; then
    warn "Could not compare plugin versions; falling back to updating every plugin."
    PLUGIN_PLAN="$(for plugin in $PLUGINS; do printf '%s|%s||\n' "$([ "$DO_UPDATE" = "1" ] && echo update || echo install)" "$plugin"; done)"
  fi

  CURRENT=0
  HELD=0
  CHANGED=0
  PLANNED=0
  # Sequential on purpose: `claude plugin install/update` rewrites the whole
  # installed_plugins.json without a lock, so concurrent calls lose entries.
  while IFS='|' read -r action plugin from to; do
    [ -n "$plugin" ] || continue
    PLANNED=$((PLANNED + 1))
    case "$action" in
      current)
        CURRENT=$((CURRENT + 1))
        ;;
      held)
        # Either version can be empty when a manifest carries no version, and
        # then no gap is known — claiming one available would be a false report.
        if [ -n "$from" ] && [ -n "$to" ]; then
          HELD=$((HELD + 1))
          info "  → $plugin ($from installed, $to available — run 'xm update' to upgrade)"
        else
          info "  → $plugin (already installed; version unknown)"
        fi
        ;;
      update)
        CHANGED=$((CHANGED + 1))
        # Either version is empty when a manifest carries no version, or on the
        # fallback path where no comparison happened; still update (never
        # silently skip), just don't print a dangling arrow or a blank version.
        if [ -n "$to" ] && [ -n "$from" ]; then
          info "  → $plugin ($from → $to)"
        elif [ -n "$from" ]; then
          info "  → $plugin (update from $from)"
        else
          info "  → $plugin (update)"
        fi
        claude plugin update "$plugin@xm" -s user >/dev/null 2>&1 || warn "    update failed: $plugin@xm"
        ;;
      *)
        CHANGED=$((CHANGED + 1))
        info "  → $plugin (install${to:+ $to})"
        claude plugin install "$plugin@xm" -s user >/dev/null 2>&1 || warn "    install failed: $plugin@xm"
        ;;
    esac
  done <<PLAN
$PLUGIN_PLAN
PLAN

  if [ "$CURRENT" -gt 0 ]; then
    info "  $CURRENT plugin(s) already at the marketplace version; skipped."
  fi

  # Zero plan lines means no plugin was named by the fetched marketplace or by the
  # local clone, so the fallback above had nothing to walk either. Nothing was
  # compared or installed, and "already current" below would be a false success.
  if [ "$PLANNED" = "0" ]; then
    CLAUDE_INCOMPLETE=1
    error "No xm plugin list was available from the marketplace or its local clone; no plugin was installed or checked."
  fi

  # `claude plugin update` can exit 0 without moving a plugin, so judge the
  # registry it rewrites rather than its exit status.
  UNREACHED="$(node -e '
    const fs=require("fs");
    let reg={}; try { reg=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); } catch {}
    const out=[];
    for (const line of process.argv[2].split("\n")) {
      const [action,name,,to]=line.split("|");
      if (!name || !to || (action!=="update" && action!=="install")) continue;
      const raw=(reg.plugins||{})[name+"@xm"];
      const list=Array.isArray(raw)?raw:(raw?[raw]:[]);
      const entry=list.find((e)=>e&&e.scope==="user")||(list.length===1?list[0]:null);
      const have=entry?.version||"not installed";
      if (have!==to) out.push(name+" "+have+" (expected "+to+")");
    }
    process.stdout.write(out.join(", "));
  ' "$INSTALLED_REG" "$PLUGIN_PLAN" 2>/dev/null || true)"
  if [ -n "$UNREACHED" ]; then
    CLAUDE_INCOMPLETE=1
    error "Claude plugins did not reach the marketplace version: $UNREACHED"
  fi

  if [ "${CLAUDE_INCOMPLETE:-0}" = "1" ]; then
    error "Claude plugin update is incomplete. Run: claude plugin marketplace update xm   then: xm update"
  elif [ "$CHANGED" = "0" ] && [ "$HELD" = "0" ]; then
    ok "Claude plugins are already current. No restart needed."
  elif [ "$CHANGED" = "0" ]; then
    ok "Claude plugins unchanged; $HELD plugin(s) have a newer version available."
  else
    ok "Claude plugins are ready. Run /reload-plugins in Claude Code to activate them."
  fi
else
  warn "claude CLI not on PATH — skipping Claude plugin install."
fi

# --- Install/repair Linux Codex global integration ---
if command -v codex >/dev/null 2>&1; then
  BUNDLE_ROOT="$(ensure_bundle)"
  case "$BUNDLE_ROOT" in
    "${TMPDIR:-/tmp}"/xm-install-*) TEMP_BUNDLE="$BUNDLE_ROOT" ;;
  esac
  BUNDLE_XM="$BUNDLE_ROOT/xm"
  [ -d "$BUNDLE_XM/lib" ] || BUNDLE_XM="$BUNDLE_ROOT"
  INSTALL_CLI="$BUNDLE_XM/lib/install/install-cli.mjs"
  if [ ! -f "$INSTALL_CLI" ]; then
    error "Codex installer not found in $BUNDLE_ROOT"
    exit 1
  fi
  info "Installing xm for Codex (global)..."
  node "$INSTALL_CLI" --target codex --global --yes --force \
    --skills-dir "$BUNDLE_XM/skills" --lib-dir "$BUNDLE_XM/lib"
  info "Refreshing Codex plugin cache..."
  # The installer adds xm to an existing marketplace file and keeps that file's name.
  CODEX_MARKETPLACE_JSON="$HOME/.agents/plugins/marketplace.json"
  if ! CODEX_MARKETPLACE="$(node -e '
    const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
    if (typeof j.name!=="string" || !j.name) throw new Error("marketplace has no name");
    process.stdout.write(j.name);
  ' "$CODEX_MARKETPLACE_JSON")"; then
    error "Could not read the Codex marketplace name from $CODEX_MARKETPLACE_JSON"
    exit 1
  fi
  if ! codex plugin add "xm@$CODEX_MARKETPLACE"; then
    error "Codex plugin activation failed: codex plugin add xm@$CODEX_MARKETPLACE"
    exit 1
  fi
  codex features enable hooks >/dev/null 2>&1 || warn "Could not enable Codex hooks automatically; run: codex features enable hooks"
  ok "Codex integration installed. Start a new Codex thread to load xm skills."
else
  warn "codex CLI not on PATH — skipping Codex integration."
fi

# --- Verify dispatcher when a backing lib is available ---
if "$DEST" version >/dev/null 2>&1; then
  ok "xm CLI ready. Try: xm help"
else
  warn "Dispatcher installed, but no Claude plugin cache is available yet; Codex skills are still installed independently."
fi

if [ "${CLAUDE_INCOMPLETE:-0}" = "1" ]; then
  exit 1
fi
