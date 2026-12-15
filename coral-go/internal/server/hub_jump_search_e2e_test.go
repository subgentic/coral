package server

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #26636 (Security's condition 2 on the plan): the Cmd/Ctrl+K box asks a connected computer through the hub's proxy, which presents that computer's API key. The key caller is the Operator's, so the far
// computer answers it; an agent's token still gets 403 there, and the route is not widened to make the key pass.
func TestHubE2E_JumpSearchThroughTheHubsAPIKey(t *testing.T) {
	env := newE2EEnv(t)
	hub := newE2EHub(t, env, "", true)
	a := newE2ERemote(t, "a", nil)
	require.Equal(t, 201, hub.register("a", a.url(), a.key(), true).Code)

	ctx := context.Background()
	b, err := a.srv.boardStore.CreateBoard(ctx, "Far Crew", "Operator")
	require.NoError(t, err)
	_, err = a.srv.boardStore.Subscribe(ctx, b.ID, "Lead", "Lead", "", nil, "all")
	require.NoError(t, err)
	_, err = a.srv.boardStore.CreateGoal(ctx, b.ID, board.GoalInput{Title: "zebra goal on the far computer", Outcome: "outcome", CreatedBy: "Lead"})
	require.NoError(t, err)

	code, body := hub.do("GET", "/api/remote/a/api/jump-search?q=zebra", nil)
	require.Equal(t, http.StatusOK, code, string(body))
	assert.Contains(t, string(body), "zebra goal on the far computer")
	assert.Contains(t, string(body), `"team":"Far Crew"`, "the team by its name, not its board key")

	var reached bool
	for _, q := range a.seen() {
		if q.Path == "/api/jump-search" && q.Auth == "Bearer "+a.key() {
			reached = true
		}
	}
	assert.True(t, reached, "the far computer saw the hub's key")
	// An agent's token is still refused on the route (403): TestJumpSearchFindsEveryKindAcrossTeams. The route is not widened here for the key.
}
