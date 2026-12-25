package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29395 (Hub #29389 Slice E): a server collaborator's agent and team controls are rows of the Operator's Activity under collab:<id>; attribution only. The router is the real middleware and the
// real recorder with a handler that answers a fixed status, so the test is about what is recorded and for whom, never about what the control does.
func collabActionsRouter(h *BoardHandler, status *int) http.Handler {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorHub, Name: "Operator"})
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub)))
		})
	})
	r.Use(ActivityRecorder(h.bs, nil))
	reply := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(*status) })
	r.With(CollabAction("restart", "name", "")).Post("/api/sessions/live/{name}/restart", reply)
	r.With(CollabAction("sleep", "sessionID", "")).Post("/api/sessions/live/{sessionID}/sleep", reply)
	r.With(CollabAction("sleep_team", "boardName", "boardName")).Post("/api/sessions/live/team/{boardName}/sleep", reply)
	r.With(CollabAction("wake_all", "", "")).Post("/api/sessions/live/wake-all", reply)
	r.With(CollabAction("display_name", "name", "")).Put("/api/sessions/live/{name}/display-name", reply)
	r.With(CollabAction("pause_board", "project", "project")).Post("/api/board/{project}/pause", reply)
	r.With(CollabAction("restore_team", "project", "project")).Delete("/api/board/{project}/archive", reply)
	return r
}

func TestACollaboratorsControlsAreRowsOfTheOperatorsActivityUnderTheirId(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h := setupBoardTestServer(t)
	status := http.StatusOK
	router := collabActionsRouter(h, &status)
	for _, c := range []struct{ method, path, kind, item, team string }{
		{"POST", "/api/sessions/live/Dev/restart", "restart", "Dev", ""},
		{"POST", "/api/sessions/live/sid-1/sleep", "sleep", "sid-1", ""},
		{"POST", "/api/sessions/live/team/alpha/sleep", "sleep_team", "alpha", "alpha"},
		{"POST", "/api/sessions/live/wake-all", "wake_all", "", ""},
		{"PUT", "/api/sessions/live/Dev/display-name", "display_name", "Dev", ""},
		{"POST", "/api/board/alpha/pause", "pause_board", "alpha", "alpha"},
		{"DELETE", "/api/board/alpha/archive", "restore_team", "alpha", "alpha"},
	} {
		key := c.method + " " + c.path
		before := len(collabActivityRows(t, h.bs))

		w := hubCall(t, router, collabReq(t, c.method, c.path, collabOne), `{}`)
		require.Equal(t, http.StatusOK, w.Code, key)
		rows := collabActivityRows(t, h.bs)
		require.Len(t, rows, before+1, key+": one row for a collaborator")
		got := rows[0] // newest first
		assert.Equal(t, "collab:"+collabOne, got.Actor, key)
		assert.Equal(t, board.ActCollabAction, got.Action, key)
		assert.Equal(t, c.kind, got.ItemKind, key)
		assert.Equal(t, c.team, got.Team, key)
		assert.Equal(t, "hub", got.Source, key)

		// the owner's same control, and an ordinary Hub guest's: answered as before, and no collaborator row
		w = hubCall(t, router, hubReq(t, c.method, c.path, "owner", "hub-user-1234abcd"), `{}`)
		require.Equal(t, http.StatusOK, w.Code, key)
		w = hubCall(t, router, hubReq(t, c.method, c.path, "", "hub-user-9999ffff"), `{}`)
		require.Equal(t, http.StatusOK, w.Code, key)
		for _, r := range collabActivityRows(t, h.bs) {
			if r.Actor != "collab:"+collabOne {
				assert.NotEqual(t, board.ActCollabAction, r.Action, key+": the owner and a guest write no collaborator row")
			}
		}

		// a control the machine refuses or that fails leaves no record
		status = http.StatusConflict
		n := len(collabActivityRows(t, h.bs))
		w = hubCall(t, router, collabReq(t, c.method, c.path, collabOne), `{}`)
		require.Equal(t, http.StatusConflict, w.Code, key)
		assert.Len(t, collabActivityRows(t, h.bs), n, key+": a failed control is no row")
		status = http.StatusOK
	}
}
