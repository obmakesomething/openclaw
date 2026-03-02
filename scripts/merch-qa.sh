#!/usr/bin/env bash
set -euo pipefail

CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
PWCLI="${PWCLI:-$CODEX_HOME/skills/playwright/scripts/playwright_cli.sh}"

SESSION="${PLAYWRIGHT_CLI_SESSION:-merch-qa}"

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="$REPO_ROOT/output/playwright"
PROFILE_DIR="$OUT_DIR/profiles/chatgpt"
RUNS_DIR="$OUT_DIR/runs"
STATE_FILE="$OUT_DIR/chatgpt.storage.json"
CURRENT_RUN_FILE="$OUT_DIR/current-run.txt"
MERCH_APP_URL="${MERCH_APP_URL:-https://merchandisegpt.shop/app}"

timestamp_utc() {
  # ISO-ish, filesystem-friendly.
  date -u +"%Y%m%dT%H%M%SZ"
}

ensure_pwcli() {
  if [[ ! -x "$PWCLI" ]]; then
    echo "ERROR: Playwright CLI wrapper not found at: $PWCLI" >&2
    echo "Set PWCLI or install the Codex playwright skill." >&2
    exit 1
  fi
}

session_is_open() {
  # Force-disable wrapper's auto --session injection.
  PLAYWRIGHT_CLI_SESSION="" "$PWCLI" list 2>/dev/null | awk -v session="$SESSION" '
    $0 ~ /^- [^:]+:$/ {
      name = substr($2, 1, length($2)-1)
      in_block = (name == session)
      next
    }
    in_block && $1 == "-" && $2 == "status:" {
      print ($3 == "open" ? "true" : "false")
      found = 1
      exit
    }
    END {
      if (!found) print "false"
    }
  '
}

usage() {
  cat <<EOF
Usage: $0 <command>

Commands:
  start         Open ChatGPT in a persistent profile (headed) + open merch app in a new tab
  status        Print session tabs + best-effort ChatGPT login status
  save-state    Save browser storage state to $STATE_FILE
  load-state    Load browser storage state from $STATE_FILE
  capture       Snapshot + screenshot + console + network into a new run dir under $RUNS_DIR
  trace-start   Start Playwright tracing (for performance / flakiness debugging)
  trace-stop    Stop tracing and save a trace zip under the current run dir
  stop          Close the browser session ($SESSION)

Env:
  PLAYWRIGHT_CLI_SESSION   Override session name (default: $SESSION)
  PWCLI                   Override playwright_cli.sh path
  MERCH_APP_URL           URL to open in a second tab for app-side debugging (default: $MERCH_APP_URL)
EOF
}

cmd="${1:-}"
shift || true

ensure_pwcli

case "$cmd" in
  start)
    mkdir -p "$PROFILE_DIR" "$RUNS_DIR"
    run_dir="$RUNS_DIR/$(timestamp_utc)"
    mkdir -p "$run_dir"
    cd "$run_dir"
    printf '%s\n' "$run_dir" > "$CURRENT_RUN_FILE"

    # If the session is already open, reuse it instead of popping up a new window.
    if [[ "$(session_is_open)" == "true" ]]; then
      echo "Session already open (session=$SESSION). Reusing the existing browser window." >&2
      tabs="$("$PWCLI" -s="$SESSION" tab-list 2>/dev/null || true)"
      chatgpt_idx="$(
        printf '%s' "$tabs" | python -c '
import re, sys
text=sys.stdin.read()
for line in text.splitlines():
    m=re.search(r"^-\\s+(\\d+):.*\\(([^)]+)\\)\\s*$", line)
    if not m:
        continue
    idx,url=m.group(1),m.group(2)
    if url.startswith("https://chatgpt.com"):
        print(idx)
        raise SystemExit(0)
print("0")
'
      )"
      "$PWCLI" -s="$SESSION" tab-select "${chatgpt_idx:-0}" >/dev/null 2>&1 || true
      "$PWCLI" -s="$SESSION" goto "https://chatgpt.com" >/dev/null 2>&1 || true
    else
      "$PWCLI" -s="$SESSION" open "https://chatgpt.com" --headed --persistent --profile "$PROFILE_DIR"
    fi

    # Optional: keep the merch app handy for UI debugging, but don't spam tabs.
    tabs="$("$PWCLI" -s="$SESSION" tab-list 2>/dev/null || true)"
    if ! printf '%s' "$tabs" | rg -Fq "$MERCH_APP_URL"; then
      "$PWCLI" -s="$SESSION" tab-new >/dev/null 2>&1 || true
      "$PWCLI" -s="$SESSION" goto "$MERCH_APP_URL" >/dev/null 2>&1 || true
    fi
    "$PWCLI" -s="$SESSION" tab-select 0 >/dev/null 2>&1 || true
    echo "Opened. If ChatGPT login/2FA is needed, complete it in the browser once, then run:" >&2
    echo "  $0 save-state" >&2
    ;;
  status)
    if [[ ! -f "$CURRENT_RUN_FILE" ]]; then
      echo "ERROR: No current run directory. Start first:" >&2
      echo "  $0 start" >&2
      exit 1
    fi
    run_dir="$(cat "$CURRENT_RUN_FILE")"
    if [[ -z "${run_dir:-}" || ! -d "$run_dir" ]]; then
      echo "ERROR: Current run directory is missing: $run_dir" >&2
      echo "Run: $0 start" >&2
      exit 1
    fi

    cd "$run_dir"

    tabs="$("$PWCLI" -s="$SESSION" tab-list || true)"
    echo "$tabs"

    # Best-effort: select the ChatGPT tab if present; fall back to tab 0.
    chatgpt_idx="$(printf '%s' "$tabs" | python -c '
import re, sys
text=sys.stdin.read()
for line in text.splitlines():
    m=re.search(r"^-\\s+(\\d+):.*\\(([^)]+)\\)\\s*$", line)
    if not m:
        continue
    idx,url=m.group(1),m.group(2)
    if url.startswith("https://chatgpt.com"):
        print(idx)
        raise SystemExit(0)
raise SystemExit(0)
'
)"
    if [[ -z "${chatgpt_idx:-}" ]]; then
      chatgpt_idx="0"
    fi

    "$PWCLI" -s="$SESSION" tab-select "$chatgpt_idx" >/dev/null || true
    "$PWCLI" -s="$SESSION" snapshot >/dev/null
    latest_snapshot="$(ls -t .playwright-cli/page-*.yml | head -n 1)"

    if grep -q 'button "로그인"' "$latest_snapshot" || grep -q '로그인 또는 회원 가입' "$latest_snapshot"; then
      echo "chatgpt_logged_in=false"
    else
      echo "chatgpt_logged_in=true"
    fi
    echo "snapshot=$run_dir/$latest_snapshot"
    ;;
  save-state)
    mkdir -p "$OUT_DIR"
    cd "$OUT_DIR"
    "$PWCLI" -s="$SESSION" state-save "$STATE_FILE"
    echo "Saved storage state: $STATE_FILE" >&2
    ;;
  load-state)
    if [[ ! -f "$STATE_FILE" ]]; then
      echo "ERROR: State file not found: $STATE_FILE" >&2
      echo "Run: $0 save-state" >&2
      exit 1
    fi
    cd "$OUT_DIR"
    "$PWCLI" -s="$SESSION" state-load "$STATE_FILE"
    ;;
  capture)
    if [[ ! -f "$CURRENT_RUN_FILE" ]]; then
      echo "ERROR: No current run directory. Start first:" >&2
      echo "  $0 start" >&2
      exit 1
    fi
    run_dir="$(cat "$CURRENT_RUN_FILE")"
    if [[ -z "${run_dir:-}" || ! -d "$run_dir" ]]; then
      echo "ERROR: Current run directory is missing: $run_dir" >&2
      echo "Run: $0 start" >&2
      exit 1
    fi
    cd "$run_dir"
    "$PWCLI" -s="$SESSION" snapshot
    "$PWCLI" -s="$SESSION" screenshot
    "$PWCLI" -s="$SESSION" console
    "$PWCLI" -s="$SESSION" network
    echo "Captured artifacts under: $run_dir" >&2
    ;;
  trace-start)
    if [[ ! -f "$CURRENT_RUN_FILE" ]]; then
      echo "ERROR: No current run directory. Start first:" >&2
      echo "  $0 start" >&2
      exit 1
    fi
    run_dir="$(cat "$CURRENT_RUN_FILE")"
    if [[ -z "${run_dir:-}" || ! -d "$run_dir" ]]; then
      echo "ERROR: Current run directory is missing: $run_dir" >&2
      echo "Run: $0 start" >&2
      exit 1
    fi
    cd "$run_dir"
    "$PWCLI" -s="$SESSION" tracing-start
    echo "Tracing started (session=$SESSION)." >&2
    ;;
  trace-stop)
    if [[ ! -f "$CURRENT_RUN_FILE" ]]; then
      echo "ERROR: No current run directory. Start first:" >&2
      echo "  $0 start" >&2
      exit 1
    fi
    run_dir="$(cat "$CURRENT_RUN_FILE")"
    if [[ -z "${run_dir:-}" || ! -d "$run_dir" ]]; then
      echo "ERROR: Current run directory is missing: $run_dir" >&2
      echo "Run: $0 start" >&2
      exit 1
    fi
    cd "$run_dir"
    # playwright-cli writes to the cwd by default; keep it next to other artifacts.
    "$PWCLI" -s="$SESSION" tracing-stop
    echo "Tracing stopped. See trace artifacts under: $run_dir" >&2
    ;;
  stop)
    "$PWCLI" -s="$SESSION" close
    ;;
  ""|-h|--help|help)
    usage
    ;;
  *)
    echo "ERROR: Unknown command: $cmd" >&2
    usage >&2
    exit 1
    ;;
esac
