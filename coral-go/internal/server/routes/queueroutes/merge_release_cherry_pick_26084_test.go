package queueroutes

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #26084: a release that holds a task's change as a "git cherry-pick -x" (the pick's patch differs from the approved commit's, as when a conflict was resolved) counts as holding it: no "not found in a release"
// is posted, and the task is recorded as shipped in that tag. The pick's "(cherry picked from commit ...)" trailer is git's own record of the original.
func TestAResolvedCherryPickWithTheTrailerCountsAsShippedInTheTag(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	autoQueue(t, e)

	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideP", "main")
	headP := mergesCommit(t, e.repo, "p.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	p := e.approve(t, "P picked", headP)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	mergesGit(t, e.repo, "cherry-pick", "-x", headP)
	require.NoError(t, os.WriteFile(filepath.Join(e.repo, "p.txt"), []byte("resolved by hand\n"), 0o644)) // the resolved pick: a different patch
	mergesGit(t, e.repo, "commit", "-a", "--amend", "-q", "--no-edit")
	mergesCommitAt(t, e.repo, "other.txt", "2099-01-01T00:00:00Z")
	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	mergesGit(t, e.repo, "checkout", "-q", "main")

	e.h.ReconcileBatches(ctx)
	task, err := e.bs.GetTask(ctx, "mt", p)
	require.NoError(t, err)
	assert.Equal(t, "v2.1.32", task.ShippedIn, "the tag holds the change as a -x pick")
	assert.NotEqual(t, board.ReleaseNotFound, task.ReleaseState, "it is not marked not found")
	_, got := e.read(t, "")
	for _, r := range got.Rows {
		assert.NotEqual(t, p, r.TaskID, "a shipped task is history, not a row waiting")
	}
}
