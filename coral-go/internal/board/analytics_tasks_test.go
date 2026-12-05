package board

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24405: the By task table reads one page of the range's tasks, sorted and filtered by the store, with the totals and goals of every task of the range.
func seedAnalyticsTasks(t *testing.T, s *Store) {
	t.Helper()
	ctx := context.Background()
	add := func(project, title, prio, who string, cost float64, claimed, done string) int64 {
		task, err := s.CreateTask(ctx, project, title, "", prio, "op", who)
		require.NoError(t, err)
		_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET cost_usd = ?, input_tokens = ?, claimed_at = NULLIF(?, ''), completed_at = NULLIF(?, '') WHERE id = ?`, cost, int64(cost*10), claimed, done, task.ID)
		require.NoError(t, err)
		return task.ID
	}
	add("team-a", "old", "low", "alpha", 9, "2026-10-01T10:00:00Z", "2026-10-01T11:00:00Z")
	add("team-a", "cheap", "medium", "alpha", 1, "2026-12-01T10:00:00Z", "2026-12-01T11:00:00Z")
	add("team-a", "big", "high", "beta", 5, "2026-12-02T10:00:00Z", "2026-12-02T12:00:00Z")
	add("team-b", "mid", "high", "alpha", 3, "2026-12-03T10:00:00Z", "")
	add("team-b", "never started", "medium", "", 0, "", "")
}

func TestAnalyticsTasksPageSortAndTotals(t *testing.T) {
	s := testStore(t)
	seedAnalyticsTasks(t, s)
	ctx := context.Background()

	res, err := s.AnalyticsTasks(ctx, AnalyticsTaskQuery{Since: "2026-11-01T00:00:00Z", Desc: true, Limit: 2})
	require.NoError(t, err)
	require.Len(t, res.Tasks, 2, "one page")
	assert.Equal(t, []string{"big", "mid"}, []string{res.Tasks[0].Title, res.Tasks[1].Title}, "most cost first")
	assert.EqualValues(t, 4, res.Matching, "the old task is out of the range; one with no stamp is always in")
	assert.EqualValues(t, 4, res.Totals.Tasks)
	assert.InDelta(t, 9, res.Totals.CostUSD, 1e-9, "totals add every task of the range, not the page")
	assert.EqualValues(t, 90, res.Totals.InputTokens)

	page2, err := s.AnalyticsTasks(ctx, AnalyticsTaskQuery{Since: "2026-11-01T00:00:00Z", Desc: true, Limit: 2, Offset: 2})
	require.NoError(t, err)
	assert.Equal(t, []string{"cheap", "never started"}, []string{page2.Tasks[0].Title, page2.Tasks[1].Title})

	byTitle, err := s.AnalyticsTasks(ctx, AnalyticsTaskQuery{Sort: "title", Limit: 50})
	require.NoError(t, err)
	assert.Equal(t, "big", byTitle.Tasks[0].Title, "a sort other than cost, ascending")
	assert.Len(t, byTitle.Tasks, 5, "no range reads every task")

	_, err = s.AnalyticsTasks(ctx, AnalyticsTaskQuery{Sort: "cost_usd; DROP TABLE board_tasks"})
	assert.ErrorIs(t, err, ErrAnalyticsTaskQuery, "a sort is a whitelisted key, never SQL")
}

func TestAnalyticsTasksTeamUntilAndColumnFilters(t *testing.T) {
	s := testStore(t)
	seedAnalyticsTasks(t, s)
	ctx := context.Background()

	team, err := s.AnalyticsTasks(ctx, AnalyticsTaskQuery{Board: "team-a", Since: "2026-11-01T00:00:00Z", Until: "2026-12-02T00:00:00Z", Desc: true, Limit: 50})
	require.NoError(t, err)
	require.Len(t, team.Tasks, 1)
	assert.Equal(t, "cheap", team.Tasks[0].Title, "a team and an exclusive end")

	f, err := s.AnalyticsTasks(ctx, AnalyticsTaskQuery{Since: "2026-11-01T00:00:00Z", AssignedTo: []string{"alpha"}, Priorities: []string{"high"}, Desc: true, Limit: 50})
	require.NoError(t, err)
	require.Len(t, f.Tasks, 1)
	assert.Equal(t, "mid", f.Tasks[0].Title)
	assert.EqualValues(t, 1, f.Matching)
	assert.EqualValues(t, 4, f.Totals.Tasks, "the column filters narrow the page, not the totals the page is compared with")
	assert.Equal(t, []string{"", "alpha", "beta"}, f.Agents, "each filter offers every value of the range")
	assert.Equal(t, []string{"high", "medium"}, f.Priorities)
}

func TestAnalyticsTasksGoalsAddUp(t *testing.T) {
	s := testStore(t)
	seedAnalyticsTasks(t, s)
	ctx := context.Background()
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_goals (goal_uid, board_id, title, created_at, updated_at) VALUES ('g1', 'team-a', 'Make it fast', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET goal_id = (SELECT id FROM board_goals WHERE goal_uid = 'g1') WHERE title IN ('cheap', 'big')`)
	require.NoError(t, err)
	res, err := s.AnalyticsTasks(ctx, AnalyticsTaskQuery{Since: "2026-11-01T00:00:00Z", Limit: 1})
	require.NoError(t, err)
	byID := map[int64]AnalyticsGoalRow{}
	for _, g := range res.Goals {
		byID[g.ID] = g
	}
	require.Len(t, byID, 2, fmt.Sprint(res.Goals))
	var goal AnalyticsGoalRow
	for id, g := range byID {
		if id != 0 {
			goal = g
		}
	}
	assert.EqualValues(t, 2, goal.Tasks)
	assert.InDelta(t, 6, goal.CostUSD, 1e-9)
	require.NotNil(t, goal.Title)
	assert.Equal(t, "Make it fast", *goal.Title)
	assert.EqualValues(t, 2, byID[0].Tasks, "the tasks of no goal together")
}
