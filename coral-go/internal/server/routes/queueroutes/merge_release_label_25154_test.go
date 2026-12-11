package queueroutes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/landedcommits"
)

// #25154: Coral names the release a task rides in, from the batch it joins and from the tag that holds it. A temp git repository and a private board database; no live Coral, no network.

func TestAHandPlanIsThePickAndTheTagThatHoldsATaskIsItsShippedRelease(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)

	// A is on the release branch (Coral finds it and plans it), H is approved off the branch (a person plans it), N is approved off the branch and planned "next".
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideH", "main")
	headH := mergesCommit(t, e.repo, "h.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideN", "main")
	headN := mergesCommit(t, e.repo, "n.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	headA := mergesCommit(t, e.repo, "a.txt")
	a := e.approve(t, "A on the branch", headA)
	h := e.approve(t, "H by hand", headH)
	n := e.approve(t, "N next", headN)
	require.NoError(t, e.bs.SetTargetRelease(ctx, "mt", h, "v2.1.32", "Orchestrator"))
	require.NoError(t, e.bs.SetTargetRelease(ctx, "mt", n, "next", "Orchestrator"))

	// no batch is open yet: a plan has nothing to join, and "next" stays "next"
	assertPlan := func(id int64, want string) {
		t.Helper()
		got, _ := e.bs.TargetReleaseOf(ctx, "mt", id)
		assert.Equal(t, want, got)
	}
	assertPlan(n, "next")

	e.h.ReconcileBatches(ctx)
	bt := e.batch(t, q, "v2.1.32")
	require.NotNil(t, bt)
	assert.ElementsMatch(t, []int64{a, h, n}, bt.TaskIDs, "the branch's task is found, and the hand plans (v2.1.32 and next) are the picks")
	assertPlan(a, "v2.1.32") // Coral named it
	by := func(id int64) string { _, by := e.bs.TargetReleaseOf(ctx, "mt", id); return by }
	assert.Equal(t, "Coral", by(a))
	assert.Equal(t, "Orchestrator", by(h), "a hand plan stays the person's")
	assertPlan(n, "v2.1.32") // next became the release whose batch is open
	assert.Equal(t, "Coral", by(n))

	// not shipped yet: git has no tag for them
	assert.Empty(t, e.bs.ShippedOf(ctx, "mt", a))

	// v2.1.32 is cut from the branch: it holds A (and only A). A is shipped in v2.1.32 by ancestry; H and N are not, and the batch stays open.
	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	e.h.ReconcileBatches(ctx)
	assert.Equal(t, "v2.1.32", e.bs.ShippedOf(ctx, "mt", a))
	assert.Empty(t, e.bs.ShippedOf(ctx, "mt", h))
	assert.Equal(t, "building", e.batch(t, q, "v2.1.32").State)

	// H lands in the next release instead: planned v2.1.32, shipped v2.1.33, both kept.
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.33", "release/v2.1.32")
	mergesGit(t, e.repo, "merge", "-q", "--no-ff", "-m", "merge H", "sideH")
	mergesGit(t, e.repo, "tag", "v2.1.33", "HEAD")
	e.h.git = landedcommits.Ancestry{} // "in no release yet" is remembered for ReleaseTTL (30 s); a new Coral, or that time later, asks git again
	e.h.ReconcileBatches(ctx)
	assert.Equal(t, "v2.1.33", e.bs.ShippedOf(ctx, "mt", h))
	assertPlan(h, "v2.1.32")
	task, err := e.bs.GetTask(ctx, "mt", h)
	require.NoError(t, err)
	assert.Equal(t, "v2.1.32", task.TargetRelease)
	assert.Equal(t, "v2.1.33", task.ShippedIn)

	// the first tag stays: A is still v2.1.32 after another pass
	e.h.ReconcileBatches(ctx)
	assert.Equal(t, "v2.1.32", e.bs.ShippedOf(ctx, "mt", a))
}

func TestACoralOrPersonSentBackTaskIsNotPulledInByItsPlan(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side", "main")
	head := mergesCommit(t, e.repo, "s.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	s := e.approve(t, "S sent back", head)
	require.NoError(t, e.bs.SetTargetRelease(ctx, "mt", s, "v2.1.32", "Orchestrator"))
	_, err := e.bs.SendBackFromMerge(ctx, q.ID, s, "not ready", "Release Prep")
	require.NoError(t, err)
	e.h.ReconcileBatches(ctx)
	b := e.batch(t, q, "v2.1.32")
	require.NotNil(t, b)
	assert.NotContains(t, b.TaskIDs, s, "a person sent it back: the plan does not undo that")
}
