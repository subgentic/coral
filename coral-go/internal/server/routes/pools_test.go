package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Goal #474: only the Operator or the board's Orchestrator changes pools; any other agent token, and Coral Hub, get 403; everyone on the board can read them.
func TestOnlyTheOrchestratorOrOperatorChangesPools(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	for _, s := range []struct{ id, title, session string }{{"Orchestrator", "Orchestrator", "claude-orch"}, {"Dev", "Developer", "claude-dev"}} {
		_, err := h.bs.Subscribe(ctx, "team", s.id, s.title, s.session, nil, "all")
		require.NoError(t, err)
	}
	task, err := h.bs.CreateTaskWithOpts(ctx, "team", "T", "", "", "Operator", nil)
	require.NoError(t, err)

	call := func(handler http.HandlerFunc, method, body string, params map[string]string, mod func(*http.Request)) (int, map[string]any) {
		req := httptest.NewRequest(method, "/x", bytes.NewReader([]byte(body)))
		req.Header.Set("Content-Type", "application/json")
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("project", "team")
		for k, v := range params {
			rctx.URLParams.Add(k, v)
		}
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
		if mod != nil {
			mod(req)
		}
		rec := httptest.NewRecorder()
		handler(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	as := func(session string) func(*http.Request) {
		return func(r *http.Request) {
			*r = *r.WithContext(context.WithValue(r.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-" + session, SessionName: session}))
		}
	}
	orch, dev := as("claude-orch"), as("claude-dev")
	viaHub := func(r *http.Request) { orch(r); r.Header.Set(tunnel.ViaHeader, "1") }

	// Orchestrator creates a pool.
	code, out := call(h.CreatePool, http.MethodPost, `{"name":"Backend"}`, nil, orch)
	require.Equal(t, http.StatusCreated, code, "%v", out)
	id := int64(out["id"].(float64))
	pid := map[string]string{"poolID": itoa(id)}

	writes := []struct {
		name string
		do   func(mod func(*http.Request)) int
	}{
		{"create", func(m func(*http.Request)) int {
			c, _ := call(h.CreatePool, http.MethodPost, `{"name":"Other"}`, nil, m)
			return c
		}},
		{"rename", func(m func(*http.Request)) int {
			c, _ := call(h.RenamePool, http.MethodPut, `{"name":"Renamed"}`, pid, m)
			return c
		}},
		{"add member", func(m func(*http.Request)) int {
			c, _ := call(h.AddPoolMember, http.MethodPost, `{"member":"Dev"}`, pid, m)
			return c
		}},
		{"remove member", func(m func(*http.Request)) int {
			c, _ := call(h.RemovePoolMember, http.MethodDelete, ``, map[string]string{"poolID": itoa(id), "member": "Dev"}, m)
			return c
		}},
		{"task pool", func(m func(*http.Request)) int {
			c, _ := call(h.SetTaskPool, http.MethodPut, `{"pool_id":`+itoa(id)+`}`, map[string]string{"taskID": itoa(task.ID)}, m)
			return c
		}},
		{"delete", func(m func(*http.Request)) int { c, _ := call(h.DeletePool, http.MethodDelete, ``, pid, m); return c }},
	}
	for _, w := range writes {
		assert.Equal(t, http.StatusForbidden, w.do(dev), "%s: another agent is refused", w.name)
		assert.Equal(t, http.StatusForbidden, w.do(viaHub), "%s: never through Coral Hub", w.name)
	}
	pools, err := h.bs.ListPools(ctx, "team")
	require.NoError(t, err)
	require.Len(t, pools, 2, "the refused calls changed nothing")
	assert.Equal(t, "Backend", pools[1].Name)
	assert.Empty(t, pools[1].Members)

	// The Orchestrator does each.
	code, _ = call(h.AddPoolMember, http.MethodPost, `{"member":"Dev"}`, pid, orch)
	assert.Equal(t, http.StatusOK, code)
	code, _ = call(h.AddPoolMember, http.MethodPost, `{"member":"Ghost"}`, pid, orch)
	assert.Equal(t, http.StatusBadRequest, code, "a member must be on the board")
	code, _ = call(h.RenamePool, http.MethodPut, `{"name":"Servers"}`, pid, orch)
	assert.Equal(t, http.StatusOK, code)
	code, out = call(h.SetTaskPool, http.MethodPut, `{"pool_id":`+itoa(id)+`}`, map[string]string{"taskID": itoa(task.ID)}, orch)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "Servers", out["pool"])

	// Anyone on the board reads.
	code, out = call(h.ListPools, http.MethodGet, ``, nil, dev)
	require.Equal(t, http.StatusOK, code)
	assert.Len(t, out["pools"], 2)
	code, _ = call(h.GetPool, http.MethodGet, ``, pid, dev)
	assert.Equal(t, http.StatusOK, code)

	// Team cannot be deleted, even by the Orchestrator.
	code, _ = call(h.DeletePool, http.MethodDelete, ``, map[string]string{"poolID": itoa(pools[0].ID)}, orch)
	assert.Equal(t, http.StatusConflict, code)
	code, _ = call(h.DeletePool, http.MethodDelete, ``, pid, orch)
	assert.Equal(t, http.StatusOK, code)

	// The Operator (no agent token, from the dashboard) may too.
	code, out = call(h.CreatePool, http.MethodPost, `{"name":"Ops"}`, nil, nil)
	assert.Equal(t, http.StatusCreated, code, "%v", out)

	assert.Equal(t, tunnel.TierNever, tunnel.Classify(http.MethodPost, "/api/board/team/pools", ""))
}
