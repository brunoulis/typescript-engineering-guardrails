#!/bin/sh
set -eu

# RAM-safe wrapper for ts-rails-audit.
# All wrapper notices go to stderr so stdout stays clean for JSON/SARIF/agent/PR/guardrails output.

CRITICAL_AVAIL_MB=384

resolve_dir() {
  target=$1
  (cd "$target" 2>/dev/null && pwd -P)
}

script_path=$0
case "$script_path" in
  */*) script_dir=$(resolve_dir "${script_path%/*}") ;;
  *) script_dir=$(resolve_dir ".") ;;
esac
skill_dir=$(resolve_dir "$script_dir/..")
cli_entry="$skill_dir/scripts/ts-rails-audit.cjs"
built_cli="$skill_dir/dist/tool/src/cli.js"

if [ ! -f "$cli_entry" ]; then
  printf 'Error: audit entry point not found at %s\n' "$cli_entry" >&2
  exit 1
fi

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
        /page size of [0-9]+ bytes/ {
          for (i = 1; i <= NF; i++) {
            if ($i == "of") { psize = $(i + 1) + 0 }
          }
        }
        /^Pages (free|inactive|speculative|purgeable):/ {
          val = $NF
          gsub(/\./, "", val)
          pages += val + 0
        }
        END {
          if (psize <= 0) psize = 4096
          printf "%d", int((pages * psize) / 1048576)
        }
      ')
    fi
  fi
}

clamp_int() {
  val=$1
  min_v=$2
  max_v=$3
  if [ "$val" -lt "$min_v" ]; then
    printf '%d' "$min_v"
  elif [ "$val" -gt "$max_v" ]; then
    printf '%d' "$max_v"
  else
    printf '%d' "$val"
  fi
}

compute_profile() {
  if [ "$total_mb" -le 0 ] 2>/dev/null || [ "$avail_mb" -le 0 ] 2>/dev/null; then
    mem_profile="medium"
    heap_mb=1024
    recommended_jobs=2
    return
  fi

  quarter=$((avail_mb / 4))
  if [ "$avail_mb" -lt 2048 ] || [ "$total_mb" -le 8192 ]; then
    mem_profile="low"
    heap_mb=$(clamp_int "$quarter" 256 512)
    recommended_jobs=1
  elif [ "$avail_mb" -lt 6144 ]; then
    mem_profile="medium"
    heap_mb=$(clamp_int "$quarter" 512 1024)
    recommended_jobs=2
  else
    mem_profile="high"
    heap_mb=$(clamp_int "$quarter" 1024 2048)
    recommended_jobs=4
  fi
}

detect_memory
compute_profile

if [ -n "${TS_RAILS_MAX_MEM_MB:-}" ]; then
  case "$TS_RAILS_MAX_MEM_MB" in
    ''|*[!0-9]*)
      printf 'Error: TS_RAILS_MAX_MEM_MB must be a positive integer (>= 64).\n' >&2
      exit 64
      ;;
  esac
  if [ "$TS_RAILS_MAX_MEM_MB" -lt 64 ]; then
    printf 'Error: TS_RAILS_MAX_MEM_MB must be >= 64.\n' >&2
    exit 64
  fi
  heap_mb=$TS_RAILS_MAX_MEM_MB
fi

subcmd=${1:-}
has_help=0
has_mode_flag=0
has_max_mem_flag=0
has_low_mem_flag=0
for arg in "$@"; do
  case "$arg" in
    -h|--help) has_help=1 ;;
    --mode|--mode=*) has_mode_flag=1 ;;
    --max-memory-mb|--max-memory-mb=*) has_max_mem_flag=1 ;;
    --low-memory) has_low_mem_flag=1 ;;
  esac
done

if [ "${TS_RAILS_PRINT_MEMORY:-0}" = "1" ]; then
  printf 'total_mb=%d avail_mb=%d profile=%s heap_mb=%d recommended_jobs=%d\n' \
    "$total_mb" "$avail_mb" "$mem_profile" "$heap_mb" "$recommended_jobs" >&2
  exit 0
fi

if [ "$has_help" -eq 0 ] && [ "${TS_RAILS_FORCE_MEM:-0}" != "1" ]; then
  if [ "$avail_mb" -gt 0 ] && [ "$avail_mb" -lt "$CRITICAL_AVAIL_MB" ]; then
    printf 'Error: only %d MB RAM available (minimum %d MB to launch Node safely).\n' \
      "$avail_mb" "$CRITICAL_AVAIL_MB" >&2
    printf 'Free memory and retry, or set TS_RAILS_FORCE_MEM=1 to override.\n' >&2
    exit 75
  fi
fi

runtime_pref="${TS_RAILS_RUNTIME:-auto}"
selected_runtime=""
case "$runtime_pref" in
  auto)
    if command -v node >/dev/null 2>&1; then
      selected_runtime="node"
    elif command -v deno >/dev/null 2>&1; then
      selected_runtime="deno"
    fi
    ;;
  node)
    command -v node >/dev/null 2>&1 && selected_runtime="node"
    ;;
  deno)
    command -v deno >/dev/null 2>&1 && selected_runtime="deno"
    ;;
  *)
    printf 'Error: TS_RAILS_RUNTIME must be auto, node, or deno (got %s).\n' "$runtime_pref" >&2
    exit 64
    ;;
esac

if [ -z "$selected_runtime" ]; then
  printf 'Error: neither node nor deno found for TS_RAILS_RUNTIME=%s.\n' "$runtime_pref" >&2
  exit 127
fi

if [ "$has_help" -eq 0 ] && [ ! -f "$built_cli" ]; then
  if [ "$selected_runtime" = "node" ] && [ -d "$skill_dir/node_modules" ] && command -v npm >/dev/null 2>&1; then
    printf '[ts-rails] Building auditor inside %s...\n' "$skill_dir" >&2
    NODE_OPTIONS="--max-old-space-size=$heap_mb" npm --prefix "$skill_dir" run build >&2
  else
    printf 'Error: auditor dependencies/build missing in %s.\n' "$skill_dir" >&2
    printf 'Run: (cd %s && npm ci --ignore-scripts && npm run build)\n' "$skill_dir" >&2
    exit 1
  fi
fi

if [ "$total_mb" -gt 0 ] && [ "$avail_mb" -gt 0 ]; then
  printf '[ts-rails] RAM: %d MB free / %d MB total | profile=%s | heap=%d MB | runtime=%s | recommended -j %d\n' \
    "$avail_mb" "$total_mb" "$mem_profile" "$heap_mb" "$selected_runtime" "$recommended_jobs" >&2
else
  printf '[ts-rails] RAM: unknown | profile=%s | heap=%d MB | runtime=%s | recommended -j %d\n' \
    "$mem_profile" "$heap_mb" "$selected_runtime" "$recommended_jobs" >&2
fi

case "$subcmd" in
  gate|trace|deps|deno-perms|db-check|env-check|rules|explain|doctor|init|watch|mcp) skip_mem_flags=1 ;;
  *) skip_mem_flags=0 ;;
esac

if [ "$has_help" -eq 0 ] && [ "$skip_mem_flags" -eq 0 ]; then
  if [ "$has_max_mem_flag" -eq 0 ]; then
    set -- "$@" --max-memory-mb "$heap_mb"
  fi
  if [ "$mem_profile" = "low" ] && [ "$has_mode_flag" -eq 0 ] && [ "$has_low_mem_flag" -eq 0 ]; then
    printf '[ts-rails] Low-memory profile: adding --low-memory to stay in syntax mode.\n' >&2
    set -- "$@" --low-memory
  fi
fi

if [ "$selected_runtime" = "deno" ]; then
  if command -v nice >/dev/null 2>&1; then
    exec nice -n 10 deno run --no-prompt --allow-read --allow-env --allow-write --allow-run --v8-flags="--max-old-space-size=$heap_mb" "$cli_entry" "$@"
  fi
  exec deno run --no-prompt --allow-read --allow-env --allow-write --allow-run --v8-flags="--max-old-space-size=$heap_mb" "$cli_entry" "$@"
fi

if [ -n "${NODE_OPTIONS:-}" ]; then
  NODE_OPTIONS="$NODE_OPTIONS --max-old-space-size=$heap_mb"
else
  NODE_OPTIONS="--max-old-space-size=$heap_mb"
fi
export NODE_OPTIONS

if command -v nice >/dev/null 2>&1; then
  exec nice -n 10 node "$cli_entry" "$@"
fi
exec node "$cli_entry" "$@"
