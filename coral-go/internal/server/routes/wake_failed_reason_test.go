package routes

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
)

// A person's Wake that does not start the agent says why and what to do, and the row keeps the reason until a start works (task #25300). Before, the reply was
// "Failed to relaunch session" and the card still said "This agent is sleeping", so a new user's Orchestrator looked as though it could never start again.
func TestAPersonsFailedWakeSaysWhyAndMarksTheRow(t *testing.T) {
	for name, tc := range map[string]struct {
		dir  func(t *testing.T) string
		code string
		says string
	}{
		"Coral could not start its CLI": {func(t *testing.T) string { return t.TempDir() }, store.StartFailureWakeError, "Orchestrator failed to wake: Coral could not start it. Restart it from its menu"},
		"its folder is gone":            {func(t *testing.T) string { return filepath.Join(t.TempDir(), "gone") }, store.StartFailureFolderGone, "Orchestrator failed to wake: the folder this agent worked in is gone"},
	} {
		t.Run(name, func(t *testing.T) {
			_, h, mock, ss := setupSessionsTestServer(t)
			require.NoError(t, os.MkdirAll(h.cfg.LogDir, 0o700))
			ctx := context.Background()
			sid, team, who := uuid.NewString(), "wakefail-"+uuid.NewString()[:8], "Orchestrator" // a team of its own: a second start on one team is spaced, typed later, and the wake answers before it fails
			require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentName: who, DisplayName: &who, AgentType: "claude", BoardName: &team, WorkingDir: tc.dir(t)}))
			require.NoError(t, ss.SetSessionSleeping(ctx, sid, true))
			mock.sendErr = errors.New("the launch line could not be typed")

			req := httptest.NewRequest(http.MethodPost, "/api/sessions/live/"+sid+"/wake", nil)
			rc := chi.NewRouteContext()
			rc.URLParams.Add("sessionID", sid)
			rctx := context.WithValue(req.Context(), chi.RouteCtxKey, rc)
			rctx = context.WithValue(rctx, callerKindKey{}, callerDashCookie)
			rec := httptest.NewRecorder()
			h.WakeSession(rec, req.WithContext(rctx))

			var reply struct {
				OK    bool   `json:"ok"`
				Code  string `json:"code"`
				Error string `json:"error"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &reply), rec.Body.String())
			assert.False(t, reply.OK)
			assert.Equal(t, tc.code, reply.Code)
			assert.Contains(t, reply.Error, tc.says)
			assert.NotContains(t, reply.Error, "Failed to relaunch session")

			ls, err := ss.GetLiveSession(ctx, sid)
			require.NoError(t, err)
			assert.Equal(t, 1, ls.IsSleeping, "it did not start")
			assert.Equal(t, tc.code, ptr.Value(ls.StartFailure), "the card shows the reason until a start works")
			assert.NotEmpty(t, startFailureSentence(ls.AgentType, ptr.Value(ls.StartFailure)), "the live list sends its sentence")
		})
	}
}
