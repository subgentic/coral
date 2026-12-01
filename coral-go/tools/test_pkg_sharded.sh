#!/bin/sh
# Runs one package's tests as N processes at once (task #23485): the package is compiled once, its top-level tests are dealt out
# round-robin, and each shard runs its share in its own process (its own globals, its own private temp folder). internal/server/routes
# takes 25 to 33 minutes run as one process, mostly one test after another on a machine that is a quarter used.
#   tools/test_pkg_sharded.sh <package> <shards> [go test build flags, e.g. -tags fts5]
# Run from coral-go. -test.paniconexit0 is what go test passes and what makes testtemp give each process its private temp, home and data folder: without it the shards share the real ones. Exit 0 only when every shard passed. SHARD_TIMEOUT (default 40m) is each shard's own test timeout.
set -u
pkg=$1
n=$2
shift 2
dir=$(mktemp -d) || exit 2
trap 'rm -rf "$dir"' EXIT
go test -c "$@" -o "$dir/t.test" "$pkg" || exit 2
pkgdir=$(go list -f '{{.Dir}}' "$@" "$pkg") || exit 2
cd "$pkgdir" || exit 2 # a test binary runs in its package folder, as go test does, so testdata paths resolve
"$dir/t.test" -test.list '^(Test|Example)' | grep -E '^(Test|Example)' > "$dir/all.txt"
total=$(wc -l < "$dir/all.txt")
awk -v n="$n" -v d="$dir" '{ k = NR % n; f = d "/shard" k; printf "%s%s", (seen[k]++ ? "|" : ""), $0 > f }' "$dir/all.txt"
i=0
while [ "$i" -lt "$n" ]; do
	if [ -s "$dir/shard$i" ]; then
		( t0=$(date +%s); "$dir/t.test" -test.paniconexit0 -test.run "^($(cat "$dir/shard$i"))\$" -test.timeout "${SHARD_TIMEOUT:-40m}" > "$dir/out$i.txt" 2>&1; echo $? > "$dir/code$i"; echo $(( $(date +%s) - t0 )) > "$dir/secs$i" ) &
	fi
	i=$((i + 1))
done
wait
rc=0
i=0
while [ "$i" -lt "$n" ]; do
	if [ -s "$dir/shard$i" ]; then
		c=$(cat "$dir/code$i")
		echo "shard $i: exit $c after $(cat "$dir/secs$i") s: $(tail -n 3 "$dir/out$i.txt" | tr '\n' ' ')"
		if [ "$c" != 0 ]; then
			rc=1
			grep -B30 -E '^--- FAIL' "$dir/out$i.txt" | cut -c1-300 | head -150
		fi
	fi
	i=$((i + 1))
done
echo "$total tests in $n shards: exit $rc"
exit $rc
