package routes

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

var startedClaude = regexp.MustCompile(`--session-id '?([0-9a-f-]{36})'? --settings '?(\S+\.json)'?`)

// startedWith is the start command typed for the restarted agent: it carries a new, non-empty session id and settings file.
func restartCommandTyped(t *testing.T, r *orchRig, oldID string) (id, settings string) {
	t.Helper()
	r.term.mu.Lock()
	defer r.term.mu.Unlock()
	for _, c := range r.term.sentOrder {
		if m := startedClaude.FindStringSubmatch(c); m != nil {
			return m[1], m[2]
		}
	}
	t.Fatalf("no start command with a session id and settings file was typed; sent: %q", r.term.sentOrder)
	return "", ""
}

func TestARestartStartsTheAgentWithANewSessionIDAndASettingsFileNowAndWhenIdle(t *testing.T) {
	for _, queued := range []bool{false, true} {
		name := "now"
		if queued {
			name = "when idle"
		}
		t.Run(name, func(t *testing.T) {
			r := newOrchRig(t)
			r.usualBoard()
			code, _ := r.operatorGrant("Orchestrator", nil)
			require.Equal(t, http.StatusOK, code)
			old := r.sid["Dev2"]
			if queued {
				prev := restartIdleEvery
				restartIdleEvery = 20 * time.Millisecond
				t.Cleanup(func() { restartIdleEvery = prev })
				bash := "Bash"
				_, err := r.h.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{AgentName: "Dev2", SessionID: &old, EventType: "tool_use", ToolName: &bash, Summary: "Bash", RefID: &bash, CreatedAt: time.Now().UTC().Add(-30 * time.Second).Format(store.ISOFormat)})
				require.NoError(t, err)
				code, out := r.do("POST", "/api/board/"+orchBoard+"/agents/Dev2/restart?when_idle=1", "", nil, r.tok["Orchestrator"])
				require.Equal(t, http.StatusOK, code, "%v", out)
				_, err = r.h.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{AgentName: "Dev2", SessionID: &old, EventType: "stop", Summary: "stop", CreatedAt: time.Now().UTC().Format(store.ISOFormat)})
				require.NoError(t, err)
				require.Eventually(t, func() bool { return !r.liveSessionIDs()[old] }, 5*time.Second, 20*time.Millisecond)
				require.Eventually(t, func() bool { return r.boardSaid("[Coral] Orchestrator restarted Dev2") }, 5*time.Second, 20*time.Millisecond, "the queued restart finished")
			} else {
				code, out := r.agentPost("Orchestrator", "restart", "Dev2", "")
				require.Equal(t, http.StatusOK, code, "%v", out)
			}
			id, settings := restartCommandTyped(t, r, old)
			assert.NotEqual(t, old, id, "a new session id")
			assert.True(t, r.liveSessionIDs()[id], "the new session is the live one")
			assert.False(t, strings.TrimSpace(settings) == "", "a settings file")
		})
	}
}
