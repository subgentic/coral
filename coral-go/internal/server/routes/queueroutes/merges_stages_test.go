package queueroutes

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/landedcommits"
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

// The Operator's release-branch queue: Approved, On release branch, On main, Tagged. A change that landed on the release branch first reads as landed there; a fix straight to main reads On main, the release branch passed over.
func releaseBranchStages() []board.MergeStage {
	return []board.MergeStage{{Key: "approved", Word: "Approved"},
		{Key: "on_release", Word: "On release branch", Reached: &board.MergeStageReached{OnRelease: true}},
		{Key: "on_main", Word: "On main", Reached: &board.MergeStageReached{OnBranch: "main"}},
		{Key: "tagged", Word: "Tagged", Reached: &board.MergeStageReached{InTag: "v*"}, Group: true}}
}

func TestMergesReleaseBranchStageReadsWhereAChangeReallyLanded(t *testing.T) {
	e := newMergesEnv(t, true)
	ctx := t.Context()
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "branch", "release/v0.9.4")
	fix := mergesCommit(t, e.repo, "fix.txt") // straight to main
	mergesGit(t, e.repo, "checkout", "-q", "release/v0.9.4")
	onRelease := mergesCommit(t, e.repo, "feature.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side", "main")
	picked := mergesCommit(t, e.repo, "picked.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	mergesCommit(t, e.repo, "between.txt")      // main moves on, so the pick is a new commit, not a fast-forward to the same one
	mergesGit(t, e.repo, "cherry-pick", picked) // the same patch under another commit
	t1 := e.approve(t, "release work", onRelease)
	t2 := e.approve(t, "fix to main", fix)
	t3 := e.approve(t, "cherry-picked", picked)
	t4 := e.approve(t, "no release named", mergesCommit(t, e.repo, "later.txt")) // on main, in no batch
	id := e.queue(t, "Mobile", e.repo, "mt")
	list := releaseBranchStages()
	_, err := e.bs.UpdateMergeQueue(ctx, id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	b, err := e.bs.StartMergeBatch(ctx, id, "Operator", "", "v0.9.4")
	require.NoError(t, err)
	_, err = e.bs.AddToMergeBatch(ctx, id, b.Number, []int64{t1, t2, t3}, "", "Operator")
	require.NoError(t, err)
	require.NoError(t, e.bs.SetMergeReleaseBranch(ctx, id, "v0.9.4", "release/v0.9.4", "Operator"))

	// A request gives git 4 s for its rows; on a loaded machine a row it did not finish shows Checking and is placed by the next read: read until none is checking.
	var got mergesReply
	require.Eventually(t, func() bool {
		_, got = e.read(t, "")
		for _, r := range got.Rows {
			if r.Checking {
				return false
			}
		}
		return len(got.Rows) > 0
	}, 60*time.Second, 200*time.Millisecond, "every row is placed within a few reads")
	by := map[int64]mergesRow{}
	for _, r := range got.Rows {
		by[r.TaskID] = r
	}
	assert.Equal(t, "on_release", by[t1].Stage, "landed on the release branch first")
	require.NotNil(t, by[t1].StageMatch)
	assert.Equal(t, "ancestor", by[t1].StageMatch.How)
	assert.Equal(t, "release/v0.9.4", by[t1].StageMatch.Branch)
	assert.Equal(t, "on_main", by[t2].Stage, "a fix straight to main reads On main, the release branch passed over")
	assert.Equal(t, "on_main", by[t3].Stage)
	require.NotNil(t, by[t3].StageMatch)
	assert.Equal(t, "same_patch", by[t3].StageMatch.How, "a cherry-pick leaves the same patch under another commit")
	assert.NotEqual(t, picked, by[t3].StageMatch.SHA)
	assert.Equal(t, "on_main", by[t4].Stage)
	assert.Contains(t, by[t4].StageNote, "no release is named", "not Unknown: nothing failed")
	assert.Equal(t, "release/v0.9.4", by[t1].Batch.Branch)

	var planned *mergesGroup
	for i := range got.Groups {
		if got.Groups[i].State == "planned" {
			planned = &got.Groups[i]
		}
	}
	require.NotNil(t, planned)
	counts := map[string]int{}
	for _, c := range planned.StageCounts {
		counts[c.Key] = c.Count
	}
	assert.Equal(t, map[string]int{"approved": 0, "on_release": 1, "on_main": 2, "tagged": 0}, counts, "each release group counts its own rows per stage")
}

func TestMergesReleaseBranchSaysWhatItWaitsOnAndUnknownOnlyWhenGitFails(t *testing.T) {
	e := newMergesEnv(t, true)
	ctx := t.Context()
	c := mergesCommit(t, e.repo, "a.txt")
	side := func() string {
		mergesGit(t, e.repo, "checkout", "-q", "-b", "side", "main")
		h := mergesCommit(t, e.repo, "side.txt")
		mergesGit(t, e.repo, "checkout", "-q", "main")
		return h
	}()
	t1 := e.approve(t, "release named, no branch", side)
	t2 := e.approve(t, "branch not created yet", c)
	id := e.queue(t, "Mobile", e.repo, "mt")
	list := releaseBranchStages()
	_, err := e.bs.UpdateMergeQueue(ctx, id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	b1, _ := e.bs.StartMergeBatch(ctx, id, "Operator", "", "v1.0.0") // a release with no branch
	_, err = e.bs.AddToMergeBatch(ctx, id, b1.Number, []int64{t1}, "", "Operator")
	require.NoError(t, err)
	b2, _ := e.bs.StartMergeBatch(ctx, id, "Operator", "", "v1.1.0") // a branch named, not created yet
	_, err = e.bs.AddToMergeBatch(ctx, id, b2.Number, []int64{t2}, "", "Operator")
	require.NoError(t, err)
	require.NoError(t, e.bs.SetMergeReleaseBranch(ctx, id, "v1.1.0", "release/v1.1.0", "Operator"))
	_, got := e.read(t, "")
	by := map[int64]mergesRow{}
	for _, r := range got.Rows {
		by[r.TaskID] = r
	}
	assert.Equal(t, "approved", by[t1].Stage)
	assert.Contains(t, by[t1].StageNote, "has no branch")
	assert.Equal(t, "on_main", by[t2].Stage, "the release branch does not exist yet: it is waited on, not Unknown; main holds the change")
	assert.Contains(t, by[t2].StageNote, "does not exist yet")
	assert.Empty(t, by[t1].StageError)
}

func TestMergesFindsATaskByItsTrailerOnlyWhenTheQueueAllowsIt(t *testing.T) {
	e := newMergesEnv(t, true)
	ctx := t.Context()
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side", "main")
	head := mergesCommit(t, e.repo, "work.txt") // the approved commit, on a branch that never lands as it is
	mergesGit(t, e.repo, "checkout", "-q", "main")
	tid := e.approve(t, "squashed work", head)
	require.NoError(t, os.WriteFile(filepath.Join(e.repo, "squashed.txt"), []byte("different patch"), 0o644))
	mergesGit(t, e.repo, "add", "squashed.txt")
	mergesGit(t, e.repo, "commit", "-q", "-m", "squashed work\n\nCoral-Task: mt#"+strconv.FormatInt(tid, 10))
	id := e.queue(t, "Shop", e.repo, "mt")
	list := []board.MergeStage{{Key: "approved"}, {Key: "merged", Word: "Merged", Reached: &board.MergeStageReached{OnBranch: "main"}}}
	_, err := e.bs.UpdateMergeQueue(ctx, id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)

	_, got := e.read(t, "")
	assert.Equal(t, "approved", got.Rows[0].Stage, "off by default: anyone who can commit can write a trailer")
	on := true
	_, err = e.bs.UpdateMergeQueue(ctx, id, board.MergeQueuePatch{MatchTrailer: &on})
	require.NoError(t, err)
	_, got = e.read(t, "")
	assert.Equal(t, "merged", got.Rows[0].Stage)
	require.NotNil(t, got.Rows[0].StageMatch)
	assert.Equal(t, "trailer", got.Rows[0].StageMatch.How)
	assert.Len(t, got.Rows[0].StageMatch.SHA, 40)
}

func TestMergesFindsTheCommitTheTaskNames(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side", "main")
	head := mergesCommit(t, e.repo, "work.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	named := mergesCommit(t, e.repo, "resolved.txt") // a hand-resolved landing: the patch differs
	h := NewMergesHandler(e.bs, e.ss)
	row := &mergesRow{TaskID: 1, Board: "mt", ApprovedHead: head, taskCommits: []string{named}}
	repo, root, _ := h.repo(t.Context(), &board.MergeQueue{Repo: e.repo})
	state, m, _ := h.matchOnBranch(t.Context(), row, &board.MergeQueue{}, root, repo.Branch, nil)
	assert.Equal(t, "yes", state)
	require.NotNil(t, m)
	assert.Equal(t, "task_commit", m.How)
	assert.Equal(t, named, m.SHA)
	row.taskCommits = nil
	state, m, _ = h.matchOnBranch(t.Context(), row, &board.MergeQueue{}, root, repo.Branch, nil)
	assert.Equal(t, "no", state)
	assert.Nil(t, m)
}

func TestARunningBatchTakesItsReleaseBranchFromTheQueuesRuleOnlyWhenNoneIsNamed(t *testing.T) {
	e := newMergesEnv(t, false)
	ctx := t.Context()
	id := e.queue(t, "Mobile", t.TempDir(), "mt")
	rule := "release/{version}"
	q, err := e.bs.UpdateMergeQueue(ctx, id, board.MergeQueuePatch{ReleaseBranch: &rule})
	require.NoError(t, err)
	h := NewMergesHandler(e.bs, e.ss)
	rc := recordCtx{q: q, who: "Operator"}
	note, err := h.nameReleaseBranch(ctx, rc, "v0.9.4", nil)
	require.NoError(t, err)
	assert.Contains(t, note, "from this queue's pattern")
	got, _ := e.bs.ReleaseBranchOf(ctx, id, "v0.9.4")
	assert.Equal(t, "release/v0.9.4", got)
	own := "hotfix/0.9.4"
	_, err = h.nameReleaseBranch(ctx, rc, "v0.9.4", &own)
	require.NoError(t, err)
	note, err = h.nameReleaseBranch(ctx, rc, "v0.9.4", nil)
	require.NoError(t, err)
	assert.Empty(t, note, "a named branch is not overwritten by the rule")
	got, _ = e.bs.ReleaseBranchOf(ctx, id, "v0.9.4")
	assert.Equal(t, "hotfix/0.9.4", got)
	_, err = h.nameReleaseBranch(ctx, rc, "", &own)
	assert.Error(t, err, "a branch belongs to a release")
	none := recordCtx{q: &board.MergeQueue{ID: id}, who: "Operator"}
	note, err = h.nameReleaseBranch(ctx, none, "v0.9.5", nil)
	require.NoError(t, err)
	assert.Empty(t, note)
	got, _ = e.bs.ReleaseBranchOf(ctx, id, "v0.9.5")
	assert.Empty(t, got, "no rule and no name: the release has no branch, Coral does not guess")
}

// A tag on the release branch must be read even before the change reaches main.
func TestMergesReleaseBranchAdvancesToTagged(t *testing.T) {
	for _, tag := range []string{"v9.9.9", "v9.9.9-rc1"} {
		t.Run(tag, func(t *testing.T) {
			e := newMergesEnv(t, true)
			mergesCommit(t, e.repo, "base.txt")
			mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v9.9.9")
			head := mergesCommit(t, e.repo, "feature.txt")
			mergesGit(t, e.repo, "checkout", "-q", "main")
			tid := e.approve(t, "release feature", head)
			id := e.queue(t, "Main", e.repo, "mt")
			rule := "release/{version}"
			_, err := e.bs.UpdateMergeQueue(t.Context(), id, board.MergeQueuePatch{ReleaseBranch: &rule})
			require.NoError(t, err)
			b, err := e.bs.StartMergeBatch(t.Context(), id, "Operator", "", "v9.9.9")
			require.NoError(t, err)
			_, err = e.bs.AddToMergeBatch(t.Context(), id, b.Number, []int64{tid}, "", "Operator")
			require.NoError(t, err)
			_, got := e.read(t, "")
			require.Len(t, got.Rows, 1)
			require.Equal(t, "on_release", got.Rows[0].Stage)
			mergesGit(t, e.repo, "tag", tag, head)
			// Clear the negative tag cache without sleeping or changing the task/queue.
			e.h.git = landedcommits.Ancestry{}
			_, got = e.read(t, "")
			require.Len(t, got.Rows, 1)
			assert.Equal(t, "released", got.Rows[0].Stage)
			assert.Equal(t, tag, got.Rows[0].StageValue)
			assert.Equal(t, "released", got.Rows[0].Release.State)
			assert.Equal(t, tag, got.Rows[0].Release.Version)
			q, err := e.bs.GetMergeQueue(t.Context(), id)
			require.NoError(t, err)
			doc, err := (&QueuesHandler{B: e.bs, M: e.h}).deployDoc(httptest.NewRequest("GET", "/api/queues/Main", nil), *q, true)
			require.NoError(t, err)
			require.Len(t, doc.Items, 1)
			assert.Equal(t, "released", doc.Items[0].Stage)
			assert.Equal(t, tag, doc.Items[0].StageValue)
			assert.Equal(t, 1, doc.Counts["released"])
			// Main can later carry a different commit for the same patch;
			// that must not erase the tag already holding the approved head.
			mergesCommit(t, e.repo, "main-moved.txt")
			mergesGit(t, e.repo, "cherry-pick", head)
			e.h.git = landedcommits.Ancestry{}
			_, got = e.read(t, "")
			require.Len(t, got.Rows, 1)
			assert.Equal(t, "released", got.Rows[0].Stage)
			assert.Equal(t, tag, got.Rows[0].StageValue)
		})
	}
}

// The shared queue has all stored entries, even when its old approvals would
// fall beyond the Merges page's 200-row window or its team is no longer active.
func TestQueuesTagStagesIncludeOlderStoredEntries(t *testing.T) {
	e := newMergesEnv(t, true)
	head := mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v9.9.9")
	tid := e.approve(t, "old queued change", head)
	id := e.queue(t, "Main", e.repo, "mt")
	b, err := e.bs.StartMergeBatch(t.Context(), id, "Operator", "", "v9.9.9")
	require.NoError(t, err)
	_, err = e.bs.AddToMergeBatch(t.Context(), id, b.Number, []int64{tid}, "", "Operator")
	require.NoError(t, err)
	for i := 0; i <= MergesMaxRows; i++ {
		e.approve(t, "new unrelated approval", head)
	}
	q, err := e.bs.GetMergeQueue(t.Context(), id)
	require.NoError(t, err)
	noTeams := []string{}
	_, err = e.bs.UpdateMergeQueue(t.Context(), id, board.MergeQueuePatch{Teams: &noTeams})
	require.NoError(t, err)
	doc, err := (&QueuesHandler{B: e.bs, M: e.h}).deployDoc(httptest.NewRequest("GET", "/api/queues/Main", nil), *q, true)
	require.NoError(t, err)
	require.Len(t, doc.Items, 1)
	assert.Equal(t, tid, doc.Items[0].Task)
	assert.Equal(t, "released", doc.Items[0].Stage)
	assert.Equal(t, "v9.9.9", doc.Items[0].StageValue)
	assert.Equal(t, 1, doc.Counts["released"])
}

// A stage whose check did not finish says so (task #26870): with no time for git, a change that is on the release branch, on main or cherry-picked reads Checking, never an older stage such as Approved, and the
// next reads place it where it landed.
func TestMergesStageOutOfGitTimeShowsCheckingNotAnOlderStage(t *testing.T) {
	e := newMergesEnv(t, true)
	ctx := t.Context()
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "branch", "release/v0.9.4")
	fix := mergesCommit(t, e.repo, "fix.txt")
	mergesGit(t, e.repo, "checkout", "-q", "release/v0.9.4")
	onRelease := mergesCommit(t, e.repo, "feature.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	t1 := e.approve(t, "release work", onRelease)
	t2 := e.approve(t, "fix to main", fix)
	id := e.queue(t, "Mobile", e.repo, "mt")
	list := releaseBranchStages()
	_, err := e.bs.UpdateMergeQueue(ctx, id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	b, err := e.bs.StartMergeBatch(ctx, id, "Operator", "", "v0.9.4")
	require.NoError(t, err)
	_, err = e.bs.AddToMergeBatch(ctx, id, b.Number, []int64{t1, t2}, "", "Operator")
	require.NoError(t, err)
	require.NoError(t, e.bs.SetMergeReleaseBranch(ctx, id, "v0.9.4", "release/v0.9.4", "Operator"))

	e.h.wait = time.Nanosecond
	_, first := e.read(t, "")
	require.Len(t, first.Rows, 2)
	for _, r := range first.Rows {
		assert.NotEqual(t, "approved", r.Stage, "%s: a check that ran out of time is not the first stage", r.Title)
		assert.Equal(t, "unknown", r.Stage, r.Title)
		assert.True(t, r.Checking, r.Title)
		require.NotNil(t, r.Waiting, r.Title)
		assert.Equal(t, "Checking…", r.Waiting.Text, r.Title)
	}
	e.h.wait = 4 * time.Second
	require.Eventually(t, func() bool {
		_, got := e.read(t, "")
		stages := map[int64]string{}
		for _, r := range got.Rows {
			if !r.Checking {
				stages[r.TaskID] = r.Stage
			}
		}
		return stages[t1] == "on_release" && stages[t2] == "on_main"
	}, 60*time.Second, 200*time.Millisecond, "the next reads place each change where it landed")
}

// The same with git's answers for main already kept (an earlier read filled them): the release-branch check still needs git, and with no time for it the row is not left at Approved, where it never was.
func TestMergesReleaseBranchStageOutOfGitTimeAfterAWarmReadIsNotAnOlderStage(t *testing.T) {
	e := newMergesEnv(t, true)
	ctx := t.Context()
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "branch", "release/v0.9.4")
	mergesGit(t, e.repo, "checkout", "-q", "release/v0.9.4")
	onRelease := mergesCommit(t, e.repo, "feature.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	t1 := e.approve(t, "release work", onRelease)
	id := e.queue(t, "Mobile", e.repo, "mt")
	list := releaseBranchStages()
	_, err := e.bs.UpdateMergeQueue(ctx, id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	b, err := e.bs.StartMergeBatch(ctx, id, "Operator", "", "v0.9.4")
	require.NoError(t, err)
	_, err = e.bs.AddToMergeBatch(ctx, id, b.Number, []int64{t1}, "", "Operator")
	require.NoError(t, err)
	require.NoError(t, e.bs.SetMergeReleaseBranch(ctx, id, "v0.9.4", "release/v0.9.4", "Operator"))

	require.Eventually(t, func() bool { // warm: every answer for main is kept
		_, got := e.read(t, "")
		return len(got.Rows) == 1 && !got.Rows[0].Checking && got.Rows[0].Stage == "on_release"
	}, 60*time.Second, 200*time.Millisecond, "the row is placed on the release branch")
	e.h.wait = time.Nanosecond
	_, cold := e.read(t, "")
	require.Len(t, cold.Rows, 1)
	r := cold.Rows[0]
	assert.NotEqual(t, "approved", r.Stage, "a check that ran out of time is not the first stage")
	assert.True(t, r.Stage == "on_release" || (r.Stage == "unknown" && r.Checking), "it keeps its place or says it is checking: %s, checking %v", r.Stage, r.Checking)
}
