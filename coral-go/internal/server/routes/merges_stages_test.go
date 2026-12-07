package routes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

func stageKeys(cs []mergesStageCount) []string {
	var out []string
	for _, c := range cs {
		out = append(out, c.Key)
	}
	return out
}

// A queue with no stage list reads as the three fixed stages, and each row says which one it is in.
func TestMergesDefaultTemplateGivesEachRowItsStage(t *testing.T) {
	e := newMergesEnv(t, true)
	released := mergesCommit(t, e.repo, "a.txt")
	mergesGit(t, e.repo, "tag", "v2.1.29")
	landed := mergesCommit(t, e.repo, "b.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side")
	side := mergesCommit(t, e.repo, "c.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.approve(t, "released work", released)
	e.approve(t, "landed work", landed)
	e.approve(t, "side work", side)
	e.queue(t, "Main", e.repo, "mt")
	_, got := e.read(t, "")
	by := map[string]mergesRow{}
	for _, r := range got.Rows {
		by[r.Title] = r
	}
	assert.Equal(t, "released", by["released work"].Stage)
	assert.Equal(t, "v2.1.29", by["released work"].StageValue)
	assert.Equal(t, "landed", by["landed work"].Stage)
	assert.Equal(t, "waiting", by["side work"].Stage)
	var words []string
	for _, st := range got.Queue.Stages {
		words = append(words, st.Word)
	}
	assert.Equal(t, []string{"Waiting", "Landed", "Released"}, words)
	assert.Equal(t, []string{"waiting", "landed", "released"}, stageKeys(got.StageCounts))
	assert.Equal(t, 1, got.StageCounts[0].Count)
	assert.Equal(t, 1, got.StageCounts[1].Count)
	assert.Equal(t, 1, got.StageCounts[2].Count)
}

// A list of the queue's own: any number of stages, in its words and order; the furthest stage whose check says yes wins.
func TestMergesCustomStageListPlacesRowsByTheirChecks(t *testing.T) {
	e := newMergesEnv(t, true)
	tagged := mergesCommit(t, e.repo, "a.txt")
	mergesGit(t, e.repo, "tag", "v1.0.0")
	onMain := mergesCommit(t, e.repo, "b.txt")
	mergesGit(t, e.repo, "branch", "staging")
	onStaging := mergesCommit(t, e.repo, "c.txt") // main is ahead of staging: staging holds a and b only
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side")
	side := mergesCommit(t, e.repo, "d.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.approve(t, "tagged work", tagged)
	e.approve(t, "staging work", onMain)
	e.approve(t, "main only work", onStaging)
	e.approve(t, "side work", side)
	id := e.queue(t, "Shop", e.repo, "mt")
	list := []board.MergeStage{
		{Key: "approved", Word: "Ready"},
		{Key: "staging", Word: "On staging", Reached: &board.MergeStageReached{OnBranch: "staging"}},
		{Key: "merged", Word: "Merged", Reached: &board.MergeStageReached{OnBranch: "main"}},
		{Key: "shipped", Word: "Shipped", Reached: &board.MergeStageReached{InTag: "v1.*"}},
	}
	_, err := e.bs.UpdateMergeQueue(t.Context(), id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)

	_, got := e.read(t, "")
	by := map[string]mergesRow{}
	for _, r := range got.Rows {
		by[r.Title] = r
	}
	assert.Equal(t, "shipped", by["tagged work"].Stage, "the furthest stage wins: it is on staging and main too")
	assert.Equal(t, "v1.0.0", by["tagged work"].StageValue)
	assert.Equal(t, "merged", by["main only work"].Stage)
	assert.Equal(t, "approved", by["side work"].Stage)
	assert.Equal(t, "merged", by["staging work"].Stage, "main holds it; staging was passed over")
	assert.Equal(t, []string{"approved", "staging", "merged", "shipped"}, stageKeys(got.StageCounts))
	assert.Equal(t, "On staging", got.StageCounts[1].Word)
	require.Len(t, got.Queue.Stages, 4)
	assert.Equal(t, "Shipped", got.Queue.Stages[3].Word)
	assert.Equal(t, "no", by["side work"].Landed.State, "today's landed and release fields stay as they are")
}

// A check git cannot answer makes the row unknown, never a stage.
func TestMergesCustomStageListIsUnknownWhenABranchIsMissing(t *testing.T) {
	e := newMergesEnv(t, true)
	c := mergesCommit(t, e.repo, "a.txt")
	e.approve(t, "work", c)
	id := e.queue(t, "Shop", e.repo, "mt")
	list := []board.MergeStage{{Key: "approved"}, {Key: "prod", Word: "Prod", Reached: &board.MergeStageReached{OnBranch: "no-such-branch"}}}
	_, err := e.bs.UpdateMergeQueue(t.Context(), id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	_, got := e.read(t, "")
	require.Len(t, got.Rows, 1)
	assert.Equal(t, "unknown", got.Rows[0].Stage)
	assert.NotEmpty(t, got.Rows[0].StageError)
	assert.Equal(t, []string{"approved", "prod", "unknown"}, stageKeys(got.StageCounts))
}
