package board

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func stageQueue(list ...MergeStage) MergeQueue {
	return MergeQueue{Name: "Shop", Repo: "/tmp/shop", Definition: MergeQueueDefinition{StageList: list}}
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
		"marker is a later slice":     {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{Marker: "staging"}}}, "later slice"},
		"url is a later slice":        {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{URL: "https://x"}}}, "later slice"},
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
	q, err := s.CreateMergeQueue(t.Context(), MergeQueue{Name: "Shop", Repo: "/tmp/shop", Definition: MergeQueueDefinition{StageList: list}})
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
	_, err := s.db.ExecContext(t.Context(), `INSERT INTO merge_queues (name, repo, branch, teams, movers, definition, created_by, created_at, updated_at) VALUES ('Old', '/tmp/old', 'main', '[]', '[]', ?, 'Operator', 't', 't')`,
		`{"description":"old","columns":{"task":"Job"},"stages":{"landed":"Merged"}}`)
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
