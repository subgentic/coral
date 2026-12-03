package routes

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

// #24057: the first-team payload's explicit Default must not hide Codex's
// asking flags. The live row must report the mode the command actually uses.
func TestFirstTeamLiveRowReportsAskingMode(t *testing.T) {
	for _, typ := range []string{"claude", "codex"} {
		t.Run(typ, func(t *testing.T) {
			r := newTrustRig(t)
			member := map[string]any{"name": "Orchestrator", "agent_type": typ, "permission_mode": "default"}
			want := "default"
			if typ == "codex" {
				member["flags"] = []string{"--permission-mode", "acceptEdits"}
				want = "acceptEdits"
			}
			body, err := json.Marshal(map[string]any{"board_name": "demo-team", "working_dir": filepath.Join(r.home, "coral-home", "demo-team"), "create_dir": true, "agent_type": typ, "agents": []any{member}})
			require.NoError(t, err)
			rec := httptest.NewRecorder()
			r.h.LaunchTeam(rec, httptest.NewRequest(http.MethodPost, "/api/sessions/launch-team", bytes.NewReader(body)))
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var reply struct {
				Agents []struct {
					SessionID string `json:"session_id"`
					Error     string `json:"error"`
				} `json:"agents"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &reply))
			require.Len(t, reply.Agents, 1)
			require.Empty(t, reply.Agents[0].Error)
			require.NotEmpty(t, reply.Agents[0].SessionID)
			server := httptest.NewServer(http.HandlerFunc(r.h.List))
			defer server.Close()
			require.Equal(t, want, listedRow(t, server, reply.Agents[0].SessionID)["permission_mode"])
		})
	}
}
