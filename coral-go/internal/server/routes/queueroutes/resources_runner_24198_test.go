package queueroutes

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #24198, Security's MUST: the runner fact is the Operator's alone, at this computer.
func TestTheRunnerFactIsTheOperatorsAloneAtThisComputer(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	box := func(facts map[string]any) map[string]any {
		return map[string]any{"slots": 2, "machine": "epoch", "where": "remote", "facts": facts}
	}
	code, out := g.do("token:The Orchestrator", "PUT", "/api/resources/epoch", box(map[string]any{"os": "linux", "runner": "yes"}))
	assert.Equal(t, 403, code, "an Orchestrator cannot set it")
	assert.Equal(t, "runner_operator_only", out["code"])
	code, _ = g.do("token:The Orchestrator", "PUT", "/api/resources/epoch", box(map[string]any{"os": "linux"}))
	require.Equal(t, 200, code, "a definition without it is fine")

	// from the Hub's tunnel, even as the Operator: refused
	req := httptest.NewRequest("PUT", "/api/resources/epoch", strings.NewReader(`{"slots":2,"machine":"epoch","where":"remote","facts":{"os":"linux","runner":"yes"}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(tunnel.ViaHeader, "1")
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorHub, Name: "Operator"}))
	assert.Equal(t, 403, rec.Code, "a request that came through the Hub cannot set it")

	code, _ = g.do("operator", "PUT", "/api/resources/epoch", box(map[string]any{"os": "linux", "runner": "yes"}))
	require.Equal(t, 200, code, "the Operator at this computer can")
	code, _ = g.do("token:The Orchestrator", "PUT", "/api/resources/epoch", box(map[string]any{"os": "linux", "go": "1.26"}))
	require.Equal(t, 200, code, "an Orchestrator's redefine that leaves it out keeps it")
	_, got := g.do("operator", "GET", "/api/resources/epoch", nil)
	assert.Equal(t, "yes", got["facts"].(map[string]any)["runner"], "%v", got)
	code, _ = g.do("token:The Orchestrator", "PUT", "/api/resources/epoch", box(map[string]any{"os": "linux", "runner": "no"}))
	assert.Equal(t, 403, code, "and cannot change it")
}
