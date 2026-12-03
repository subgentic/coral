#!/usr/bin/env bash
# smoke_macos_server.sh: the release smoke of a Mac server tarball (task #23910, the design of #23896), like smoke_linux.sh.
#
#   tests/release/smoke_macos_server.sh coral-darwin-arm64-2.1.27.tar.gz --version 2.1.27
#
# release.yml runs it on each architecture's own native runner (macos-15 for arm64, macos-15-intel for amd64) with NO signing or release secrets. It unpacks the
# tarball into a fresh folder and runs the shipped, signed binaries in a fresh HOME and data folder (never ~/.coral), on a random port, with CORAL_CLOUD_URL=off.
#
#   1 package   unpacks inside its folder (no absolute or .. names, no ._ members, no links), holds every program of commands.txt plus tmux, terminfo and licenses; each
#               program is a thin Mach-O of this machine's architecture, passes codesign --verify --strict with the hardened runtime, and has no quarantine attribute
#   2 version   coral --version prints the version given with --version
#   3 serve     the server answers /api/health, refuses a request with no credential, and listens on loopback only
#   4 updater   coral-update status calls the install hub_managed (it is in <home>/.coral-server/<v>/root): a tarball install is upgraded by the hub, never by itself
#   5 stop      SIGTERM stops the server within 20 s and its port closes
#
# Exit status 0 only when no item FAILs. Needs macOS, bash, curl, python3, tar, codesign.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tarball="" want_version=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version) want_version=${2:?--version V}; shift 2 ;;
    -*) echo "smoke_macos_server: unknown option $1" >&2; exit 2 ;;
    *) tarball=$1; shift ;;
  esac
done
[ "$(uname -s)" = Darwin ] || { echo "smoke_macos_server: macOS only" >&2; exit 2; }
for t in curl python3 tar codesign lipo; do command -v "$t" >/dev/null || { echo "smoke_macos_server: needs $t" >&2; exit 2; }; done
[ -n "$tarball" ] && [ -f "$tarball" ] || { echo "usage: smoke_macos_server.sh TARBALL [--version V]" >&2; exit 2; }
tarball=$(cd "$(dirname "$tarball")" && pwd)/$(basename "$tarball")
case "$(uname -m)" in arm64) want_arch=arm64 ;; x86_64) want_arch=x86_64 ;; *) echo "smoke_macos_server: unknown machine $(uname -m)" >&2; exit 2 ;; esac

work=$(mktemp -d /tmp/coral-macsmoke.XXXXXX) || exit 2
PIDS=()
cleanup() {
  for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null || true; done
  sleep 1
  for p in ${PIDS[@]+"${PIDS[@]}"}; do kill -0 "$p" 2>/dev/null && kill -9 "$p" 2>/dev/null; done
  case "$work" in /tmp/coral-macsmoke.??????) rm -rf -- "$work" ;; esac
}
trap cleanup EXIT
NAMES=() STATES=() DETAILS=()
result() { NAMES+=("$1"); STATES+=("$2"); DETAILS+=("$3"); [ "$2" = PASS ] || echo "smoke_macos_server: $2 $1: $3" >&2; }
free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])'; }

# ---- 1 package ----
hh="$work/h"; dd="$work/d"; pkg="$hh/.coral-server/${want_version:-0.0.0}/root"   # the folder a hub unpacks it into: the updater tells that layout from an app bundle
mkdir -p "$pkg" "$hh/.coral" "$dd"; item1=""
names=$(tar -tzf "$tarball" 2>/dev/null)
bad=$(printf '%s\n' "$names" | grep -E '(^/|(^|/)\.\.(/|$)|(^|/)\._)' | head -1)
[ -z "$bad" ] || item1="the tarball names a file outside its folder or a ._ member: $bad"
links=$(tar -tvzf "$tarball" 2>/dev/null | grep -E '^[lh]' | head -1)
[ -z "$links" ] || item1="the tarball holds a link: $links"
[ -n "$item1" ] || tar -xzf "$tarball" --no-same-owner -C "$pkg" 2>/dev/null || item1="the tarball does not unpack"
cmds=$(grep -vE '^[[:space:]]*(#|$)' "$here/commands.txt")
if [ -z "$item1" ]; then
  missing=""
  for c in $cmds tmux; do
    f="$pkg/$c"
    if [ ! -f "$f" ] || [ ! -x "$f" ]; then missing="$missing $c(missing or not executable)"; continue; fi
    archs=$(lipo -archs "$f" 2>/dev/null)
    [ "$archs" = "$want_arch" ] || { missing="$missing $c(architectures [$archs], want $want_arch only)"; continue; }
    codesign --verify --strict "$f" 2>/dev/null || { missing="$missing $c(codesign verify failed)"; continue; }
    codesign -dv "$f" 2>&1 | grep -q 'flags=.*runtime' || { missing="$missing $c(hardened runtime missing)"; continue; }
    xattr "$f" 2>/dev/null | grep -q quarantine && missing="$missing $c(has a quarantine attribute)"
  done
  for d in terminfo licenses; do [ -d "$pkg/$d" ] || missing="$missing $d(folder missing)"; done
  [ -z "$missing" ] || item1="programs:$missing"
fi
if [ -z "$item1" ]; then result "1 package" PASS "unpacks inside its folder, no links or ._ members; $(echo $cmds | wc -w | tr -d ' ') programs and tmux: thin $want_arch, signed (strict), hardened runtime, no quarantine; terminfo and licenses present"
else result "1 package" FAIL "$item1"; fi
run_ok=1; [ -z "$item1" ] || run_ok=0

echo accepted > "$hh/.coral/.eula-accepted"
CENV=(env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$hh" CORAL_DATA_DIR="$dd" CORAL_CLOUD_URL=off CORAL_TELEMETRY_DISABLED=1 CORAL_NO_DEMO_SEED=1)

# ---- 2 version ----
if [ "$run_ok" = 1 ]; then
  out=$("${CENV[@]}" "$pkg/coral" --version 2>&1 | head -3)
  if [ -n "$want_version" ] && ! printf '%s' "$out" | grep -qF -- "$want_version"; then result "2 version" FAIL "coral --version printed [$(echo "$out" | head -1)], not $want_version"
  elif [ -z "$out" ]; then result "2 version" FAIL "coral --version printed nothing"
  else result "2 version" PASS "coral --version: $(echo "$out" | head -1)"; fi
else result "2 version" FAIL "no package to run (item 1)"; fi

# ---- 3 serve ----
srv="" PORT=""
if [ "$run_ok" = 1 ]; then
  PORT=$(free_port)
  "${CENV[@]}" "$pkg/coral" --home "$dd" --host 127.0.0.1 --port "$PORT" --backend pty --no-browser --cloud-url off > "$work/server.log" 2>&1 &
  srv=$!; PIDS+=("$srv")
  for _ in $(seq 1 150); do curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break; kill -0 "$srv" 2>/dev/null || break; sleep 0.2; done
  health=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "http://127.0.0.1:$PORT/api/health")
  noauth=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "http://127.0.0.1:$PORT/api/sessions/live")
  KEY=$(tr -d '[:space:]' < "$dd/api_key" 2>/dev/null)
  live=$(curl -s -o /dev/null -w '%{http_code}' -m 10 -H "Authorization: Bearer $KEY" "http://127.0.0.1:$PORT/api/sessions/live")
  listen=$(netstat -an -p tcp 2>/dev/null | awk -v p="$PORT" '$6 == "LISTEN" { n = split($4, a, "."); if (a[n] == p) print $4 }' | sed -E 's/\.[0-9]+$//' | sort -u | tr '\n' ' ')
  if [ "$health" = 200 ] && [ "$noauth" = 401 ] && [ "$live" = 200 ] && [ "${listen% }" = 127.0.0.1 ]; then result "3 serve" PASS "health 200, the live list 200 with the key and 401 without, listening on 127.0.0.1 only"
  else result "3 serve" FAIL "health=$health without a credential=$noauth with the key=$live listening=[$listen] (log: $(tail -c 300 "$work/server.log" | tr '\n' ' '))"; fi
else result "3 serve" FAIL "no package to run (item 1)"; fi

# ---- 4 updater: a tarball install offers no self-update (Security's MUST 7 of #23896): the status calls it hub_managed ----
if [ "$run_ok" = 1 ]; then
  st=$("${CENV[@]}" "$pkg/coral-update" status --json 2>&1)
  if grep -Eq '"unsupported": *"hub_managed"' <<<"$st"; then result "4 updater" PASS "coral-update ships; its status says this install is the hub's (hub_managed), so it offers no update to itself"
  else result "4 updater" FAIL "coral-update status does not say hub_managed: $(head -c 300 <<<"$st" | tr '\n' ' ')"; fi
else result "4 updater" FAIL "no package to run (item 1)"; fi

# ---- 5 stop ----
if [ -n "$srv" ] && kill -0 "$srv" 2>/dev/null; then
  kill -TERM "$srv" 2>/dev/null; rc=""
  for _ in $(seq 1 100); do if ! kill -0 "$srv" 2>/dev/null; then wait "$srv" 2>/dev/null; rc=$?; break; fi; sleep 0.2; done
  closed=$(curl -s -o /dev/null -w '%{http_code}' -m 3 "http://127.0.0.1:$PORT/api/health")
  if [ -n "$rc" ] && { [ "$rc" = 0 ] || [ "$rc" = 143 ]; } && [ "$closed" = 000 ]; then result "5 stop" PASS "SIGTERM: exit status $rc, port closed"
  else result "5 stop" FAIL "exit status [$rc], port answers [$closed]"; fi
else result "5 stop" FAIL "no running server to stop"; fi

echo; echo "smoke_macos_server: $(basename "$tarball")"
fails=0
for i in "${!NAMES[@]}"; do printf '  %-12s %-5s %s\n' "${NAMES[$i]}" "${STATES[$i]}" "${DETAILS[$i]}"; [ "${STATES[$i]}" = PASS ] || fails=$((fails + 1)); done
if [ "$fails" -ne 0 ]; then echo "smoke_macos_server: FAIL ($fails item(s))"; exit 1; fi
echo "smoke_macos_server: ok (all ${#NAMES[@]} items)"
