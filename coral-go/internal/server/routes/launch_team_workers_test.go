package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25214 (design #25133 slice 6): the New team dialog's Workers tab sends the team's workers with the launch. They are saved on the new board before its first member starts, roles_only is on
// only when the Operator turned the switch on, only the Operator may send them, and a bad one refuses the launch before anything is written.
func TestLaunchTeamSavesTheTeamsWorkers(t *testing.T) {
	launch := func(r *orchRig, name string, extra map[string]any, tok string) (int, map[string]any) {
		body := map[string]any{"board_name": name, "working_dir": r.work, "agent_type": "claude", "agents": []map[string]any{{"name": "Orchestrator", "agent_type": "claude", "prompt": "Lead."}}}
		for k, v := range extra {
			body[k] = v
		}
		b, _ := json.Marshal(body)
		if tok == "" {
			return r.do("POST", "/api/sessions/launch-team", string(b), operatorClient, "")
		}
		return r.do("POST", "/api/sessions/launch-team", string(b), nil, tok)
	}
	workers := func(r *orchRig) []map[string]any {
		return []map[string]any{
			{"name": "Developer", "role": "Lead Developer", "purpose": "code tasks", "agent_type": "claude", "working_dir": r.work},
			{"name": "Docs reviewer", "purpose": "reviews", "agent_type": "claude", "working_dir": r.work, "capabilities": map[string]any{"allow": []string{"file_read"}, "deny": []string{"shell"}}},
		}
	}
	ctx := context.Background()
	t.Run("the Operator's launch saves them; the switch off leaves roles_only off", func(t *testing.T) {
		r := newOrchRig(t)
		status, out := launch(r, "wk-off", map[string]any{"workers": workers(r)}, "")
		require.Equal(t, http.StatusOK, status, "%v", out)
		got, err := r.h.bs.ListWorkers(ctx, out["board_id"].(string))
		require.NoError(t, err)
		require.Len(t, got, 2)
		names := map[string]bool{}
		for _, w := range got {
			names[w.Name] = true
			if w.Name == "Docs reviewer" {
				require.NotNil(t, w.Capabilities, "what a worker may use is kept")
				assert.Equal(t, []string{"file_read"}, w.Capabilities.Allow)
				assert.Equal(t, []string{"shell"}, w.Capabilities.Deny)
			}
		}
		assert.True(t, names["Developer"] && names["Docs reviewer"], "%v", names)
		st, err := r.h.bs.GetBoardSettings(ctx, out["board_id"].(string))
		require.NoError(t, err)
		assert.False(t, st.RolesOnly, "off by default (the Operator's note on the mock)")
	})
	t.Run("the switch on turns roles_only on", func(t *testing.T) {
		r := newOrchRig(t)
		status, out := launch(r, "wk-on", map[string]any{"workers": workers(r), "roles_only": true}, "")
		require.Equal(t, http.StatusOK, status, "%v", out)
		st, err := r.h.bs.GetBoardSettings(ctx, out["board_id"].(string))
		require.NoError(t, err)
		assert.True(t, st.RolesOnly)
	})
	t.Run("no workers: the switch alone holds the team to nothing, so it stays off", func(t *testing.T) {
		r := newOrchRig(t)
		status, out := launch(r, "wk-none", map[string]any{"roles_only": true}, "")
		require.Equal(t, http.StatusOK, status, "%v", out)
		st, err := r.h.bs.GetBoardSettings(ctx, out["board_id"].(string))
		require.NoError(t, err)
		assert.False(t, st.RolesOnly)
	})
	t.Run("an agent's token cannot give a team workers", func(t *testing.T) {
		r := newOrchRig(t)
		r.usualBoard()
		before := len(r.term.sentCommands())
		status, out := launch(r, "wk-agent", map[string]any{"workers": workers(r), "board_id": orchBoard}, r.tok["Orchestrator"])
		assert.Equal(t, http.StatusForbidden, status, "%v", out)
		assert.Equal(t, "operator_only", out["code"])
		assert.Len(t, r.term.sentCommands(), before, "nothing started")
		got, _ := r.h.bs.ListWorkers(ctx, orchBoard)
		assert.Empty(t, got)
	})
	t.Run("a bad worker refuses the launch before anything is written", func(t *testing.T) {
		r := newOrchRig(t)
		before := len(r.term.sentCommands())
		ws := workers(r)
		ws[1]["name"] = "Developer"
		status, out := launch(r, "wk-bad", map[string]any{"workers": ws}, "")
		assert.Equal(t, http.StatusBadRequest, status, "%v", out)
		assert.Equal(t, "bad_worker", out["code"])
		assert.Len(t, r.term.sentCommands(), before, "nothing started")
		got, _ := r.h.bs.ListWorkers(ctx, "wk-bad")
		assert.Empty(t, got)
	})
}
