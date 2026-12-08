package routes

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25020: /api/spend-queues is not a board route, so a real token request has no member name: the creator is the one the session's subscription holds.
func TestASpendQueueAnOrchestratorMakesNamesItsCreator(t *testing.T) {
	g := newBudgetRig(t)
	_, err := g.bs.Subscribe(context.Background(), "web", "The Lead", "Orchestrator", "claude-lead", nil, "", true)
	require.NoError(t, err)
	body := `{"limits":{"budgets":[{"name":"B","scope":{"team":"web"},"amount":10}]}}`
	req := withActor(httptest.NewRequest("PUT", "/api/spend-queues/Q", strings.NewReader(body)), Actor{Kind: ActorToken, Session: "claude-lead"})
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	require.Equal(t, 201, rec.Code, "%s", rec.Body.String())
	assert.Contains(t, rec.Body.String(), `"The Lead"`, "the answer names who made it")
}
