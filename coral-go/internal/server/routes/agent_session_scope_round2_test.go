package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Regression test: per-session routes (branches, branches/detail, files/refresh,
// notes, tasks) must enforce agentSessionRoutes cross-board isolation while
// still allowing same-session / same-board access.
func TestAgentSessionScopeCoversBranchesRefreshNotesTasks(t *testing.T) {
	ctx := context.Background()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "s.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	ss := store.NewSessionStore(db)
	reg := func(sid, name, board string) {
		ls := &store.LiveSession{SessionID: sid, AgentType: "terminal", AgentName: name, WorkingDir: t.TempDir()}
		ls.BoardName = &board
		require.NoError(t, ss.RegisterLiveSession(ctx, ls))
	}
	const alphaID = "aaaaaaaa-6001-4000-8000-000000000001"
	const betaID = "bbbbbbbb-6001-4000-8000-000000000002"
	reg(alphaID, "alpha-agent", "rvb-alpha")
	reg(betaID, "beta-agent", "rvb-beta")
	tok, err := db.MintSessionToken(ctx, alphaID, "terminal-alpha")
	require.NoError(t, err)

	o := NewIdentityObserver(db, nil, func(*http.Request) bool { return false })
	r := chi.NewRouter()
	r.Use(o.Middleware)
	okHandler := func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }
	r.Get("/api/sessions/live/{name}/branches", okHandler)
	r.Get("/api/sessions/live/{name}/branches/detail", okHandler)
	r.Post("/api/sessions/live/{name}/files/refresh", okHandler)
	r.Get("/api/sessions/live/{name}/notes", okHandler)
	r.Get("/api/sessions/live/{name}/tasks", okHandler)

	cases := []struct {
		method string
		suffix string
	}{
		{http.MethodGet, "/branches"},
		{http.MethodGet, "/branches/detail"},
		{http.MethodPost, "/files/refresh"},
		{http.MethodGet, "/notes"},
		{http.MethodGet, "/tasks"},
	}

	for _, tc := range cases {
		// Own session allowed
		reqOwn := httptest.NewRequest(tc.method, "/api/sessions/live/"+alphaID+tc.suffix, nil)
		reqOwn.Header.Set(store.SessionTokenHeader, tok)
		recOwn := httptest.NewRecorder()
		r.ServeHTTP(recOwn, reqOwn)
		assert.Equal(t, http.StatusOK, recOwn.Code, "%s own session should succeed", tc.method+" "+tc.suffix)

		// Cross-board session refused
		reqOther := httptest.NewRequest(tc.method, "/api/sessions/live/"+betaID+tc.suffix, nil)
		reqOther.Header.Set(store.SessionTokenHeader, tok)
		recOther := httptest.NewRecorder()
		r.ServeHTTP(recOther, reqOther)
		assert.Equal(t, http.StatusForbidden, recOther.Code, "%s cross-board session must be refused", tc.method+" "+tc.suffix)
		assert.Contains(t, recOther.Body.String(), "forbidden_other_session")
	}
}
