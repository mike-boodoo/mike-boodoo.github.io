#!/usr/bin/env bash
# Uptime and smoke check for the live site.
# Usage: check-site.sh [base-url]
# Prints one line per check and a summary. Exits 1 if any check fails.
# Writes a Markdown report to $REPORT_FILE when that variable is set.
set -uo pipefail

BASE_URL="${1:-${SITE_URL:-https://mike-boodoo.github.io}}"
BASE_URL="${BASE_URL%/}"
MAX_SECONDS="${MAX_SECONDS:-10}"   # a page slower than this counts as down
SLOW_SECONDS="${SLOW_SECONDS:-3}"  # a page slower than this is reported as slow
ATTEMPTS="${ATTEMPTS:-3}"          # retries before a check is called failed

failures=0
report=""

log() {
  echo "$1"
  report+="$2"$'\n'
}

# fetch <path> -> sets CODE, TIME, BODY_FILE
fetch() {
  local url="$BASE_URL/$1" out
  BODY_FILE="$(mktemp)"
  for ((i = 1; i <= ATTEMPTS; i++)); do
    out="$(curl -sS -L -o "$BODY_FILE" -w '%{http_code} %{time_total}' \
      --max-time "$MAX_SECONDS" -H 'Cache-Control: no-cache' "$url?monitor=$(date +%s)" 2>/dev/null)" || out="000 $MAX_SECONDS"
    CODE="${out%% *}"
    TIME="${out##* }"
    [[ "$CODE" == 200 ]] && return 0
    sleep $((i * 5))
  done
  return 1
}

# check <path> <label> [required text...]
check() {
  local path="$1" label="$2"; shift 2
  if ! fetch "$path"; then
    failures=$((failures + 1))
    log "FAIL  $label: HTTP $CODE after $ATTEMPTS attempts" "| ❌ | $label | HTTP $CODE after $ATTEMPTS attempts |"
    rm -f "$BODY_FILE"; return
  fi
  local missing=()
  for text in "$@"; do
    grep -qF -- "$text" "$BODY_FILE" || missing+=("$text")
  done
  rm -f "$BODY_FILE"
  if ((${#missing[@]})); then
    failures=$((failures + 1))
    log "FAIL  $label: missing ${missing[*]}" "| ❌ | $label | Content missing: \`${missing[*]}\` |"
  elif awk -v t="$TIME" -v s="$SLOW_SECONDS" 'BEGIN { exit !(t > s) }'; then
    log "SLOW  $label: ${TIME}s" "| ⚠️ | $label | Slow: ${TIME}s |"
  else
    log "OK    $label: ${TIME}s" "| ✅ | $label | ${TIME}s |"
  fi
}

check ""           "Home page"  "<title>Nanofax</title>" 'id="ctaForm"' 'src="app.js"' 'href="styles.css"'
check "styles.css" "Stylesheet" ".hero"
check "app.js"     "Script"     "WEB3FORMS_KEY" "api.web3forms.com/submit"

if ((failures)); then
  summary="$failures check(s) failed for $BASE_URL"
else
  summary="All checks passed for $BASE_URL"
fi
echo "$summary"

if [[ -n "${REPORT_FILE:-}" ]]; then
  {
    echo "**$summary** ($(date -u '+%Y-%m-%d %H:%M UTC'))"
    echo
    echo "| | Check | Result |"
    echo "|---|---|---|"
    printf '%s' "$report"
  } > "$REPORT_FILE"
fi

((failures == 0))
