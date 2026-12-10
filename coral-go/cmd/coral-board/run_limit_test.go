package main

import (
	"testing"
	"time"
)

func TestRunLimit(t *testing.T) {
	cases := []struct {
		command string
		asked   time.Duration
		want    time.Duration
	}{
		{"cd coral-go && go test -tags 'dev fts5' -timeout 45m ./internal/ptymanager/", 0, 55 * time.Minute},
		{"sh -c \"cd coral-go && go test -timeout=30m ./a && go test -timeout 20m ./b\"", 0, 60 * time.Minute},
		{"go test -test.timeout 5m ./x", 0, 15 * time.Minute},
		{"go test -timeout 0 ./x", 0, runHardLimit},                      // no timeout in go test: the cap
		{"go test -timeout 3h ./x", 0, runHardLimit},                     // never past the cap
		{"node run_cdp_suites.mjs --only x", 0, runHardLimit},            // no go test: the cap
		{"coral-board resource claim x --timeout 30m", 0, runHardLimit},  // --timeout is not go test's -timeout
		{"go test -timeout 45m ./x", 20 * time.Minute, 20 * time.Minute}, // asked wins
		{"go test ./x", 5 * time.Hour, runHardLimit},                     // asked, capped
	}
	for _, c := range cases {
		if got := runLimit(c.command, c.asked); got != c.want {
			t.Errorf("runLimit(%q, %s) = %s, want %s", c.command, c.asked, got, c.want)
		}
	}
}
