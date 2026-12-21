#!/bin/sh
set -eu

# Universal one-command, memory-safe installer for typescript-engineering-guardrails.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/brunoulis/typescript-engineering-guardrails/main/install.sh | sh
#   curl -fsSL ... | sh -s -- --project . --agent claude-code,cursor
#
# Never reads interactively from stdin (safe for `curl ... | sh`).

SKILL_NAME="typescript-engineering-guardrails"
REPO_OWNER="brunoulis"
REPO_NAME="typescript-engineering-guardrails"
DEFAULT_REF="main"
MIN_TOOL_AVAIL_MB=768
MANIFEST_NAME=".install-manifest"

scope="${TS_RAILS_SCOPE:-global}"
project_dir="${TS_RAILS_PROJECT:-.}"
requested_agents="${TS_RAILS_AGENTS:-}"
install_all="${TS_RAILS_ALL:-0}"
use_copy="${TS_RAILS_COPY:-0}"
with_tool="${TS_RAILS_WITH_TOOL:-0}"
ref="${TS_RAILS_REF:-$DEFAULT_REF}"
source_dir="${TS_RAILS_SOURCE:-}"
max_mem_override="${TS_RAILS_MAX_MEM_MB:-}"
force="${TS_RAILS_FORCE:-0}"
dry_run=0
list_agents=0
uninstall=0

tmp_root=""

cleanup() {
  if [ -n "$tmp_root" ] && [ -d "$tmp_root" ]; then
    rm -rf "$tmp_root"
  fi
}
trap cleanup EXIT INT TERM HUP

usage() {
  cat <<'EOF'
Install typescript-engineering-guardrails (universal, memory-safe).

Usage:
  install.sh [options]

Options:
  --global                Install for the current user (default)
  --project [dir]         Install into a project directory (default: .)
  --agent <list>          Comma-separated agents (repeatable).
                          Aliases: codex/antigravity -> agents, hermes-agent -> hermes
  --all                   Install links for all supported harnesses
  --copy                  Copy files into each harness instead of symlinking
  --with-tool             Run `npm ci --ignore-scripts && npm run build` if safe
  --max-memory-mb <MB>    Override detected Node heap budget (>= 64)
  --ref <git-ref>         Branch, tag, or commit to download (default: main)
  --source <dir>          Install from a local directory instead of downloading
  --dry-run               Print planned actions and detected RAM without writing
  --list-agents           Show supported harnesses and target paths
  --uninstall             Remove managed installation and symlinks only
  --force                 Overwrite an unmanaged existing skill directory, or
                          bypass the --with-tool low-RAM guard
  -h, --help              Show this help

Environment overrides:
  TS_RAILS_SCOPE (global|project), TS_RAILS_PROJECT,
  TS_RAILS_AGENTS, TS_RAILS_ALL, TS_RAILS_COPY,
  TS_RAILS_WITH_TOOL, TS_RAILS_REF, TS_RAILS_SOURCE,
  TS_RAILS_MAX_MEM_MB, TS_RAILS_FORCE
EOF
}

resolve_abs() {
  target=$1
  if [ -d "$target" ]; then
    (cd "$target" && pwd -P)
  else
    parent=$(dirname "$target")
    base=$(basename "$target")
    if [ -d "$parent" ]; then
      printf '%s/%s\n' "$(cd "$parent" && pwd -P)" "$base"
    else
      printf '%s\n' "$target"
    fi
  fi
}

normalize_agent() {
  case "$1" in
    agents|codex|antigravity) printf 'agents' ;;
    claude|claude-code) printf 'claude-code' ;;
    cursor) printf 'cursor' ;;
    gemini|gemini-cli) printf 'gemini-cli' ;;
    opencode) printf 'opencode' ;;
    windsurf) printf 'windsurf' ;;
    copilot|github-copilot) printf 'copilot' ;;
    hermes|hermes-agent) printf 'hermes' ;;
    roo|roo-code) printf 'roo' ;;
    cline) printf 'cline' ;;
    *) printf '' ;;
  esac
}

ALL_AGENTS="agents claude-code cursor gemini-cli opencode windsurf copilot hermes roo cline"

agent_target_dir() {
  agent=$1
  sc=$2
  proj=$3
  xdg="${XDG_CONFIG_HOME:-$HOME/.config}"
  hermes_home="${HERMES_HOME:-$HOME/.hermes}"
  if [ "$sc" = "project" ]; then
    case "$agent" in
      agents) printf '%s/.agents/skills/%s' "$proj" "$SKILL_NAME" ;;
      claude-code) printf '%s/.claude/skills/%s' "$proj" "$SKILL_NAME" ;;
      cursor) printf '%s/.cursor/skills/%s' "$proj" "$SKILL_NAME" ;;
      gemini-cli) printf '%s/.gemini/skills/%s' "$proj" "$SKILL_NAME" ;;
      opencode) printf '%s/.opencode/skills/%s' "$proj" "$SKILL_NAME" ;;
      windsurf) printf '%s/.windsurf/skills/%s' "$proj" "$SKILL_NAME" ;;
      copilot) printf '%s/.github/skills/%s' "$proj" "$SKILL_NAME" ;;
      hermes) printf '%s/.hermes/skills/%s' "$proj" "$SKILL_NAME" ;;
      roo) printf '%s/.roo/skills/%s' "$proj" "$SKILL_NAME" ;;
      cline) printf '%s/.cline/skills/%s' "$proj" "$SKILL_NAME" ;;
    esac
  else
    case "$agent" in
      agents) printf '%s/.agents/skills/%s' "$HOME" "$SKILL_NAME" ;;
      claude-code) printf '%s/.claude/skills/%s' "$HOME" "$SKILL_NAME" ;;
      cursor) printf '%s/.cursor/skills/%s' "$HOME" "$SKILL_NAME" ;;
      gemini-cli) printf '%s/.gemini/skills/%s' "$HOME" "$SKILL_NAME" ;;
      opencode) printf '%s/opencode/skills/%s' "$xdg" "$SKILL_NAME" ;;
      windsurf) printf '%s/.codeium/windsurf/skills/%s' "$HOME" "$SKILL_NAME" ;;
      copilot) printf '%s/.copilot/skills/%s' "$HOME" "$SKILL_NAME" ;;
      hermes) printf '%s/skills/%s' "$hermes_home" "$SKILL_NAME" ;;
      roo) printf '%s/.roo/skills/%s' "$HOME" "$SKILL_NAME" ;;
      cline) printf '%s/.cline/skills/%s' "$HOME" "$SKILL_NAME" ;;
    esac
  fi
}

agent_detected() {
  agent=$1
  xdg="${XDG_CONFIG_HOME:-$HOME/.config}"
  hermes_home="${HERMES_HOME:-$HOME/.hermes}"
  case "$agent" in
    agents) return 0 ;;
    claude-code) [ -d "$HOME/.claude" ] || command -v claude >/dev/null 2>&1 ;;
    cursor) [ -d "$HOME/.cursor" ] || command -v cursor >/dev/null 2>&1 ;;
    gemini-cli) [ -d "$HOME/.gemini" ] || command -v gemini >/dev/null 2>&1 ;;
    opencode) [ -d "$xdg/opencode" ] || command -v opencode >/dev/null 2>&1 ;;
    windsurf) [ -d "$HOME/.codeium/windsurf" ] ;;
    copilot) [ -d "$HOME/.copilot" ] ;;
    hermes) [ -d "$hermes_home" ] || command -v hermes >/dev/null 2>&1 ;;
    roo) [ -d "$HOME/.roo" ] ;;
    cline) [ -d "$HOME/.cline" ] ;;
    *) return 1 ;;
  esac
}

detect_memory() {
  total_mb=0
  avail_mb=0
  if [ -r /proc/meminfo ]; then
    mem_out=$(awk '
      /^MemTotal:/ { total = $2 }
      /^MemAvailable:/ { avail = $2 }
      /^MemFree:/ { free = $2 }
      /^Buffers:/ { buf = $2 }
      /^Cached:/ { cache = $2 }
      END {
        if (avail == 0 && (free + buf + cache) > 0) avail = free + buf + cache
        printf "%d %d\n", int(total / 1024), int(avail / 1024)
      }
    ' /proc/meminfo 2>/dev/null || printf '0 0\n')
    parsed_total=${mem_out%% *}
    parsed_avail=${mem_out#* }
    if [ "${parsed_total:-0}" -gt 0 ] 2>/dev/null; then
      total_mb=$parsed_total
      avail_mb=${parsed_avail:-0}
    fi
  elif command -v sysctl >/dev/null 2>&1 && command -v vm_stat >/dev/null 2>&1; then
    total_bytes=$(sysctl -n hw.memsize 2>/dev/null || printf '0')
    page_size=$(sysctl -n hw.pagesize 2>/dev/null || printf '0')
    if [ "$total_bytes" -gt 0 ] 2>/dev/null; then
      total_mb=$(awk -v b="$total_bytes" 'BEGIN { printf "%d", int(b / 1048576) }')
      avail_mb=$(vm_stat 2>/dev/null | awk -v ps="$page_size" '
        BEGIN { pages = 0; psize = ps + 0 }
        /page size of [0-9]+ bytes/ { for (i = 1; i <= NF; i++) if ($i == "of") psize = $(i + 1) + 0 }
        /^Pages (free|inactive|speculative|purgeable):/ { val = $NF; gsub(/\./, "", val); pages += val + 0 }
        END { if (psize <= 0) psize = 4096; printf "%d", int((pages * psize) / 1048576) }
      ')
    fi
  fi
}

clamp_int() {
  if [ "$1" -lt "$2" ]; then printf '%d' "$2"
  elif [ "$1" -gt "$3" ]; then printf '%d' "$3"
  else printf '%d' "$1"
  fi
}

compute_heap_mb() {
  if [ -n "$max_mem_override" ]; then
    printf '%d' "$max_mem_override"
    return
  fi
  if [ "$total_mb" -le 0 ] || [ "$avail_mb" -le 0 ]; then
    printf '1024'
    return
  fi
  quarter=$((avail_mb / 4))
  if [ "$avail_mb" -lt 2048 ] || [ "$total_mb" -le 8192 ]; then
    clamp_int "$quarter" 256 512
  elif [ "$avail_mb" -lt 6144 ]; then
    clamp_int "$quarter" 512 1024
  else
    clamp_int "$quarter" 1024 2048
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --global) scope="global"; shift ;;
    --project)
      scope="project"
      if [ $# -ge 2 ] && [ "${2#-}" = "$2" ]; then
        project_dir=$2
        shift 2
      else
        shift
      fi
      ;;
    --agent)
      [ $# -ge 2 ] || { printf 'Error: --agent requires a value\n' >&2; exit 64; }
      if [ -n "$requested_agents" ]; then requested_agents="$requested_agents,$2"; else requested_agents=$2; fi
      shift 2
      ;;
    --all) install_all=1; shift ;;
    --copy) use_copy=1; shift ;;
    --with-tool) with_tool=1; shift ;;
    --max-memory-mb)
      [ $# -ge 2 ] || { printf 'Error: --max-memory-mb requires a value\n' >&2; exit 64; }
      max_mem_override=$2
      shift 2
      ;;
    --ref)
      [ $# -ge 2 ] || { printf 'Error: --ref requires a value\n' >&2; exit 64; }
      ref=$2
      shift 2
      ;;
    --source)
      [ $# -ge 2 ] || { printf 'Error: --source requires a value\n' >&2; exit 64; }
      source_dir=$2
      shift 2
      ;;
    --dry-run) dry_run=1; shift ;;
    --list-agents) list_agents=1; shift ;;
    --uninstall) uninstall=1; shift ;;
    --force) force=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Error: unknown option: %s\n' "$1" >&2; usage >&2; exit 64 ;;
  esac
done

if [ -n "$max_mem_override" ]; then
  case "$max_mem_override" in
    ''|*[!0-9]*) printf 'Error: --max-memory-mb must be an integer >= 64\n' >&2; exit 64 ;;
  esac
  [ "$max_mem_override" -ge 64 ] || { printf 'Error: --max-memory-mb must be >= 64\n' >&2; exit 64; }
fi

if [ "$scope" = "project" ]; then
  project_dir=$(resolve_abs "$project_dir")
fi

if [ "$list_agents" -eq 1 ]; then
  for a in $ALL_AGENTS; do
    printf '%-12s %s\n' "$a" "$(agent_target_dir "$a" "$scope" "$project_dir")"
  done
  exit 0
fi

canonical_dir=$(agent_target_dir "agents" "$scope" "$project_dir")

if [ "$uninstall" -eq 1 ]; then
  if [ -f "$canonical_dir/$MANIFEST_NAME" ]; then
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      if [ -L "$line" ] || [ -d "$line" ]; then
        if [ "$dry_run" -eq 1 ]; then
          printf '[dry-run] Would remove %s\n' "$line"
        else
          rm -rf "$line"
          printf 'Removed %s\n' "$line"
        fi
      fi
    done < "$canonical_dir/$MANIFEST_NAME"
  fi
  if [ -d "$canonical_dir" ]; then
    if [ "$dry_run" -eq 1 ]; then
      printf '[dry-run] Would remove %s\n' "$canonical_dir"
    else
      rm -rf "$canonical_dir"
      printf 'Removed %s\n' "$canonical_dir"
    fi
  fi
  exit 0
fi

selected_agents=""
add_agent() {
  case " $selected_agents " in
    *" $1 "*) ;;
    *) selected_agents="${selected_agents:+$selected_agents }$1" ;;
  esac
}

if [ "$install_all" -eq 1 ]; then
  for a in $ALL_AGENTS; do add_agent "$a"; done
elif [ -n "$requested_agents" ]; then
  old_ifs=$IFS
  IFS=','
  for raw in $requested_agents; do
    norm=$(normalize_agent "$raw")
    [ -n "$norm" ] || { printf 'Error: unknown agent: %s\n' "$raw" >&2; exit 64; }
    add_agent "$norm"
  done
  IFS=$old_ifs
else
  for a in $ALL_AGENTS; do
    if agent_detected "$a"; then add_agent "$a"; fi
  done
fi
add_agent "agents"

detect_memory
heap_mb=$(compute_heap_mb)

copy_payload() {
  src=$1
  dst=$2
  mkdir -p "$dst"
  for item in SKILL.md engineering-guide.md INSTALL.md LICENSE README.md package.json package-lock.json tsconfig.json modes references templates contracts scripts tool; do
    if [ -e "$src/$item" ]; then
      cp -R "$src/$item" "$dst/$item"
    fi
  done
  rm -rf "$dst/node_modules" "$dst/dist" "$dst/assets" "$dst/examples" "$dst/docs" "$dst/.git"
  chmod +x "$dst/scripts/run-audit.sh" 2>/dev/null || true
}

if [ "$dry_run" -eq 1 ]; then
  printf '[dry-run] RAM: %d MB free / %d MB total | heap=%d MB\n' "$avail_mb" "$total_mb" "$heap_mb"
  printf '[dry-run] Canonical dir: %s\n' "$canonical_dir"
  for a in $selected_agents; do
    [ "$a" = "agents" ] && continue
    printf '[dry-run] Target (%s): %s\n' "$a" "$(agent_target_dir "$a" "$scope" "$project_dir")"
  done
  [ "$with_tool" -eq 1 ] && printf '[dry-run] Would run npm ci --ignore-scripts && npm run build in %s\n' "$canonical_dir"
  exit 0
fi

if [ -n "$source_dir" ]; then
  [ -d "$source_dir" ] || { printf 'Error: --source directory not found: %s\n' "$source_dir" >&2; exit 1; }
  payload_src=$(resolve_abs "$source_dir")
else
  tmp_root=$(mktemp -d "${TMPDIR:-/tmp}/ts-rails-install.XXXXXX")
  tar_url="https://codeload.github.com/${REPO_OWNER}/${REPO_NAME}/tar.gz/${ref}"
  printf 'Downloading %s (%s)...\n' "$SKILL_NAME" "$ref" >&2
  curl -fsSL "$tar_url" -o "$tmp_root/archive.tar.gz"
  tar -xzf "$tmp_root/archive.tar.gz" -C "$tmp_root"
  payload_src=$(find "$tmp_root" -mindepth 1 -maxdepth 1 -type d | head -n 1)
  [ -n "$payload_src" ] && [ -f "$payload_src/SKILL.md" ] || { printf 'Error: downloaded archive missing SKILL.md\n' >&2; exit 1; }
fi

if [ -e "$canonical_dir" ] && [ ! -f "$canonical_dir/$MANIFEST_NAME" ] && [ "$force" -ne 1 ]; then
  printf 'Error: %s already exists and is not managed by this installer. Pass --force to overwrite.\n' "$canonical_dir" >&2
  exit 1
fi

rm -rf "$canonical_dir"
copy_payload "$payload_src" "$canonical_dir"
: > "$canonical_dir/$MANIFEST_NAME"

for a in $selected_agents; do
  [ "$a" = "agents" ] && continue
  target=$(agent_target_dir "$a" "$scope" "$project_dir")
  if [ -e "$target" ] || [ -L "$target" ]; then
    if [ -L "$target" ] || [ "$force" -eq 1 ]; then
      rm -rf "$target"
    else
      printf 'Skipping existing unmanaged path: %s (pass --force to replace)\n' "$target" >&2
      continue
    fi
  fi
  mkdir -p "$(dirname "$target")"
  if [ "$use_copy" -eq 1 ]; then
    copy_payload "$canonical_dir" "$target"
  else
    ln -s "$canonical_dir" "$target"
  fi
  printf '%s\n' "$target" >> "$canonical_dir/$MANIFEST_NAME"
done

if [ "$with_tool" -eq 1 ]; then
  if [ "$force" -ne 1 ] && [ "$avail_mb" -gt 0 ] && [ "$avail_mb" -lt "$MIN_TOOL_AVAIL_MB" ]; then
    printf 'Warning: only %d MB free RAM (< %d MB). Skipping tool build (pass --force to override).\n' "$avail_mb" "$MIN_TOOL_AVAIL_MB" >&2
  elif ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    printf 'Warning: node/npm not found on PATH; skipping tool build.\n' >&2
  else
    printf 'Preparing auditor tool in %s (NODE_OPTIONS=--max-old-space-size=%d)...\n' "$canonical_dir" "$heap_mb" >&2
    NODE_OPTIONS="--max-old-space-size=$heap_mb" npm --prefix "$canonical_dir" ci --ignore-scripts
    NODE_OPTIONS="--max-old-space-size=$heap_mb" npm --prefix "$canonical_dir" run build
  fi
fi

printf 'Installed %s to %s\n' "$SKILL_NAME" "$canonical_dir"
