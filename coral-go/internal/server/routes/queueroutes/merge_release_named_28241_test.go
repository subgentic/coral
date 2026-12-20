package queueroutes

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #28241: a release that holds a task's change under another commit (a hand-made pick, or a squash merge into the release branch) whose subject names the task counts as holding it. The approved commit is still in
// the repository, only not an ancestor of the tag and not the same patch, so no "not found in a release" is posted for a task that shipped.
func shippedInRelease(t *testing.T, e *mergesEnv, task int64, tag string) {
	t.Helper()
	ctx := context.Background()
	e.h.ReconcileBatches(ctx)
	got, err := e.bs.GetTask(ctx, "mt", task)
	require.NoError(t, err)
	assert.Equal(t, tag, got.ShippedIn, "the tag holds the change under a commit that names the task")
	assert.NotEqual(t, board.ReleaseNotFound, got.ReleaseState, "it is not marked not found")
}

func TestAPickWhoseSubjectNamesTheTaskInWordsCountsAsShipped(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	autoQueue(t, e)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideN", "main")
	head := mergesCommit(t, e.repo, "n.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	n := e.approve(t, "N picked", head)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	require.NoError(t, os.WriteFile(filepath.Join(e.repo, "n.txt"), []byte("by hand\n"), 0o644)) // a different patch, no -x trailer
	mergesGit(t, e.repo, "add", "n.txt")
	mergesGit(t, e.repo, "commit", "-q", "-m", fmt.Sprintf("Work on n (task #%d)", n))
	mergesCommitAt(t, e.repo, "other.txt", "2099-01-01T00:00:00Z")
	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	shippedInRelease(t, e, n, "v2.1.32")
}

func TestASquashMergeIntoTheReleaseBranchNamingTheTaskCountsAsShipped(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	autoQueue(t, e)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideQ", "main")
	mergesCommit(t, e.repo, "q1.txt")
	head := mergesCommit(t, e.repo, "q2.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	q := e.approve(t, "Q squashed", head)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	mergesGit(t, e.repo, "merge", "--squash", "sideQ")
	mergesGit(t, e.repo, "commit", "-q", "-m", fmt.Sprintf("Q and its first part (#%d)", q))
	mergesCommitAt(t, e.repo, "other.txt", "2099-01-01T00:00:00Z")
	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	shippedInRelease(t, e, q, "v2.1.32")
}

// A subject that only mentions the number is not the change.
func TestAMereMentionOfTheTaskNumberDoesNotCountAsShipped(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	autoQueue(t, e)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideM", "main")
	head := mergesCommit(t, e.repo, "m.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	m := e.approve(t, "M mentioned", head)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	require.NoError(t, os.WriteFile(filepath.Join(e.repo, "x.txt"), []byte("x\n"), 0o644))
	mergesGit(t, e.repo, "add", "x.txt")
	mergesGit(t, e.repo, "commit", "-q", "-m", fmt.Sprintf("Unrelated, see #%d for why it waits", m))
	mergesCommitAt(t, e.repo, "other.txt", "2099-01-01T00:00:00Z")
	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.h.ReconcileBatches(context.Background())
	got, err := e.bs.GetTask(context.Background(), "mt", m)
	require.NoError(t, err)
	assert.Empty(t, got.ShippedIn)
}
