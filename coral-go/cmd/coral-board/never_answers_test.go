package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
)

// A server that accepts the connection and never answers must not hold any command past CORAL_TIMEOUT (task #26889: a bare
// `coral-board wake` on an unsubscribed shell sat 31 h in the session lookup, which had no timeout). Each command ends with the
// timeout exit code (4) and says CORAL_TIMEOUT. Run as subprocesses, so the exit code is real: a command still waiting is killed by the helper after 60 s and ends with -1.
func TestCommandsEndWithinTheTimeoutWhenTheServerNeverAnswers(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-release }))
	defer srv.Close()
	defer close(release)

	cases := map[string]struct {
		subscribed bool
		args       []string
	}{
		"wake, no board state (the session lookup)": {false, []string{"wake", "Someone"}},
		"sleep, no board state":                     {false, []string{"sleep", "Someone"}},
		"peek":                                      {true, []string{"peek", "Someone"}},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			if c.subscribed {
				dir = subscribedDataDir(t, srv.URL)
			}
			res := runBoardEnv(t, srv.URL, dir, []string{"CORAL_TIMEOUT=1s"}, c.args...)
			assert.Equal(t, 4, res.code, "stderr %q", res.stderr)
			assert.Contains(t, res.stderr, "did not answer within 1s")
			assert.Contains(t, res.stderr, "CORAL_TIMEOUT")
		})
	}
}
