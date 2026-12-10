package main

import (
	"regexp"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/heavy"
)

// A held run is stopped at its limit (#25459): a go test hung past its own -timeout at 0% CPU for
// over an hour on this Mac and kept a test machine's slot until it was killed by hand.

// runHardLimit is the longest any run may hold a slot: the same cap a run sent to another machine has.
var runHardLimit = time.Duration(heavy.DefaultSeconds) * time.Second

// runLimitGrace is the time past its go test -timeout values a run gets: building, and go test's own minute to stop a package.
const runLimitGrace = 10 * time.Minute

// runLimitExit is the exit code of a run stopped at its limit, as timeout(1) gives.
const runLimitExit = 124

var goTestTimeoutFlag = regexp.MustCompile(`(?:^|[\s"'])-(?:test\.)?timeout(?:=|\s+)(["']?)([^\s"']+)`)

// runLimit is how long a run may take: what was asked (at most runHardLimit), else the sum of the
// command's go test -timeout values plus runLimitGrace, else (no -timeout, or -timeout 0) runHardLimit.
func runLimit(command string, asked time.Duration) time.Duration {
	if asked > 0 {
		return min(asked, runHardLimit)
	}
	var sum time.Duration
	for _, m := range goTestTimeoutFlag.FindAllStringSubmatch(command, -1) {
		d, err := time.ParseDuration(strings.TrimSpace(m[2]))
		if err != nil || d <= 0 {
			return runHardLimit
		}
		sum += d
	}
	if sum == 0 || sum+runLimitGrace > runHardLimit {
		return runHardLimit
	}
	return sum + runLimitGrace
}
