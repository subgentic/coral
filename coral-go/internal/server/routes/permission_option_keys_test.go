package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/store"
)

// Every numbered Claude choice must retain its CLI number, including standing permissions.
func TestPermissionOptionKeysClaude(t *testing.T) {
	for n := 1; n <= 4; n++ {
		t.Run(strconv.Itoa(n), func(t *testing.T) {
			server, _, term, ss := setupSessionsTestServer(t)
			const sid = "00000000-0000-0000-0000-000000026416"
			const name = "claude-permission-keys"
			require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: name, WorkingDir: "/tmp/test"}))
			term.addSession(name, "/tmp/test")
			fastPromptChecks(t)
			term.outputs[name] = screenPermission
			term.onRaw = func(string) {
				term.mu.Lock()
				defer term.mu.Unlock()
				term.outputs[name] = screenIdleList
			}
			screen, ok := parsePromptScreen(screenPermission)
			require.True(t, ok)
			require.Len(t, screen.Options, 4)
			b, err := json.Marshal(map[string]any{"n": n, "label": screen.Options[n-1].Label, "session_id": sid, "agent_type": "claude"})
			require.NoError(t, err)
			resp, err := postAsDashboard(server.URL+"/api/sessions/live/"+name+"/answer-prompt", "application/json", bytes.NewReader(b))
			require.NoError(t, err)
			defer resp.Body.Close()
			require.Equal(t, http.StatusOK, resp.StatusCode)
			term.mu.Lock()
			defer term.mu.Unlock()
			assert.Equal(t, []string{strconv.Itoa(n)}, term.raw[name])
			assert.Empty(t, term.arrows[name])
		})
	}
}
