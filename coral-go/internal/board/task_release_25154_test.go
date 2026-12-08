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

// #25154: the release label, its filter and its search label. A private board database.

func TestTheReleaseFilterAndSearchFindATaskByItsPlanOrItsTag(t *testing.T) {
	ctx := context.Background()
	s, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	mk := func(title string) int64 {
		task, err := s.CreateTask(ctx, "team", title, "", "medium", "lead", "")
		require.NoError(t, err)
		return task.ID
	}
	planned, shipped, both, none := mk("alpha planned"), mk("alpha shipped"), mk("alpha both"), mk("alpha none")
	require.NoError(t, s.SetTargetRelease(ctx, "team", planned, "v2.1.33", "Orchestrator"))
	require.NoError(t, s.RecordShipped(ctx, "team", shipped, "v2.1.33"))
	require.NoError(t, s.SetTargetRelease(ctx, "team", both, "v2.1.32", "Orchestrator"))
	require.NoError(t, s.RecordShipped(ctx, "team", both, "v2.1.33"))

	ids, err := s.TaskIDsForRelease(ctx, "team", "v2.1.33")
	require.NoError(t, err)
	assert.Equal(t, []int64{planned, shipped, both}, ids, "planned for it, shipped in it, shipped in it though planned for another")
	assert.NotContains(t, ids, none)

	// the task list's filter
	q, err := board.ParseTaskQuery(board.TaskQueryParams{Release: []string{"v2.1.33"}})
	require.NoError(t, err)
	rows, _, err := s.QueryTaskRowsResult(ctx, q)
	require.NoError(t, err)
	var got []int64
	for _, r := range rows {
		got = append(got, r.ID)
	}
	assert.ElementsMatch(t, []int64{planned, shipped, both}, got)
	for _, bad := range []string{"next", "none", "banana", ""} {
		_, err = board.ParseTaskQuery(board.TaskQueryParams{Release: []string{bad}})
		assert.Error(t, err, "release=%q", bad)
	}
	_, err = board.ParseTaskQuery(board.TaskQueryParams{Release: []string{"v2.1.33", "v2.1.34"}})
	assert.Error(t, err, "one release at a time")

	// the search: the same filter, and each hit says how the task stands
	hits, _, err := s.SearchWork(ctx, board.WorkQuery{Board: "team", Text: "alpha", Release: "v2.1.33", Sources: []string{"tasks"}})
	require.NoError(t, err)
	byTitle := map[string]string{}
	for _, h := range hits {
		byTitle[h.Title] = h.Release
	}
	assert.Equal(t, map[string]string{"alpha planned": "planned v2.1.33", "alpha shipped": "shipped in v2.1.33", "alpha both": "planned v2.1.32, shipped v2.1.33"}, byTitle)
	all, _, err := s.SearchWork(ctx, board.WorkQuery{Board: "team", Text: "alpha", Sources: []string{"tasks"}})
	require.NoError(t, err)
	assert.Len(t, all, 4, "without the filter every task is found, and the one with no release says none")
}

func TestAReleaseIsValidatedAndAnUnknownTaskIsRefused(t *testing.T) {
	for _, ok := range []string{"v2.1.33", "next", "NEXT", "none", "", " v2.1.33 "} {
		_, err := board.ValidTargetRelease(ok)
		assert.NoError(t, err, ok)
	}
	for _, bad := range []string{"2.1.33", "v2.1", "v2.1.33.1", "latest", "v2.1.33; drop"} {
		_, err := board.ValidTargetRelease(bad)
		assert.Error(t, err, bad)
	}
	ctx := context.Background()
	s, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	assert.Error(t, s.SetTargetRelease(ctx, "team", 99, "v2.1.33", "x"), "no such task")
	assert.Error(t, s.RecordShipped(ctx, "team", 1, "next"), "a shipped release is a tag")
}
