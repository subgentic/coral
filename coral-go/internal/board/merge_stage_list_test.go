package board

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func stageQueue(list ...MergeStage) MergeQueue {
	return MergeQueue{Name: "Shop", Repo: testRepoPath("shop"), Definition: MergeQueueDefinition{StageList: list}}
}

func TestStageListIsValidatedByName(t *testing.T) {
	branch := func(b string) *MergeStageReached { return &MergeStageReached{OnBranch: b} }
	approved := MergeStage{Key: "approved"}
	cases := map[string]struct {
		list []MergeStage
		want string
	}{
		"first must be approved":      {[]MergeStage{{Key: "merged", Reached: branch("main")}, {Key: "x", Reached: branch("y")}}, "first stage is always approved"},
		"no check":                    {[]MergeStage{approved, {Key: "merged"}}, "name its check"},
		"both checks":                 {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{OnBranch: "a", InTag: "v*"}}}, "exactly one check"},
		"needs on approved":           {[]MergeStage{{Key: "approved", Needs: []MergeNeed{{Gate: "batch"}}}, {Key: "m", Reached: branch("a")}}, "approved needs nothing"},
		"unknown need":                {[]MergeStage{approved, {Key: "m", Reached: branch("a"), Needs: []MergeNeed{{Gate: "tests"}}}}, "needs is"},
		"a need said twice":           {[]MergeStage{approved, {Key: "m", Reached: branch("a"), Needs: []MergeNeed{{OK: "operator"}, {OK: "operator"}}}}, "needs is"},
		"both in one need":            {[]MergeStage{approved, {Key: "m", Reached: branch("a"), Needs: []MergeNeed{{Gate: "batch", OK: "operator"}}}}, "needs is"},
		"duplicate key":               {[]MergeStage{approved, {Key: "m", Reached: branch("a")}, {Key: "m", Reached: branch("b")}}, "used twice"},
		"reserved key":                {[]MergeStage{approved, {Key: "unknown", Reached: branch("a")}}, "not a stage"},
		"bad key":                     {[]MergeStage{approved, {Key: "Bad Key", Reached: branch("a")}}, "lowercase"},
		"branch with a dash first":    {[]MergeStage{approved, {Key: "m", Reached: branch("-x")}}, "not a branch name"},
		"tag with spaces":             {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{InTag: "v 1"}}}, "in_tag"},
		"group other pattern":         {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{InTag: "rc*"}, Group: true}}, "grouped under"},
		"only approved":               {[]MergeStage{approved}, "at least one more"},
		"control character in a word": {[]MergeStage{approved, {Key: "m", Word: "a\nb", Reached: branch("a")}}, "plain text"},
		"too many":                    {append([]MergeStage{approved}, manyStages(MaxMergeStages)...), "at most"},
	}
	for name, c := range cases {
		_, err := stageQueue(c.list...).clean()
		require.Error(t, err, name)
		assert.ErrorIs(t, err, ErrMergeQueueInvalid, name)
		assert.True(t, strings.Contains(err.Error(), c.want), name+": "+err.Error())
	}
}

func manyStages(n int) []MergeStage {
	var out []MergeStage
	for i := 0; i < n; i++ {
		out = append(out, MergeStage{Key: "s" + strings.Repeat("a", i), Reached: &MergeStageReached{OnBranch: "main"}})
	}
	return out
}

func TestQueueWithoutAStageListReadsAsTheDefaultTemplateInItsOwnWords(t *testing.T) {
	q := MergeQueue{Branch: "main", Definition: MergeQueueDefinition{Stages: map[string]string{"landed": "Merged"}}}
	got := q.EffectiveStages()
	require.Len(t, got, 3)
	assert.Equal(t, []string{"Waiting", "Merged", "Released"}, []string{got[0].Word, got[1].Word, got[2].Word})
	assert.Equal(t, "main", got[1].Reached.OnBranch)
	assert.Equal(t, "v*", got[2].Reached.InTag)
	assert.True(t, got[2].Group)
}

func TestStageListIsStoredReadAndRestoredToTheDefault(t *testing.T) {
	s := testStore(t)
	list := []MergeStage{{Key: "approved", Word: "Ready"}, {Key: "merged", Word: "Merged", Reached: &MergeStageReached{OnBranch: "main"}},
		{Key: "tagged", Reached: &MergeStageReached{InTag: "v*"}, Group: true}}
	q, err := s.CreateMergeQueue(t.Context(), MergeQueue{Name: "Shop", Repo: testRepoPath("shop"), Definition: MergeQueueDefinition{StageList: list}})
	require.NoError(t, err)
	got, err := s.GetMergeQueue(t.Context(), q.ID)
	require.NoError(t, err)
	st := got.EffectiveStages()
	require.Len(t, st, 3)
	assert.Equal(t, "Ready", st[0].Word)
	assert.Equal(t, "Tagged", st[2].Word, "a stage with no word is shown by its key")
	empty := []MergeStage{}
	got, err = s.UpdateMergeQueue(t.Context(), q.ID, MergeQueuePatch{StageList: &empty})
	require.NoError(t, err)
	assert.Empty(t, got.Definition.StageList, "an empty list goes back to the default template")
	assert.Equal(t, "Waiting", got.EffectiveStages()[0].Word)
}

// A queue stored by the release before this one has no stage_list: it reads as the Merges list in the words it had, and its next edit keeps them.
func TestAQueueStoredBeforeStageListsReadsAsMerges(t *testing.T) {
	s := testStore(t)
	_, err := s.db.ExecContext(t.Context(), `INSERT INTO merge_queues (name, repo, branch, teams, movers, definition, created_by, created_at, updated_at) VALUES ('Old', ?, 'main', '[]', '[]', ?, 'Operator', 't', 't')`,
		testRepoPath("old"), `{"description":"old","columns":{"task":"Job"},"stages":{"landed":"Merged"}}`)
	require.NoError(t, err)
	qs, err := s.ListMergeQueues(t.Context())
	require.NoError(t, err)
	require.Len(t, qs, 1)
	st := qs[0].EffectiveStages()
	require.Len(t, st, 3)
	assert.Equal(t, []string{"Waiting", "Merged", "Released"}, []string{st[0].Word, st[1].Word, st[2].Word})
	d := "still old"
	got, err := s.UpdateMergeQueue(t.Context(), qs[0].ID, MergeQueuePatch{Description: &d})
	require.NoError(t, err)
	assert.Equal(t, "Job", got.Definition.Columns["task"])
	assert.Empty(t, got.Definition.StageList)
}

func TestReleaseBranchStageAndRuleAreValidated(t *testing.T) {
	list := []MergeStage{{Key: "approved"}, {Key: "on_release", Word: "On release branch", Reached: &MergeStageReached{OnRelease: true}},
		{Key: "on_main", Reached: &MergeStageReached{OnBranch: "main"}}, {Key: "tagged", Reached: &MergeStageReached{InTag: "v*"}, Group: true}}
	q := stageQueue(list...)
	q.Definition.ReleaseBranch = "release/{version}"
	got, err := q.clean()
	require.NoError(t, err)
	assert.True(t, got.Definition.StageList[1].Reached.OnRelease)

	raw, err := json.Marshal(got.Definition.StageList[1])
	require.NoError(t, err)
	assert.JSONEq(t, `{"key":"on_release","word":"On release branch","reached":{"on_branch":{"of":"release"}}}`, string(raw))
	var back MergeStage
	require.NoError(t, json.Unmarshal(raw, &back))
	assert.True(t, back.Reached.OnRelease)
	assert.Error(t, json.Unmarshal([]byte(`{"key":"x","reached":{"on_branch":{"of":"tag"}}}`), &back))

	both := stageQueue(MergeStage{Key: "approved"}, MergeStage{Key: "m", Reached: &MergeStageReached{OnRelease: true, OnBranch: "main"}})
	_, err = both.clean()
	assert.ErrorContains(t, err, "not both")
	for _, bad := range []string{"release", "release/{version}/../x", "-x/{version}", "a b/{version}"} {
		q := stageQueue(list...)
		q.Definition.ReleaseBranch = bad
		_, err := q.clean()
		assert.ErrorContains(t, err, "release_branch", bad)
	}
}

func TestAReleaseHasOneBranchEveryBatchOfItReads(t *testing.T) {
	s := testStore(t)
	ctx := t.Context()
	q, err := s.CreateMergeQueue(ctx, MergeQueue{Name: "Mobile", Repo: t.TempDir(), CreatedBy: "Operator"})
	require.NoError(t, err)
	a, err := s.StartMergeBatch(ctx, q.ID, "Operator", "", "v0.9.4")
	require.NoError(t, err)
	b, err := s.StartMergeBatch(ctx, q.ID, "Operator", "", "v0.9.4")
	require.NoError(t, err)
	other, err := s.StartMergeBatch(ctx, q.ID, "Operator", "", "v0.9.5")
	require.NoError(t, err)
	assert.Empty(t, a.Branch, "no rule and no name: the release has no branch")
	require.NoError(t, s.SetMergeReleaseBranch(ctx, q.ID, "v0.9.4", "release/v0.9.4", "Operator"))
	for _, n := range []int{a.Number, b.Number, other.Number} {
		got, err := s.GetMergeBatch(ctx, q.ID, n)
		require.NoError(t, err)
		if got.Release == "v0.9.4" {
			assert.Equal(t, "release/v0.9.4", got.Branch, "both batches of the release read the one name")
		} else {
			assert.Empty(t, got.Branch)
		}
	}
	assert.Error(t, s.SetMergeReleaseBranch(ctx, q.ID, "v0.9.4", "--upload-pack=x", "Operator"))
	assert.Error(t, s.SetMergeReleaseBranch(ctx, q.ID, "", "release/x", "Operator"))
	require.NoError(t, s.SetMergeReleaseBranch(ctx, q.ID, "v0.9.4", "", "Operator"))
	got, _ := s.GetMergeBatch(ctx, q.ID, a.Number)
	assert.Empty(t, got.Branch)
}

func TestHoldsAndStageOKsAreStoredPerQueueAndTheOKIsOnlyForTheQuestionStillCurrent(t *testing.T) {
	s := testStore(t)
	ctx := t.Context()
	q, err := s.CreateMergeQueue(ctx, MergeQueue{Name: "Shop", Repo: testRepoPath("shop"), CreatedBy: "Operator"})
	require.NoError(t, err)
	require.Error(t, s.HoldMergeItem(ctx, q.ID, 5, "  ", "DevOps"), "a hold needs a reason")
	require.NoError(t, s.HoldMergeItem(ctx, q.ID, 5, "wait for the legal note", "DevOps"))
	require.NoError(t, s.HoldMergeItem(ctx, q.ID, 5, "legal said go-slow", "Lead"), "holding again changes the reason")
	holds, err := s.MergeHolds(ctx, q.ID)
	require.NoError(t, err)
	assert.Equal(t, "legal said go-slow", holds[5].Reason)
	assert.Equal(t, "Lead", holds[5].By)
	had, err := s.ReleaseMergeItem(ctx, q.ID, 5)
	require.NoError(t, err)
	assert.True(t, had)
	had, _ = s.ReleaseMergeItem(ctx, q.ID, 5)
	assert.False(t, had)

	require.NoError(t, s.AskStageOK(ctx, q.ID, MergeStageOK{Batch: 2, Stage: "production", Basis: "aaaa", AskBoard: "mt", AskID: 11, AskedBy: "DevOps"}))
	require.ErrorIs(t, s.AnswerStageOK(ctx, q.ID, 2, "production", "bbbb", 11, true), ErrStageOKGone, "a batch that changed since")
	require.ErrorIs(t, s.AnswerStageOK(ctx, q.ID, 2, "production", "aaaa", 10, true), ErrStageOKGone, "another question")
	require.NoError(t, s.AnswerStageOK(ctx, q.ID, 2, "production", "aaaa", 11, true))
	require.ErrorIs(t, s.AnswerStageOK(ctx, q.ID, 2, "production", "aaaa", 11, false), ErrStageOKGone, "answered once")
	recs, err := s.MergeStageOKs(ctx, q.ID)
	require.NoError(t, err)
	require.Len(t, recs, 1)
	assert.Equal(t, StageOKGiven, recs[0].State)
	require.NoError(t, s.AskStageOK(ctx, q.ID, MergeStageOK{Batch: 2, Stage: "production", Basis: "cccc", AskID: 12, AskedBy: "DevOps"}))
	recs, _ = s.MergeStageOKs(ctx, q.ID)
	assert.Equal(t, StageOKAsked, recs[0].State, "asking again makes it pending again")
	other, err := s.CreateMergeQueue(ctx, MergeQueue{Name: "Other", Repo: testRepoPath("other"), CreatedBy: "Operator"})
	require.NoError(t, err)
	recs, _ = s.MergeStageOKs(ctx, other.ID)
	assert.Empty(t, recs, "another queue has none")
}

// testRepoPath is an absolute folder path on every OS ("/tmp/x" is not absolute on Windows, so a queue stored with it is refused there).
func testRepoPath(name string) string { return filepath.Join(os.TempDir(), name) }
