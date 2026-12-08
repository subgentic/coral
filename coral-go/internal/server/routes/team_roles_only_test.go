package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// #25144 (design #25133 section 4): on a team whose roles_only setting is on, an agent starts only the team's roles. An ad-hoc launch (one agent or a team) by the Orchestrator is refused with team_roles_only and the way to start a role;
// the role path (coral-board worker launch) is allowed; the Operator's own launch is never held; with the setting off an agent launches as before.
func TestARolesOnlyTeamsOrchestratorStartsOnlyItsRoles(t *testing.T) {
	setup := func(t *testing.T, rolesOnly bool) *orchRig {
		r := newOrchRig(t)
		r.usualBoard()
		code, _ := r.operatorGrant("Orchestrator", nil)
		require.Equal(t, http.StatusOK, code)
		ctx := context.Background()
		_, err := r.h.bs.SaveWorker(ctx, orchBoard, "", board.Worker{Name: "Proofreader", AgentType: "claude", WorkingDir: r.work}, false)
		require.NoError(t, err)
		_, err = r.h.bs.CreateTask(ctx, orchBoard, "Seed", "", "low", "Orchestrator")
		require.NoError(t, err)
		on := rolesOnly
		_, err = r.h.bs.UpdateBoardSettings(ctx, orchBoard, board.BoardSettingsUpdate{RolesOnly: &on})
		require.NoError(t, err)
		return r
	}
	adHoc := func(r *orchRig, tok string) (int, map[string]any) {
		b, _ := json.Marshal(map[string]any{"working_dir": r.work, "agent_type": "claude", "display_name": "Reviewer", "prompt": "Review.", "board_id": orchBoard})
		if tok == "" {
			return r.do("POST", "/api/sessions/launch", string(b), operatorClient, "")
		}
		return r.do("POST", "/api/sessions/launch", string(b), nil, tok)
	}
	t.Run("an agent's ad-hoc launch is refused and says how to start a role", func(t *testing.T) {
		r := setup(t, true)
		before := len(r.term.sentCommands())
		status, out := adHoc(r, r.tok["Orchestrator"])
		assert.Equal(t, http.StatusForbidden, status, "%v", out)
		assert.Equal(t, "team_roles_only", out["code"])
		assert.Contains(t, out["error"], "Proofreader")
		assert.Contains(t, out["error"], `coral-board worker launch "Proofreader" --task N`)
		assert.Len(t, r.term.sentCommands(), before, "nothing started")
	})
	t.Run("an agent's launch naming no board is refused too", func(t *testing.T) {
		r := setup(t, true)
		b, _ := json.Marshal(map[string]any{"working_dir": r.work, "agent_type": "claude", "display_name": "Reviewer", "prompt": "Review."})
		status, out := r.do("POST", "/api/sessions/launch", string(b), nil, r.tok["Orchestrator"])
		assert.Equal(t, http.StatusForbidden, status, "seated on the team: %v", out)
		assert.Equal(t, "team_roles_only", out["code"])
	})
	t.Run("an agent's team launch is refused", func(t *testing.T) {
		r := setup(t, true)
		b, _ := json.Marshal(map[string]any{"board_id": orchBoard, "working_dir": r.work, "agents": []map[string]any{{"name": "Reviewer", "agent_type": "claude", "prompt": "Review."}}})
		status, out := r.do("POST", "/api/sessions/launch-team", string(b), nil, r.tok["Orchestrator"])
		assert.Equal(t, http.StatusForbidden, status, "%v", out)
		assert.Equal(t, "team_roles_only", out["code"])
	})
	t.Run("the role path starts the role", func(t *testing.T) {
		r := setup(t, true)
		status, out := r.do("POST", "/api/board/"+orchBoard+"/workers/Proofreader/launch", `{}`, nil, r.tok["Orchestrator"])
		assert.Equal(t, http.StatusOK, status, "%v", out)
		assert.Equal(t, "Proofreader", out["worker"])
	})
	t.Run("the Operator's launch is never held", func(t *testing.T) {
		r := setup(t, true)
		status, out := adHoc(r, "")
		assert.Equal(t, http.StatusOK, status, "%v", out)
	})
	t.Run("a request cannot carry the role path's exemption", func(t *testing.T) {
		r := setup(t, true)
		b, _ := json.Marshal(map[string]any{"working_dir": r.work, "agent_type": "claude", "display_name": "Reviewer", "prompt": "Review.", "board_id": orchBoard, "worker_launch": true})
		status, out := r.do("POST", "/api/sessions/launch", string(b), nil, r.tok["Orchestrator"])
		assert.Equal(t, http.StatusForbidden, status, "%v", out)
		assert.Equal(t, "team_roles_only", out["code"])
	})
	t.Run("off: an agent launches as before", func(t *testing.T) {
		r := setup(t, false)
		status, out := adHoc(r, r.tok["Orchestrator"])
		assert.Equal(t, http.StatusOK, status, "%v", out)
	})
}

// roles_only is off by default, and a change is stored and read back.
func TestRolesOnlyIsOffByDefaultAndStored(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	ctx := context.Background()
	st, err := r.h.bs.GetBoardSettings(ctx, orchBoard)
	require.NoError(t, err)
	assert.False(t, st.RolesOnly, "off by default")
	on := true
	st, err = r.h.bs.UpdateBoardSettings(ctx, orchBoard, board.BoardSettingsUpdate{RolesOnly: &on})
	require.NoError(t, err)
	assert.True(t, st.RolesOnly)
	st, err = r.h.bs.GetBoardSettings(ctx, orchBoard)
	require.NoError(t, err)
	assert.True(t, st.RolesOnly)
}
