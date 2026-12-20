package board_test

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// A goal carries a release; its tasks follow it unless they carry their own value ("none" is a value); inherit clears the value.
func TestTasksInheritTheirGoalsRelease(t *testing.T) {
	ctx := context.Background()
	s, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	g, err := s.CreateGoal(ctx, "team", board.GoalInput{Title: "Goal", CreatedBy: "Operator"})
	require.NoError(t, err)
	other, err := s.CreateGoal(ctx, "team", board.GoalInput{Title: "Other", CreatedBy: "Operator"})
	require.NoError(t, err)
	mk := func(title string, goal int64) int64 {
		var opts *board.CreateTaskOpts
		if goal != 0 {
			opts = &board.CreateTaskOpts{GoalID: &goal}
		}
		task, err := s.CreateTaskWithOpts(ctx, "team", title, "", "medium", "lead", opts)
		require.NoError(t, err)
		return task.ID
	}
	inherits, own, none, elsewhere, noGoal := mk("zeta inherits", g.ID), mk("zeta own", g.ID), mk("zeta none", g.ID), mk("zeta elsewhere", other.ID), mk("zeta nogoal", 0)
	require.NoError(t, s.SetTargetRelease(ctx, "team", own, "v2.1.9", "Orchestrator"))
	require.NoError(t, s.SetTargetRelease(ctx, "team", none, "", "Orchestrator")) // explicitly no release: overrides the goal

	// No goal release yet: nothing planned (an old board is unchanged).
	task, err := s.GetTask(ctx, "team", inherits)
	require.NoError(t, err)
	assert.Equal(t, "", task.TargetRelease)
	assert.Equal(t, "", task.TargetReleaseFrom)

	require.NoError(t, s.SetGoalTargetRelease(ctx, "team", g.ID, "v2.2.0", "Orchestrator"))
	got := func(id int64) (string, string) {
		task, err := s.GetTask(ctx, "team", id)
		require.NoError(t, err)
		return task.TargetRelease, task.TargetReleaseFrom
	}
	rel, from := got(inherits)
	assert.Equal(t, "v2.2.0", rel)
	assert.Equal(t, board.ReleaseGoal, from, "planned v2.2.0 (from goal)")
	rel, from = got(own)
	assert.Equal(t, "v2.1.9", rel)
	assert.Equal(t, board.ReleaseOwn, from, "an own value overrides the goal")
	rel, from = got(none)
	assert.Equal(t, "", rel)
	assert.Equal(t, board.ReleaseOwn, from, "none is an own value: explicitly no release")
	rel, _ = got(elsewhere)
	assert.Equal(t, "", rel, "another goal's tasks are not touched")
	rel, _ = got(noGoal)
	assert.Equal(t, "", rel)

	// The task list and the filters read the effective release.
	tasks, err := s.ListTasks(ctx, "team")
	require.NoError(t, err)
	require.NoError(t, s.FillTargetReleases(ctx, tasks))
	by := map[int64]board.Task{}
	for _, tk := range tasks {
		by[tk.ID] = tk
	}
	assert.Equal(t, "v2.2.0", by[inherits].TargetRelease)
	assert.Equal(t, board.ReleaseGoal, by[inherits].TargetReleaseFrom)
	assert.Equal(t, board.ReleaseOwn, by[own].TargetReleaseFrom)
	page, err := s.ListTaskPage(ctx, "team", board.TaskListQuery{Status: board.TaskListAll})
	require.NoError(t, err)
	for _, it := range page.Tasks {
		if it.ID == inherits {
			assert.Equal(t, "v2.2.0", it.TargetRelease, "the task list item says it too")
			assert.Equal(t, board.ReleaseGoal, it.TargetReleaseFrom)
		}
	}
	ids, err := s.TaskIDsForRelease(ctx, "team", "v2.2.0")
	require.NoError(t, err)
	assert.Equal(t, []int64{inherits}, ids)
	q, err := board.ParseTaskQuery(board.TaskQueryParams{Release: []string{"v2.2.0"}})
	require.NoError(t, err)
	rows, _, err := s.QueryTaskRowsResult(ctx, q)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Equal(t, inherits, rows[0].ID)
	hits, _, err := s.SearchWork(ctx, board.WorkQuery{Board: "team", Text: "zeta", Release: "v2.2.0", Sources: []string{"tasks"}})
	require.NoError(t, err)
	require.Len(t, hits, 1)
	assert.Equal(t, "zeta inherits", hits[0].Title)
	assert.Equal(t, "planned v2.2.0", hits[0].Release)

	// A goal's counts, and its release on the goal read.
	goal, err := s.GetGoal(ctx, "team", g.ID)
	require.NoError(t, err)
	assert.Equal(t, "v2.2.0", goal.TargetRelease)
	assert.Equal(t, 1, goal.ReleaseInherit)
	assert.Equal(t, 2, goal.ReleaseOverride)

	// Changing the goal's release moves the inheriting task; the overriding ones stay.
	require.NoError(t, s.SetGoalTargetRelease(ctx, "team", g.ID, "v2.3.0", "Orchestrator"))
	rel, _ = got(inherits)
	assert.Equal(t, "v2.3.0", rel)
	rel, _ = got(own)
	assert.Equal(t, "v2.1.9", rel)
	ids, _ = s.TaskIDsForRelease(ctx, "team", "v2.2.0")
	assert.Empty(t, ids)

	// inherit clears the override: the task follows the goal again (also from none).
	require.NoError(t, s.ClearTargetRelease(ctx, "team", own))
	require.NoError(t, s.ClearTargetRelease(ctx, "team", none))
	rel, from = got(own)
	assert.Equal(t, "v2.3.0", rel)
	assert.Equal(t, board.ReleaseGoal, from)
	rel, _ = got(none)
	assert.Equal(t, "v2.3.0", rel)

	// Clearing the goal's release: the tasks have none again; goal none.
	require.NoError(t, s.SetGoalTargetRelease(ctx, "team", g.ID, "", "Orchestrator"))
	rel, from = got(own)
	assert.Equal(t, "", rel)
	assert.Equal(t, "", from)
	assert.ErrorIs(t, s.SetGoalTargetRelease(ctx, "team", 9999, "v2.2.0", "x"), board.ErrGoalNotFound)
	assert.Error(t, s.ClearTargetRelease(ctx, "team", 9999))

	// A task's own value still behaves as it did: setting and plan readers.
	plan, err := s.TargetReleasesOf(ctx, "team")
	require.NoError(t, err)
	assert.Equal(t, "", plan[none].Release)
}

// The plan Coral's merge flow reads follows the goal too, so "next" on a goal resolves at approval.
func TestTargetReleasesOfIncludesInheritedPlans(t *testing.T) {
	ctx := context.Background()
	s, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	g, _ := s.CreateGoal(ctx, "team", board.GoalInput{Title: "Goal", CreatedBy: "Operator"})
	task, err := s.CreateTaskWithOpts(ctx, "team", "T", "", "medium", "lead", &board.CreateTaskOpts{GoalID: &g.ID})
	require.NoError(t, err)
	require.NoError(t, s.SetGoalTargetRelease(ctx, "team", g.ID, board.NextRelease, "Orchestrator"))
	plan, err := s.TargetReleasesOf(ctx, "team")
	require.NoError(t, err)
	assert.Equal(t, board.TaskPlan{Release: board.NextRelease, By: "Orchestrator", From: board.ReleaseGoal, GoalID: g.ID}, plan[task.ID])
	// Resolving writes the task's own value: it keeps the concrete release when the goal moves on.
	require.NoError(t, s.SetTargetRelease(ctx, "team", task.ID, "v2.2.0", "Coral"))
	require.NoError(t, s.SetGoalTargetRelease(ctx, "team", g.ID, "v2.4.0", "Orchestrator"))
	rel, by := s.TargetReleaseOf(ctx, "team", task.ID)
	assert.Equal(t, "v2.2.0", rel)
	assert.Equal(t, "Coral", by)
}
