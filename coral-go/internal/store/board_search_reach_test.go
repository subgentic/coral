package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26557: the level of an agent on no launched team belongs to its one session on its one board.
func TestBoardSearchReach_FollowsTheSessionAndTheBoardOnly(t *testing.T) {
	db := openTestDB(t)
	s, ss := NewTeamStore(db), NewSessionStore(db)
	ctx := context.Background()
	board := "ad-hoc"
	live := func(id, name string) {
		require.NoError(t, ss.RegisterLiveSession(ctx, &LiveSession{SessionID: id, AgentType: "claude", AgentName: name, WorkingDir: "/w", BoardName: &board}))
	}
	live("sid-old", "Orchestrator")

	got, err := s.BoardSearchReachOf(ctx, "sid-old", board)
	require.NoError(t, err)
	assert.Equal(t, "own", got, "no row is own")

	from, err := s.SetBoardSearchReach(ctx, "sid-old", board, "Orchestrator", "all", "operator", "dashboard")
	require.NoError(t, err)
	assert.Equal(t, "own", from)
	got, _ = s.BoardSearchReachOf(ctx, "sid-old", board)
	assert.Equal(t, "all", got)
	got, _ = s.BoardSearchReachOf(ctx, "sid-old", "another-board")
	assert.Equal(t, "own", got, "a row of one board is not the level on another")
	got, _ = s.BoardSearchReachOf(ctx, "sid-teammate", board)
	assert.Equal(t, "own", got, "a teammate's level does not lend")

	rows, err := s.ListSearchAccess(ctx, 10)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Equal(t, "raise", rows[0].Kind)
	assert.Equal(t, board, rows[0].Team)
	assert.Equal(t, "own", rows[0].FromLevel)
	assert.Equal(t, "all", rows[0].ToLevel)

	// A restart or resume of the same agent (the session is replaced) keeps its level.
	require.NoError(t, ss.ReplaceLiveSession(ctx, "sid-old", &LiveSession{SessionID: "sid-resumed", AgentType: "claude", AgentName: "Orchestrator", WorkingDir: "/w", BoardName: &board}))
	got, _ = s.BoardSearchReachOf(ctx, "sid-resumed", board)
	assert.Equal(t, "all", got, "the continued agent keeps it")
	got, _ = s.BoardSearchReachOf(ctx, "sid-old", board)
	assert.Equal(t, "own", got, "and the old session id no longer carries it")

	// The agent is removed and a NEW agent takes the same name on the same board: it starts at own, and the old row is pruned.
	require.NoError(t, ss.UnregisterLiveSession(ctx, "sid-resumed"))
	live("sid-new", "Orchestrator")
	got, _ = s.BoardSearchReachOf(ctx, "sid-new", board)
	assert.Equal(t, "own", got, "a new agent with an old name does not inherit the level")
	require.NoError(t, s.PruneBoardSearchReach(ctx))
	list, err := s.ListBoardSearchReach(ctx, board)
	require.NoError(t, err)
	assert.Empty(t, list, "the removed agent's row is dropped")

	// Back to own removes the row and logs the change.
	_, err = s.SetBoardSearchReach(ctx, "sid-new", board, "Orchestrator", "team", "operator", "dashboard")
	require.NoError(t, err)
	from, err = s.SetBoardSearchReach(ctx, "sid-new", board, "Orchestrator", "own", "operator", "dashboard")
	require.NoError(t, err)
	assert.Equal(t, "team", from)
	list, _ = s.ListBoardSearchReach(ctx, board)
	assert.Empty(t, list)

	_, err = s.SetBoardSearchReach(ctx, "sid-new", board, "Orchestrator", "everything", "operator", "dashboard")
	assert.ErrorIs(t, err, ErrInvalidSearchReach)
}
