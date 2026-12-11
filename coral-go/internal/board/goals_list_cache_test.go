package board

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25617: the same ListGoals asked again within goalListTTL, with the board's goals counter unmoved, is answered from the last read; a goal write, another filter, or the ttl running out reads again.
func TestListGoalsIsKeptForAMomentAndReadAgainWhenTheBoardMovesOrTheTimePasses(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	clock := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	s.goalLists.now = func() time.Time { return clock }

	newGoal(t, s, "team", "one")
	q := GoalListQuery{Limit: 10}
	got, err := s.ListGoals(ctx, "team", q)
	require.NoError(t, err)
	require.Len(t, got, 1)

	// the second read is the kept one: mark the kept copy and see the mark come back
	s.goalLists.mu.Lock()
	for k, e := range s.goalLists.m {
		e.goals[0].Title = "the kept copy"
		s.goalLists.m[k] = e
	}
	s.goalLists.mu.Unlock()
	got, err = s.ListGoals(ctx, "team", q)
	require.NoError(t, err)
	assert.Equal(t, "the kept copy", got[0].Title, "answered from the last read: nothing moved the counter")
	got[0].Title = "the caller's own copy"
	again, err := s.ListGoals(ctx, "team", q)
	require.NoError(t, err)
	assert.Equal(t, "the kept copy", again[0].Title, "a caller's change to its slice does not reach the cache")

	// a goal write moves the counter: read again at once
	newGoal(t, s, "team", "two")
	got, err = s.ListGoals(ctx, "team", q)
	require.NoError(t, err)
	assert.Len(t, got, 2, "the counter moved")

	// another filter is its own entry
	other, err := s.ListGoals(ctx, "team", GoalListQuery{Limit: 1})
	require.NoError(t, err)
	assert.Len(t, other, 1)

	// the ttl runs out: read again
	clock = clock.Add(goalListTTL)
	got, err = s.ListGoals(ctx, "team", q)
	require.NoError(t, err)
	assert.Equal(t, "one", got[0].Title, "read again after the ttl")
}
