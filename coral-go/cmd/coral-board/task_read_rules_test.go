package main

import (
	"github.com/stretchr/testify/require"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestTaskReadsPutTheWorkBeforeOptionalRules(t *testing.T) {
	isolateBoardEnv(t)
	t.Setenv("CORAL_SUBSCRIBER_ID", "Dev")
	saveState(&boardState{Project: "team", JobTitle: "Dev"})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"id":7,"revision":1,"priority":"high","status":"in_progress","title":"Fix the button","body":"Keep the button reachable.","workflow":{"instructions":"TEAM RULE SENTINEL","effective_instructions":"TEAM RULE SENTINEL","team_mode":{"instructions":"TEAM RULE SENTINEL"},"artifacts":[{"name":"Evidence","uri":"coral://artifacts/abc"}]}}`))
	}))
	defer srv.Close()
	serverURL = srv.URL
	old := os.Args
	t.Cleanup(func() { os.Args = old })
	for _, verb := range []string{"current", "detail"} {
		for _, rules := range []bool{false, true} {
			os.Args = []string{"coral-board", "task", verb}
			if verb == "detail" {
				os.Args = append(os.Args, "7")
			}
			if rules {
				os.Args = append(os.Args, "--rules")
			}
			out := captureStdout(t, cmdTask)
			require.True(t, strings.HasPrefix(out, "Task #7"), out)
			require.Contains(t, out, "Keep the button reachable.")
			require.Contains(t, out, "Evidence", "result inputs must stay available")
			if rules {
				require.Equal(t, 1, strings.Count(out, "TEAM RULE SENTINEL"), out)
			} else {
				require.NotContains(t, out, "TEAM RULE SENTINEL")
			}
		}
	}
}
