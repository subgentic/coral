package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29022, at the routes: the claim refuses an agent outside the task's named pool, and a release or an unassign puts the task back in that pool.
func TestANamedPoolsTaskIsItsMembersToClaimAndComesBackOnRelease(t *testing.T) {
	ctx := context.Background()
	base, h, own := reviewTeam(t, "pool29022", true)
	root := strings.TrimSuffix(base(0, "x"), "/tasks/0/x")
	p, err := h.bs.CreatePool(ctx, "pool29022", "Backend")
	require.NoError(t, err)
	require.NoError(t, h.bs.AddPoolMember(ctx, "pool29022", p.ID, "worker"))

	// The pool's only member is busy with its own task (the fixture claimed it).
	task, err := h.bs.CreateTaskWithOpts(ctx, "pool29022", "backend work", "", "high", "lead", &board.CreateTaskOpts{PoolID: &p.ID})
	require.NoError(t, err)

	code, out := postCode(t, root+"/tasks/claim", map[string]any{"subscriber_id": "QA Engineer"})
	require.Equal(t, http.StatusNotFound, code, "a plain claim by an agent outside the pool finds nothing: %v", out)
	code, out = postCode(t, root+"/tasks/claim", map[string]any{"subscriber_id": "QA Engineer", "task_id": task.ID})
	require.Equal(t, http.StatusConflict, code, "%v", out)
	require.Equal(t, "not_in_pool", out["code"])
	require.Contains(t, out["error"], "Backend")
	still, err := h.bs.GetTask(ctx, "pool29022", task.ID)
	require.NoError(t, err)
	require.Nil(t, still.AssignedTo)
	require.Equal(t, "Backend", *still.Pool)

	// The member finishes its own task, takes the pool's task and releases it: it is in Backend again.
	_, err = h.bs.CompleteTask(ctx, "pool29022", own.ID, "worker", nil)
	require.NoError(t, err)
	code, out = postCode(t, root+"/tasks/claim", map[string]any{"subscriber_id": "worker", "task_id": task.ID})
	require.Equal(t, http.StatusOK, code, "%v", out)
	req := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/board/pool29022/tasks/%d/release", task.ID), bytes.NewReader([]byte(`{"subscriber_id":"worker"}`))) // the test server has no release route: the handler is called
	req.Header.Set("Content-Type", "application/json")
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("project", "pool29022")
	rctx.URLParams.Add("taskID", fmt.Sprint(task.ID))
	rec := httptest.NewRecorder()
	h.ReleaseTaskByID(rec, req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx)))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	out = map[string]any{}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	require.Equal(t, "Backend", out["pool"])
	require.Nil(t, out["assigned_to"])

	// The Orchestrator hands it to a person outside the pool, then unassigns it with no pool named: Backend, not Team.
	code, out = postCode(t, base(task.ID, "reassign"), map[string]any{"subscriber_id": "lead", "assignee": "QA Engineer", "force": true})
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, out = postCode(t, base(task.ID, "reassign"), map[string]any{"subscriber_id": "lead", "assignee": ""})
	require.Equal(t, http.StatusOK, code, "%v", out)
	back, err := h.bs.GetTask(ctx, "pool29022", task.ID)
	require.NoError(t, err)
	if back.AssignedTo != nil && *back.AssignedTo != "" {
		require.Equal(t, "worker", *back.AssignedTo, "a routing pass may have given it out already: only to the pool's member")
	} else {
		require.NotNil(t, back.Pool, "an unassigned task waits in a pool: it came back with no assignee and no pool (#29202)")
		require.Equal(t, "Backend", *back.Pool)
	}
}
