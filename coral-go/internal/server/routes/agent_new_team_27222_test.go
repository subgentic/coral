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

// #27222 (Security MUST 1 on design #27149): an agent's launch puts agents only on its own team's board, or on none. It never starts, renames or names another computer's team, whether it has a team or not.
func TestAnAgentsLaunchNeverStartsATeam(t *testing.T) {
	setup := func(t *testing.T) *orchRig {
		r := newOrchRig(t)
		r.usualBoard()
		code, _ := r.operatorGrant("Orchestrator", nil)
		require.Equal(t, http.StatusOK, code)
		r.seat("Loner", "Developer", "", "claude", false, 4)
		return r
	}
	send := func(r *orchRig, route, who string, extra map[string]any) (int, map[string]any) {
		req := map[string]any{"working_dir": r.work}
		if route == "launch-team" {
			req["agents"] = []map[string]any{{"name": "Reviewer", "agent_type": "claude", "prompt": "Review."}}
		} else {
			req["agent_type"], req["display_name"], req["prompt"] = "claude", "Reviewer", "Review."
		}
		for k, v := range extra {
			req[k] = v
		}
		b, _ := json.Marshal(req)
		if who == "" {
			return r.do("POST", "/api/sessions/"+route, string(b), operatorClient, "")
		}
		return r.do("POST", "/api/sessions/"+route, string(b), nil, r.tok[who])
	}
	teamsNamed := func(r *orchRig, name string) int {
		boards, err := r.h.bs.BoardsLabelledForLaunch(context.Background(), name)
		require.NoError(t, err)
		return len(boards)
	}
	refusals := map[string]map[string]any{
		"a new team's name":        {"board_name": "fresh"},
		"a new board by new_board": {"board_name": "fresh", "new_board": true},
		"new_board with an id":     {"board_id": orchBoard, "new_board": true},
		"rename_old_board":         {"board_name": "fresh", "rename_old_board": true},
		"another computer's team":  {"board_name": "fresh", "board_server": "mini"},
		"another computer, by id":  {"board_id": orchBoard, "board_server": "mini"},
	}
	for _, route := range []string{"launch", "launch-team"} {
		for _, who := range []string{"Orchestrator", "Dev2", "Loner"} {
			for name, extra := range refusals {
				t.Run(route+"/"+who+": "+name+" is refused", func(t *testing.T) {
					r := setup(t)
					before := len(r.term.sentCommands())
					status, out := send(r, route, who, extra)
					assert.Equal(t, http.StatusForbidden, status, "%v", out)
					assert.Equal(t, "forbidden_for_agent", out["code"])
					assert.Zero(t, teamsNamed(r, "fresh"), "no board was made")
					assert.Len(t, r.term.sentCommands(), before, "no agent was started")
				})
			}
		}
		t.Run(route+": an agent on no board cannot join a team", func(t *testing.T) {
			r := setup(t)
			status, out := send(r, route, "Loner", map[string]any{"board_id": orchBoard})
			assert.NotEqual(t, http.StatusOK, status, "%v", out)
		})
		t.Run(route+": the agent's own team still works", func(t *testing.T) {
			r := setup(t)
			status, out := send(r, route, "Orchestrator", map[string]any{"board_id": orchBoard})
			assert.Equal(t, http.StatusOK, status, "%v", out)
		})
		t.Run(route+": the Operator still starts a team", func(t *testing.T) {
			r := setup(t)
			status, out := send(r, route, "", map[string]any{"board_name": "fresh"})
			assert.Equal(t, http.StatusOK, status, "%v", out)
			assert.Equal(t, 1, teamsNamed(r, "fresh"))
		})
	}
}

// ownTeam makes a team with Orchestrator access on and puts the calling agent's live row on it: since #27222 an agent's launch starts no team, so a test of what an agent's launch does names the agent's own.
func ownTeam(t testing.TB, ss *store.SessionStore, bs *board.Store, sid, name string) string {
	t.Helper()
	ctx := context.Background()
	b, err := bs.CreateBoard(ctx, name, "Operator")
	require.NoError(t, err)
	_, err = bs.SeedOrchGrant(ctx, b.ID, sid) // the seat is a session id, as a team the Operator launched records it (an agent starting agents must be that seat)
	require.NoError(t, err)
	ls, err := ss.GetLiveSession(ctx, sid)
	require.NoError(t, err)
	require.NotNil(t, ls, "the calling agent has a live row")
	ls.BoardName = &b.ID
	require.NoError(t, ss.RegisterLiveSession(ctx, ls))
	return b.ID
}

// onOwnTeam turns a launch body that would start a team into one for the calling agent's own.
func onOwnTeam(t testing.TB, ss *store.SessionStore, bs *board.Store, sid string, body map[string]any) {
	t.Helper()
	name, _ := body["board_name"].(string)
	body["board_id"] = ownTeam(t, ss, bs, sid, name)
	delete(body, "new_board")
}
