package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Two teams each have a "Dev": the line about a skipped place goes to the session the place was claimed from, not to the newest one of that name (#27179).
func TestASkippedPlaceIsToldToItsOwnSessionNotTheSameNameOnAnotherTeam(t *testing.T) {
	server, h := setupBoardTestServer(t)
	const mine, other = "claude-27179001-3864-4864-8864-000000000001", "claude-27179002-3864-4864-8864-000000000002"
	term := newMockTerminal()
	term.addSession(mine, "/tmp/mine")
	term.addSession(other, "/tmp/other")
	h.SetTerminal(term)
	for _, s := range []struct{ board, session string }{{"team-a", mine}, {"team-b", other}} {
		resp := postJSON(t, server.URL+"/api/board/"+s.board+"/subscribe", map[string]string{"subscriber_id": "Dev", "job_title": "Dev", "session_name": s.session})
		require.NoError(t, resp.Body.Close())
	}
	ctx := context.Background()

	require.True(t, h.TellSkippedPlace(ctx, "Dev", mine, "mac"))
	assert.Contains(t, term.sentTo(mine), skippedPlaceText("mac"))
	assert.Empty(t, term.sentTo(other))

	assert.False(t, h.TellSkippedPlace(ctx, "Dev", "", "mac"), "no known session: nobody is told")
	assert.False(t, h.TellSkippedPlace(ctx, "QA", mine, "mac"), "another agent's session")
	assert.Empty(t, term.sentTo(other))
}
