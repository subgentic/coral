package queueroutes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
)

// Regression test: regular agent tokens cannot read deploy/spend queues via
// /api/queues or /api/spend-queues, and Orchestrators only see their own team's
// spend queues.
func TestQueuesAndSpendQueuesAuthIsolation(t *testing.T) {
	g := newResRig(t)
	g.subscribe("rvb-alpha", "Alpha Orch", "Orchestrator", true)
	g.subscribe("rvb-alpha", "Red Agent", "Developer", false)
	g.subscribe("rvb-beta", "Beta Agent", "Developer", false)

	// Seed one resource, one merge/deploy queue, and two spend queues (alpha + beta).
	g.do("operator", "PUT", "/api/resources/gpu-pool", map[string]any{"slots": 1})
	_, err := g.bs.CreateMergeQueue(context.Background(), board.MergeQueue{
		Name: "beta-deploy", Repo: t.TempDir(), Branch: "main", Teams: []string{"rvb-beta"},
	})
	require.NoError(t, err)
	_, _, err = g.bs.PutSpendQueue(context.Background(), board.SpendQueue{
		Name: "alpha-budget",
		Budgets: []board.SpendBudget{
			{Name: "daily", Scope: board.SpendScope{Team: "rvb-alpha"}, Amount: 10, Unit: "usd", Per: "day"},
		},
	})
	require.NoError(t, err)
	_, _, err = g.bs.PutSpendQueue(context.Background(), board.SpendQueue{
		Name: "beta-budget",
		Budgets: []board.SpendBudget{
			{Name: "daily", Scope: board.SpendScope{Team: "rvb-beta"}, Amount: 20, Unit: "usd", Per: "day"},
		},
	})
	require.NoError(t, err)

	sh := &SpendQueuesHandler{B: g.bs}
	qh := &QueuesHandler{R: g.h, B: g.bs, Spend: sh}
	r := g.r.(chi.Router)
	qh.Register(r)
	r.Get("/api/spend-queues", sh.List)
	r.Get("/api/spend-queues/{name}", sh.Show)

	call := func(who, method, path string) (int, map[string]any) {
		req := httptest.NewRequest(method, path, nil)
		switch who {
		case "operator":
			req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorOperator, Name: "Operator"})
		default:
			req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorToken, Name: who, Session: who})
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}

	// Regular agent cannot read deploy or spend queues via /api/queues or /api/spend-queues.
	for _, p := range []string{
		"/api/queues?type=deploys",
		"/api/queues/beta-deploy?type=deploys",
		"/api/queues?type=spend",
		"/api/queues/beta-budget?type=spend",
		"/api/spend-queues",
		"/api/spend-queues/beta-budget",
	} {
		code, out := call("Red Agent", http.MethodGet, p)
		assert.Equal(t, http.StatusForbidden, code, "regular agent on %s", p)
		assert.Equal(t, "manager_only", out["code"], "regular agent on %s", p)
	}

	// Regular agent calling GET /api/queues only sees resources (no deploys/spend leaked).
	code, out := call("Red Agent", http.MethodGet, "/api/queues")
	require.Equal(t, http.StatusOK, code)
	qs, _ := out["queues"].([]any)
	require.Len(t, qs, 1)
	assert.Equal(t, "resources", qs[0].(map[string]any)["type"])
	assert.Equal(t, "gpu-pool", qs[0].(map[string]any)["name"])

	// Regular agent calling GET /api/queues/beta-deploy without ?type gets 404 (not leaked).
	code, _ = call("Red Agent", http.MethodGet, "/api/queues/beta-deploy")
	assert.Equal(t, http.StatusNotFound, code)

	// Orchestrator on rvb-alpha sees only alpha-budget on /api/spend-queues and gets 403 on beta-budget.
	code, out = call("Alpha Orch", http.MethodGet, "/api/spend-queues")
	require.Equal(t, http.StatusOK, code)
	sqs, _ := out["queues"].([]any)
	require.Len(t, sqs, 1)
	assert.Equal(t, "alpha-budget", sqs[0].(map[string]any)["name"])

	code, out = call("Alpha Orch", http.MethodGet, "/api/spend-queues/beta-budget")
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "own_team_only", out["code"])

	// Operator sees everything.
	code, out = call("operator", http.MethodGet, "/api/queues")
	require.Equal(t, http.StatusOK, code)
	assert.Len(t, out["queues"].([]any), 4)
}
