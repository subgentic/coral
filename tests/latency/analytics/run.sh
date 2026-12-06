#!/bin/bash
# Analytics load, two builds on the same seeded busy data (task #24599, goal #376's release check).
# usage: bash run.sh <workdir> <labelA>=<coralBinA> <labelB>=<coralBinB>   (dev-tag builds: go build -tags dev -o <dir>/ ./cmd/coral)
# env: RUNS (5), WIDTHS ("1280 390"), PORT (8491), CRI (chrome-remote-interface path), KEEP_TEST_DATA=1 keeps <workdir>/tpl-*
# Each build gets a template data dir: its own schema (start, stop), then seed.py (deterministic, so both hold the same data).
# Every run clones the template into a fresh CORAL_DATA_DIR, starts that build on 127.0.0.1:$PORT with --cloud-url off --no-browser
# and CORAL_TELEMETRY_DISABLED=1, sets a test password (so no password dialog polls during the idle window), measures once (measure.mjs), stops it and deletes the clone. Builds alternate run by run.
# Never point it at ~/.coral or :8420. Writes <workdir>/res-<label>-<width>-<n>.json and prints the median table (summary.mjs).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$1"; shift
RUNS="${RUNS:-5}"; WIDTHS="${WIDTHS:-1280 390}"; PORT="${PORT:-8491}"
export CORAL_TELEMETRY_DISABLED=1
unset CORAL_CLOUD_URL
mkdir -p "$WORK"
case "$PORT" in 8420) echo "refusing port 8420"; exit 2;; esac
SRV=""
stop() { if [ -n "$SRV" ]; then kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; SRV=""; fi; }
trap stop EXIT
start() { # bin datadir log
  case "$2" in "$HOME/.coral"*) echo "refusing $2"; exit 2;; esac
  CORAL_DATA_DIR="$2" "$1" --host 127.0.0.1 --port "$PORT" --cloud-url off --no-browser > "$3" 2>&1 &
  SRV=$!
  for _ in $(seq 1 240); do curl -s -o /dev/null "http://127.0.0.1:$PORT/api/health" && return 0; kill -0 "$SRV" 2>/dev/null || break; sleep 0.5; done
  echo "server did not start: $3"; tail -5 "$3"; exit 1
}
LABELS=(); for pair in "$@"; do LABELS+=("${pair%%=*}"); done
for pair in "$@"; do
  L="${pair%%=*}"; B="${pair#*=}"; T="$WORK/tpl-$L"
  if [ ! -f "$T/.seeded" ]; then
    rm -rf "$T"; mkdir -p "$T"
    start "$B" "$T" "$WORK/srv-tpl-$L.log"; stop
    python3 "$HERE/seed.py" "$T" > "$WORK/seed-$L.log" || { echo "seed failed for $L"; exit 1; }
    touch "$T/.seeded"; echo "seeded $L: $(tail -1 "$WORK/seed-$L.log")"
  fi
done
for n in $(seq 1 "$RUNS"); do
  for w in $WIDTHS; do
    for pair in "$@"; do
      L="${pair%%=*}"; B="${pair#*=}"; D="$WORK/run-$L-$w-$n"
      rm -rf "$D"; cp -c -R "$WORK/tpl-$L" "$D" 2>/dev/null || cp -R "$WORK/tpl-$L" "$D"
      start "$B" "$D" "$WORK/srv-$L-$w-$n.log"
      # a test password, so the page opens as a normal session: a fresh data dir shows "Protect Coral with a password", which rechecks auth-status every 5 s (task #24645)
      printf 'latency-test-password-24645\n' | CORAL_DATA_DIR="$D" "$B" set-password --stdin --url "http://127.0.0.1:$PORT" >> "$WORK/srv-$L-$w-$n.log" 2>&1 || { echo "set-password failed: $WORK/srv-$L-$w-$n.log"; exit 1; }
      sleep 5 # startup work (indexer, migrations) settles before the page opens
      node "$HERE/measure.mjs" "$L" "http://127.0.0.1:$PORT" "$B" "$D" "$w" "$WORK/res-$L-$w-$n.json" || echo "run $L $w $n failed"
      stop; rm -rf "$D"
    done
  done
done
[ "${KEEP_TEST_DATA:-0}" = 1 ] || rm -rf "$WORK"/tpl-*
node "$HERE/summary.mjs" "$WORK" "${LABELS[@]}"
