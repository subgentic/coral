package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/store"
)

// #24790: only the Operator waives a playbook rule on a task. An agent, with or without a session token, is refused and nothing is recorded.
func TestOnlyTheOperatorCanWaiveAPlaybookRule(t *testing.T) {
	ctx := context.Background()
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	_, err = bs.Subscribe(ctx, "team", "Dev", "Backend Dev", "dev-session", nil, "all")
	require.NoError(t, err)
	g, err := bs.CreateGoal(ctx, "team", board.GoalInput{Title: "an ask", Outcome: "o", DoneWhen: "d", CreatedBy: "intake:test"})
	require.NoError(t, err)
	row, err := bs.ReserveIntake(ctx, board.Intake{Source: "test", ExtID: "1", Title: "an ask", Playbook: "feature", Rules: `{"evidence":["commit"],"level":"require"}`})
	require.NoError(t, err)
	require.NoError(t, bs.FinishIntake(ctx, row.ID, "team", g.ID))
	task, err := bs.CreateTask(ctx, "team", "work", "body", "high", "Dev", "Dev")
	require.NoError(t, err)
	goal := g.ID
	require.NoError(t, bs.SetTaskGoal(ctx, "team", task.ID, &goal))

	h := NewBoardHandler(bs)
	serve := func(kind string, header map[string]string, body any) *httptest.ResponseRecorder {
		r := chi.NewRouter()
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if kind == "dashboard" {
					req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie))
				} else {
					req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerAgentNoToken))
				}
				next.ServeHTTP(w, req)
			})
		})
		r.Post("/api/board/{project}/tasks/{taskID}/waive", h.WaiveTaskRule)
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/tasks/"+itoa(task.ID)+"/waive", bytes.NewReader(raw))
		for k, v := range header {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}
	ask := map[string]string{"rule": "evidence:commit", "reason": "a docs-only change"}

	for name, rec := range map[string]*httptest.ResponseRecorder{
		"an agent":                serve("agent", nil, ask),
		"an agent with its token": serve("dashboard", map[string]string{store.SessionTokenHeader: "token"}, ask),
	} {
		assert.Equal(t, http.StatusForbidden, rec.Code, name+": "+rec.Body.String())
		assert.Contains(t, rec.Body.String(), "owner_only", name)
	}
	waivers, err := bs.TaskRuleWaivers(ctx, "team", task.ID)
	require.NoError(t, err)
	assert.Empty(t, waivers, "a refused call records nothing")

	assert.Equal(t, http.StatusBadRequest, serve("dashboard", nil, map[string]string{"reason": "x"}).Code, "no rule")
	assert.Equal(t, http.StatusBadRequest, serve("dashboard", nil, map[string]string{"rule": "evidence:commit", "reason": " "}).Code, "no reason")
	rec := serve("dashboard", nil, map[string]string{"rule": "reviewers", "reason": "x"})
	assert.Equal(t, http.StatusBadRequest, rec.Code, "a rule the playbook does not ask for")
	assert.Contains(t, rec.Body.String(), "not one this task's playbook asks for")

	rec = serve("dashboard", nil, ask)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	waivers, err = bs.TaskRuleWaivers(ctx, "team", task.ID)
	require.NoError(t, err)
	require.Len(t, waivers, 1)
	assert.Equal(t, board.OperatorName, waivers[0].WaivedBy)
	assert.Equal(t, "a docs-only change", waivers[0].Reason)
}
