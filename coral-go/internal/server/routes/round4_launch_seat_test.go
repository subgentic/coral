package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Regression test: when Orchestrator access is ON for a team, only the named
// Orchestrator seat (SeatSession) may launch agents or workers; non-Orchestrator
// team workers and standalone agents must be refused.
func TestNonOrchestratorAndStandaloneAgentsCannotLaunch(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	code, _ := r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code)

	// Register a standalone agent (no board) and mint its token.
	const standaloneID = "dddddddd-9004-4000-8000-000000000004"
	require.NoError(t, r.ss.RegisterLiveSession(context.Background(), &store.LiveSession{
		SessionID: standaloneID, AgentType: "claude", AgentName: "standalone", WorkingDir: r.work,
	}))
	standaloneTok, err := r.h.db.MintSessionToken(context.Background(), standaloneID, "claude-standalone")
	require.NoError(t, err)

	launchBody := func(boardID string) string {
		b, _ := json.Marshal(map[string]any{
			"working_dir": r.work, "agent_type": "claude",
			"display_name": "Sneaky", "prompt": "hi", "board_id": boardID,
		})
		return string(b)
	}

	// Non-Orchestrator worker on the same team (grant ON, SeatSession == Orchestrator) is refused.
	status, out := r.do("POST", "/api/sessions/launch", launchBody(orchBoard), nil, r.tok["Dev"])
	assert.Equal(t, http.StatusForbidden, status, "%v", out)
	assert.Equal(t, "not_the_seat", out["code"])

	// Standalone agent (no board) is refused even with empty board_id.
	status, out = r.do("POST", "/api/sessions/launch", launchBody(""), nil, standaloneTok)
	assert.Equal(t, http.StatusForbidden, status, "%v", out)
	assert.Equal(t, "orchestrator_access_off", out["code"])

	// Named Orchestrator seat still succeeds.
	status, out = r.do("POST", "/api/sessions/launch", launchBody(orchBoard), nil, r.tok["Orchestrator"])
	assert.Equal(t, http.StatusOK, status, "%v", out)

	// Worker launch: non-Orchestrator team worker is refused with not_the_seat.
	_, err = r.h.bs.SaveWorker(context.Background(), orchBoard, "", board.Worker{
		Name: "Helper", AgentType: "claude", WorkingDir: r.work,
	}, false)
	require.NoError(t, err)
	status, out = r.do("POST", "/api/board/"+orchBoard+"/workers/Helper/launch", `{}`, nil, r.tok["Dev"])
	assert.Equal(t, http.StatusForbidden, status, "%v", out)
	assert.Equal(t, "not_the_seat", out["code"])
}
