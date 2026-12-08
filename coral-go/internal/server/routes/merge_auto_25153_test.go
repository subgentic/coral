package routes

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// #25153: release batches kept current from git, on a temp repository and a private board database. No live Coral, no network.

func autoQueue(t *testing.T, e *mergesEnv) *board.MergeQueue {
	t.Helper()
	def := board.DefaultMergeQueueDefinition()
	def.ReleaseBranch = "release/{version}"
	q, err := e.bs.CreateMergeQueue(context.Background(), board.MergeQueue{Name: "Main", Repo: e.repo, Teams: []string{"mt"}, Definition: def, CreatedBy: "Operator"})
	require.NoError(t, err)
	return q
}

func (e *mergesEnv) batch(t *testing.T, q *board.MergeQueue, release string) *board.MergeBatch {
	t.Helper()
	bs, err := e.bs.MergeBatchesOf(context.Background(), q.ID)
	require.NoError(t, err)
	for i := range bs {
		if bs[i].Release == release {
			return &bs[i]
		}
	}
	return nil
}

func TestCoralOpensFillsAndClosesAReleaseBatchFromGit(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)

	// Work approved after the tag: A by cherry-pick (same patch, new commit), B committed on the release branch, C not on it, D already in a batch a person made.
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side")
	approvedA := mergesCommit(t, e.repo, "a.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideD", "main")
	approvedD := mergesCommit(t, e.repo, "d.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideC", "main")
	approvedC := mergesCommit(t, e.repo, "c.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	a := e.approve(t, "A cherry-picked", approvedA)
	c := e.approve(t, "C not on the branch", approvedC)
	d := e.approve(t, "D in a hand batch", approvedD)

	// 1. Nothing opens before a release branch exists.
	e.h.ReconcileBatches(ctx)
	assert.Nil(t, e.batch(t, q, "v2.1.32"), "no branch, no batch")

	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	mergesGit(t, e.repo, "cherry-pick", approvedA)
	mergesGit(t, e.repo, "cherry-pick", approvedD)
	approvedB := mergesCommit(t, e.repo, "b.txt")
	b := e.approve(t, "B on the branch", approvedB)
	hand, err := e.bs.StartMergeBatch(ctx, q.ID, "Release Prep", "", "v2.1.99") // a person's batch for another release
	require.NoError(t, err)
	_, err = e.bs.AddToMergeBatch(ctx, q.ID, hand.Number, []int64{d}, "", "Release Prep")
	require.NoError(t, err)

	// 2. Open and fill: a branch push opens the release's batch (created_by Coral, branch set), A (a cherry-pick) and B are added, C is not on the branch, D is already in another batch.
	e.h.ReconcileBatches(ctx)
	bt := e.batch(t, q, "v2.1.32")
	require.NotNil(t, bt, "the branch opened a batch")
	assert.Equal(t, "Coral", bt.CreatedBy)
	assert.Equal(t, "release/v2.1.32", bt.Branch)
	assert.Equal(t, "building", bt.State)
	assert.ElementsMatch(t, []int64{a, b}, bt.TaskIDs, "the cherry-pick (same patch, new SHA) and the commit on the branch are added; C is not on it, D is in another batch")
	assert.NotContains(t, bt.TaskIDs, c)
	assert.NotContains(t, bt.TaskIDs, d)
	again := len(mustBatches(t, e, q))
	e.h.ReconcileBatches(ctx)
	assert.Equal(t, again, len(mustBatches(t, e, q)), "a second pass opens nothing more")
	assert.ElementsMatch(t, []int64{a, b}, e.batch(t, q, "v2.1.32").TaskIDs)

	// 3. A tag that lacks a task of the batch does not close it, and the row says which.
	mergesGit(t, e.repo, "checkout", "-q", "release/v2.1.32")
	late := mergesCommit(t, e.repo, "late.txt")
	_ = late
	e.h.ReconcileBatches(ctx)
	mergesGit(t, e.repo, "tag", "v2.1.32", "HEAD~1") // the tag is cut before the last commit: it holds A, B
	// put a task into the batch that the tag does not hold
	lateTask := e.approve(t, "late on the branch", late)
	_, err = e.bs.AddToMergeBatch(ctx, q.ID, e.batch(t, q, "v2.1.32").Number, []int64{lateTask}, "", "Release Prep")
	require.NoError(t, err)
	e.h.ReconcileBatches(ctx)
	bt = e.batch(t, q, "v2.1.32")
	assert.Equal(t, "building", bt.State, "the tag lacks a task: the batch stays open")
	assert.Contains(t, e.h.lacksNote(bt.ID), "#"+itoa(lateTask), "and says which task")

	// 4. A tag that holds every task closes its batch: passed at the tag commit, landed, with a note saying Coral closed it. (A tag is never moved, so this is the next release.)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.33", "release/v2.1.32")
	headG := mergesCommit(t, e.repo, "g.txt")
	g := e.approve(t, "G on the next branch", headG)
	e.h.ReconcileBatches(ctx)
	b33 := e.batch(t, q, "v2.1.33")
	require.NotNil(t, b33)
	assert.Equal(t, []int64{g}, b33.TaskIDs, "the earlier release's tasks stay in the earlier release's batch")
	mergesGit(t, e.repo, "tag", "v2.1.33", "HEAD")
	e.h.ReconcileBatches(ctx)
	bt = e.batch(t, q, "v2.1.33")
	assert.Equal(t, "landed", bt.State)
	assert.Contains(t, bt.Note, "Coral closed it")
	tagCommit := strings.TrimSpace(mergesGit(t, e.repo, "rev-parse", "v2.1.33^{commit}"))
	assert.Equal(t, tagCommit, bt.TestedHead, "recorded as passed at the tag commit")
	assert.Empty(t, e.h.lacksNote(bt.ID))
	assert.Equal(t, "building", e.batch(t, q, "v2.1.32").State, "the release whose tag lacks a task is still open")
	// the hand batch was never touched
	hb, err := e.bs.GetMergeBatch(ctx, q.ID, hand.Number)
	require.NoError(t, err)
	assert.Equal(t, "building", hb.State)
	assert.Equal(t, []int64{d}, hb.TaskIDs)
}

func TestCoralLeavesABatchAPersonClosedAlone(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	head := mergesCommit(t, e.repo, "x.txt")
	x := e.approve(t, "X", head)

	// A person opened batch 1 for v2.1.32, tested it and closed it by hand, before Coral looked.
	hb, err := e.bs.StartMergeBatch(ctx, q.ID, "Release Prep", "", "v2.1.32")
	require.NoError(t, err)
	res, run := "pass", "run-1"
	_, err = e.bs.SetMergeBatchResult(ctx, q.ID, hb.Number, board.MergeBatchResult{Head: &head, Run: &run, Result: &res})
	require.NoError(t, err)
	_, err = e.bs.MarkMergeBatchLanded(ctx, q.ID, hb.Number)
	require.NoError(t, err)
	before := e.batch(t, q, "v2.1.32")

	e.h.ReconcileBatches(ctx)
	e.h.ReconcileBatches(ctx)
	bs := mustBatches(t, e, q)
	require.Len(t, bs, 1, "no second batch is opened for a release a person closed")
	assert.Equal(t, *before, bs[0], "the closed batch is exactly as the person left it")
	assert.NotContains(t, bs[0].TaskIDs, x, "and no task is added to it")

	// A task a person sent back is not added to a batch either.
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.33", "release/v2.1.32")
	head2 := mergesCommit(t, e.repo, "y.txt")
	y := e.approve(t, "Y sent back", head2)
	_, err = e.bs.SendBackFromMerge(ctx, q.ID, y, "not ready", "Release Prep")
	require.NoError(t, err)
	e.h.ReconcileBatches(ctx)
	b33 := e.batch(t, q, "v2.1.33")
	require.NotNil(t, b33, "the new branch opens its batch")
	assert.NotContains(t, b33.TaskIDs, y, "a task sent back stays out")
}

func mustBatches(t *testing.T, e *mergesEnv, q *board.MergeQueue) []board.MergeBatch {
	t.Helper()
	bs, err := e.bs.MergeBatchesOf(context.Background(), q.ID)
	require.NoError(t, err)
	return bs
}

func autoItoa(n int64) string { return strconv.FormatInt(n, 10) }
