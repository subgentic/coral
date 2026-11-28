package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The state menu's totals (#22180): every state's true count across the boards, whatever state or page the read asked for.
func TestAllGoalsPageCountsEveryStateWhateverThePage(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	for i := 0; i < 3; i++ {
		g := newGoal(t, s, "team", "Old and finished")
		_, _, err := s.CloseGoal(ctx, "team", g.ID, "done", GoalDone)
		require.NoError(t, err)
	}
	d := newGoal(t, s, "other", "Dropped one")
	_, _, err := s.CloseGoal(ctx, "other", d.ID, "no", GoalDropped)
	require.NoError(t, err)
	newGoal(t, s, "team", "Still open")

	page, err := s.AllGoalsPage(ctx, AllGoalsQuery{States: []string{GoalActive, GoalProposed}, Limit: 1})
	require.NoError(t, err)
	assert.Equal(t, 1, page.StateCounts[GoalProposed]+page.StateCounts[GoalActive], "the one open goal, whatever the page held")
	assert.Equal(t, 3, page.StateCounts[GoalDone])
	assert.Equal(t, 1, page.StateCounts[GoalDropped])
	assert.Len(t, page.StateCounts, 5, "every state is there, 0 when empty")

	boards, err := s.AllGoalsPage(ctx, AllGoalsQuery{Boards: []string{"other"}})
	require.NoError(t, err)
	assert.Equal(t, 1, boards.StateCounts[GoalDropped])
	assert.Equal(t, 0, boards.StateCounts[GoalDone])

	// a later page carries no counts: they come with the first page only
	next, err := s.AllGoalsPage(ctx, AllGoalsQuery{States: []string{GoalDone}, Limit: 1})
	require.NoError(t, err)
	require.NotEmpty(t, next.NextCursor)
	more, err := s.AllGoalsPage(ctx, AllGoalsQuery{States: []string{GoalDone}, Limit: 1, Cursor: next.NextCursor})
	require.NoError(t, err)
	assert.Nil(t, more.StateCounts)
}
