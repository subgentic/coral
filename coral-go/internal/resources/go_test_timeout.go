package resources

import (
	"regexp"
	"strings"
)

// GoTestTimeout is the -timeout a queued go test gets when its command has none: go test stops a package at 10 minutes by default, and internal/server/routes needs 25 to 32 (task #25358). It is the
// Makefile's TEST_TIMEOUT (coral-go/Makefile): the one value, held there; a test fails when the two differ.
const GoTestTimeout = "60m"

// goTestStart matches a `go test` that starts a command: at the start of the line or after && ; | ( a line break or an opening quote, with any VAR=value words before it.
var goTestStart = regexp.MustCompile(`(^|[;&|(\n"'] *)((?:[A-Za-z_][A-Za-z0-9_]*=[^\s"']+ +)*)go test\b`)

// ownTimeout is a go test's own timeout flag, in either spelling (a regexp, not a flag this command reads: the flag census counts quoted option words).
var ownTimeout = regexp.MustCompile(`\s--?timeout\b`)

// WithGoTestTimeout adds `-timeout 60m` to each go test of command that has no -timeout of its own (an explicit one, in either spelling, is kept as given). added says whether it changed anything.
func WithGoTestTimeout(command string) (out string, added bool) {
	locs := goTestStart.FindAllStringIndex(command, -1)
	var b strings.Builder
	last := 0
	for _, loc := range locs {
		end := loc[1]
		rest := command[end:]
		if i := strings.IndexAny(rest, ";&|\n"); i >= 0 {
			rest = rest[:i]
		}
		if ownTimeout.MatchString(rest) {
			continue
		}
		b.WriteString(command[last:end])
		b.WriteString(" -timeout " + GoTestTimeout)
		last, added = end, true
	}
	b.WriteString(command[last:])
	return b.String(), added
}
