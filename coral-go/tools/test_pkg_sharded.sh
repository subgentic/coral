#!/bin/sh
# Runs each package's tests as N processes at once (task #23485): the package is compiled once, its top-level tests are dealt out
# round-robin, and each shard runs its share in its own process (its own globals, its own private temp folder). internal/server/routes
# takes 25 to 33 minutes run as one process, mostly one test after another on a machine that is a quarter used.
#   tools/test_pkg_sharded.sh "<package ...>" <shards> [go test build flags, e.g. -tags fts5]
# Run from coral-go. -test.paniconexit0 is what go test passes and what makes testtemp give each process its private temp, home and data folder: without it the shards share the real ones. Exit 0 only when every shard passed. SHARD_TIMEOUT (default 40m) is each shard's own test timeout. SHARD_ONLY=<n> runs only shard n (not the alone phase), to look at one failing shard again. SHARD_SHORT=1 runs the tests with -test.short.
set -u
if [ "$#" -lt 2 ]; then
 echo 'usage: test_pkg_sharded.sh "<package ...>" <shards> [go test build flags]' >&2
 exit 2
fi
pkg=$1
n=$2
shift 2
case "$n" in ''|*[!0-9]*|0) echo 'shards must be a positive integer' >&2; exit 2 ;; esac
# Package patterns are expanded by Go, never by the shell. Preserve the remaining
# arguments verbatim so a multi-word tag value reaches every package unchanged.
set -f
packages=$(go list "$@" $pkg) || exit 2
set +f
count=$(printf '%s\n' "$packages" | grep -c .)
[ "$count" -gt 0 ] || { echo 'no packages selected' >&2; exit 2; }
if [ "$count" -gt 1 ]; then
 rc=0
 for target in $packages; do
  started=$(date +%s)
  sh "$0" "$target" "$n" "$@"
  code=$?
  echo "package $target: exit $code after $(( $(date +%s) - started )) s"
  [ "$code" = 0 ] || rc=1
 done
 exit "$rc"
fi
pkg=$packages
files=$(go list -f '{{len .TestGoFiles}} {{len .XTestGoFiles}}' "$@" "$pkg") || exit 2
if [ "$files" = '0 0' ]; then
 echo "package $pkg: no test files"
 exit 0
fi
dir=$(mktemp -d) || exit 2
trap 'rm -rf "$dir"' EXIT
go test -c "$@" -o "$dir/t.test" "$pkg" || exit 2
pkgdir=$(go list -f '{{.Dir}}' "$@" "$pkg") || exit 2
cd "$pkgdir" || exit 2 # a test binary runs in its package folder, as go test does, so testdata paths resolve
"$dir/t.test" -test.list '^(Test|Example|Fuzz)' | grep -E '^(Test|Example|Fuzz)' > "$dir/all.txt"
# A test whose comment line above it says "// shard: alone" tells time on the wall clock (a budget, a goal, a grace period): it runs last, in one process with nothing else running, so
# the load of the other shards cannot fail it. It is not skipped and its bound is not widened.
awk 'FNR == 1 { mark = 0 } /^\/\/ shard: alone/ { mark = 1; next } /^func (Test|Example|Fuzz)[A-Za-z0-9_]*\(/ { if (mark) { sub(/^func /, ""); sub(/\(.*/, ""); print }; mark = 0; next } { mark = 0 }' ./*_test.go | sort > "$dir/alone.txt"
grep -v -x -F -f "$dir/alone.txt" "$dir/all.txt" > "$dir/rest.txt" || true
total=$(wc -l < "$dir/all.txt")
awk -v n="$n" -v d="$dir" '{ k = NR % n; f = d "/shard" k; printf "%s%s", (seen[k]++ ? "|" : ""), $0 > f }' "$dir/rest.txt"
i=0
while [ "$i" -lt "$n" ]; do
	if [ -s "$dir/shard$i" ] && { [ -z "${SHARD_ONLY:-}" ] || [ "$SHARD_ONLY" = "$i" ]; }; then
		( t0=$(date +%s); "$dir/t.test" -test.paniconexit0 ${SHARD_TIMES:+-test.v} ${SHARD_SHORT:+-test.short} -test.run "^($(cat "$dir/shard$i"))\$" -test.timeout "${SHARD_TIMEOUT:-40m}" > "$dir/out$i.txt" 2>&1; echo $? > "$dir/code$i"; echo $(( $(date +%s) - t0 )) > "$dir/secs$i" ) &
	fi
	i=$((i + 1))
done
wait
if [ -s "$dir/alone.txt" ] && [ -z "${SHARD_ONLY:-}" ]; then
	t0=$(date +%s)
	"$dir/t.test" -test.paniconexit0 ${SHARD_TIMES:+-test.v} ${SHARD_SHORT:+-test.short} -test.run "^($(paste -s -d'|' "$dir/alone.txt"))\$" -test.timeout "${SHARD_TIMEOUT:-40m}" > "$dir/outA.txt" 2>&1
	ca=$?
	echo "alone ($(wc -l < "$dir/alone.txt") tests): exit $ca after $(( $(date +%s) - t0 )) s: $(tail -n 3 "$dir/outA.txt" | tr '\n' ' ')"
	if [ "$ca" != 0 ]; then grep -B30 -E '^--- FAIL' "$dir/outA.txt" | cut -c1-300 | head -100; fi
fi
rc=0
[ "${ca:-0}" = 0 ] || rc=1
i=0
while [ "$i" -lt "$n" ]; do
	if [ -s "$dir/shard$i" ] && { [ -z "${SHARD_ONLY:-}" ] || [ "$SHARD_ONLY" = "$i" ]; }; then
		c=$(cat "$dir/code$i")
		echo "shard $i: exit $c after $(cat "$dir/secs$i") s: $(tail -n 3 "$dir/out$i.txt" | tr '\n' ' ')"
		if [ "$c" != 0 ]; then
			rc=1
			grep -B30 -E '^--- FAIL' "$dir/out$i.txt" | cut -c1-300 | head -150
			# a timeout or a crash prints no FAIL line: show the panic, the tests that were running, and the stacks that are in test code
			grep -E -A6 '^(panic:|fatal error:)|^\s+running tests:' "$dir/out$i.txt" | cut -c1-300 | head -40
			grep -E -B4 '_test\.go:[0-9]+' "$dir/out$i.txt" | cut -c1-300 | head -120
		fi
	fi
	i=$((i + 1))
done
# SHARD_TIMES=<n>: also print the n slowest tests (-test.v), to see what to cut
if [ -n "${SHARD_TIMES:-}" ]; then
	cat "$dir"/out*.txt | grep -E '^--- (PASS|FAIL): ' | sed -E 's/^--- (PASS|FAIL): ([^ ]+) \(([0-9.]+)s\)/\3 \2/' | sort -rn | head -n "$SHARD_TIMES"
fi
# each kind it ran, so a kind that is dropped shows as a count of 0 (Fuzz seed tests were left out once, #23645)
nt=$(grep -c '^Test' "$dir/all.txt"); ne=$(grep -c '^Example' "$dir/all.txt"); nf=$(grep -c '^Fuzz' "$dir/all.txt")
echo "$total tests in $n shards ($nt Test, $ne Example, $nf Fuzz): exit $rc"
exit $rc
