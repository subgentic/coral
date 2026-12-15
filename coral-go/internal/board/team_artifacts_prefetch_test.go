package board

import (
	"context"
	"fmt"
	"math/rand"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26744: the lists count a board's artifacts a board at a time, and each board's scan walked the whole partial index of flagged tasks (17 ms a board on a real install, 455 runs over 3 cold Inbox loads).
// PrefetchTeamArtifactTasks reads every board's scan with one statement and gives each board the rows its own scan would.
func TestPrefetchedTeamArtifactScansEqualThePerBoardScansInOneStatement(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "board.db")
	s, err := NewStoreWithKey(path, "")
	require.NoError(t, err)
	defer s.Close()
	rng := rand.New(rand.NewSource(26744))
	var boards []string
	for b := 0; b < 12; b++ {
		board := fmt.Sprintf("team%d", b)
		boards = append(boards, board)
		for i := 0; i < 3+b%5; i++ { // 3 to 7 tasks a board: with a limit of 4 some boards are cut and some are not
			c, err := s.CreateTaskWithOpts(ctx, board, fmt.Sprintf("task %d", i), "", "medium", "Orch", nil, "Dev")
			require.NoError(t, err)
			require.NoError(t, saveWorkflow(ctx, s.db, c.ID, TaskWorkflow{Instructions: DefaultTaskWorkflowInstructions, Artifacts: append(randomArtifacts(rng, "done"), TaskArtifact{Name: "r.md", Content: "x", MediaType: "text/plain"})}))
		}
	}
	const limit = 4
	want := map[string][]TeamArtifactTask{}
	wantCut := map[string]bool{}
	for _, b := range boards {
		tasks, cut, err := s.ListTeamArtifactTasksQuery(ctx, TeamArtifactQuery{Project: b, Limit: limit})
		require.NoError(t, err)
		want[b], wantCut[b] = tasks, cut
	}
	assert.True(t, wantCut["team4"] && !wantCut["team0"], "the fixture has cut and uncut boards")

	count := countQueries(t, s, path)
	origRead := s.readDB
	s.readDB = nil
	defer func() { s.readDB = origRead }()
	before := count.Load()
	pctx := s.PrefetchTeamArtifactTasks(ctx, boards, limit)
	for _, b := range boards {
		tasks, cut, err := s.ListTeamArtifactTasksQuery(pctx, TeamArtifactQuery{Project: b, Limit: limit})
		require.NoError(t, err)
		assert.Equal(t, want[b], tasks, b)
		assert.Equal(t, wantCut[b], cut, b)
	}
	assert.Equal(t, int64(1), count.Load()-before, "one statement for %d boards", len(boards))
	// a scan narrowed to a session is not the prefetched one
	_, _, err = s.ListTeamArtifactTasksQuery(pctx, TeamArtifactQuery{Project: boards[0], Limit: limit, SessionID: "nobody"})
	require.NoError(t, err)
	assert.Equal(t, int64(2), count.Load()-before, "a session-narrowed scan reads its own")
}
