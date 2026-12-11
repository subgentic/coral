package queueroutes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/landedcommits"
)

// #25225: once a release tag exists, the Merges view has one group for it. A pick the tag holds by patch shows Released (not Waiting under a "planned" group), nothing of a tagged release is "planned",
// and a task of its batch that the tag does not hold says "not found in a release".

func TestATaggedReleaseShowsItsPicksReleasedAndNoPlannedGroup(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)

	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideA", "main")
	headA := mergesCommit(t, e.repo, "a.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	a := e.approve(t, "A picked", headA)

	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	mergesGit(t, e.repo, "cherry-pick", "-n", headA)
	mergesGit(t, e.repo, "commit", "-q", "-m", "pick A")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.h.ReconcileBatches(ctx)
	b := e.batch(t, q, "v2.1.32")
	require.NotNil(t, b)
	require.Contains(t, b.TaskIDs, a)

	_, before := e.read(t, "")
	assert.Equal(t, "planned", mergesRowOf(t, before.Rows, a).Release.State, "before the tag the pick is planned for v2.1.32")

	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	e.h.git = landedcommits.Ancestry{}
	e.h.ReconcileBatches(ctx)
	_, got := e.read(t, "")
	row := mergesRowOf(t, got.Rows, a)
	assert.Equal(t, "released", row.Release.State)
	assert.Equal(t, "v2.1.32", row.Release.Version)
	for _, g := range got.Groups {
		assert.NotEqual(t, "planned", g.State, "a tagged release is never planned")
	}
}

func TestATaskOfATaggedReleasesBatchNoTagHoldsSaysNotFound(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideB", "main")
	headB := mergesCommit(t, e.repo, "b.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	bid := e.approve(t, "B in batch, not in tag", headB)

	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	mergesCommitAt(t, e.repo, "other.txt", "2099-01-01T00:00:00Z")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.h.ReconcileBatches(ctx)
	batch := e.batch(t, q, "v2.1.32")
	require.NotNil(t, batch)
	_, err := e.bs.AddToMergeBatch(ctx, q.ID, batch.Number, []int64{bid}, "", "Release Prep")
	require.NoError(t, err)
	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	e.h.git = landedcommits.Ancestry{}

	_, got := e.read(t, "")
	row := mergesRowOf(t, got.Rows, bid)
	assert.NotEqual(t, "planned", row.Release.State)
	assert.Equal(t, "v2.1.32", row.NotFoundIn)
	assert.Equal(t, "not found in a release", row.ReleaseNote)
}

func mergesRowOf(t *testing.T, rows []mergesRow, id int64) mergesRow {
	t.Helper()
	for _, r := range rows {
		if r.TaskID == id {
			return r
		}
	}
	require.Failf(t, "row missing", "task %d", id)
	return mergesRow{}
}
