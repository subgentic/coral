package board

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The url check (Queues slice 13, task #24843): a stage is reached when an address the service answers on names a commit or a version. https only, the address exactly as the Operator approved it.
func TestStageURLCheckIsValidatedByName(t *testing.T) {
	approved := MergeStage{Key: "approved"}
	at := func(u, holds string) []MergeStage {
		return []MergeStage{approved, {Key: "production", Reached: &MergeStageReached{URL: u, Holds: holds}}}
	}
	cases := map[string]struct {
		list []MergeStage
		want string
	}{
		"plain http":            {at("http://shop.example/version", "commit"), "https"},
		"no host":               {at("https:///version", "commit"), "https"},
		"a user name":           {at("https://me:pw@shop.example/version", "commit"), "user name"},
		"a fragment":            {at("https://shop.example/version#x", "commit"), "fragment"},
		"a query string":        {at("https://shop.example/version?token=abc", "commit"), "nothing secret belongs in the address"},
		"an empty query":        {at("https://shop.example/version?", "commit"), "no query"},
		"a space":               {at("https://shop.example/a b", "commit"), "address"},
		"too long":              {at("https://shop.example/"+strings.Repeat("a", 400), "commit"), "address"},
		"holds nothing":         {at("https://shop.example/version", ""), "holds: commit or holds: version"},
		"holds something else":  {at("https://shop.example/version", "build"), "holds: commit or holds: version"},
		"holds without address": {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{OnBranch: "main", Holds: "commit"}}}, "holds goes with url"},
		"address and a branch":  {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{OnBranch: "main", URL: "https://shop.example/v", Holds: "commit"}}}, "exactly one check"},
		"marker still later":    {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{Marker: "staging"}}}, "later slice"},
		"grouped under address": {[]MergeStage{approved, {Key: "m", Reached: &MergeStageReached{URL: "https://shop.example/v", Holds: "version"}, Group: true}}, "grouped under"},
	}
	for name, c := range cases {
		_, err := stageQueue(c.list...).clean()
		require.Error(t, err, name)
		assert.ErrorIs(t, err, ErrMergeQueueInvalid, name)
		assert.True(t, strings.Contains(err.Error(), c.want), name+": "+err.Error())
	}
	q, err := stageQueue(at("  https://shop.example:8443/prod/version  ", "version")...).clean()
	require.NoError(t, err)
	assert.Equal(t, "https://shop.example:8443/prod/version", q.Definition.StageList[1].Reached.URL, "kept exactly as written, trimmed")
	assert.Equal(t, "version", q.Definition.StageList[1].Reached.Holds)
}

func urlQueue(u string) MergeQueue {
	return MergeQueue{Name: "Shop", Repo: "/tmp/shop", Definition: MergeQueueDefinition{StageList: []MergeStage{{Key: "approved"},
		{Key: "production", Word: "Production", Reached: &MergeStageReached{URL: u, Holds: "commit"}}}}}
}

// An address is pending until the Operator approves exactly that text; changing the text makes it pending again, and a decision on an address no stage names any more is forgotten.
func TestStageURLApprovalIsOfTheExactText(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	q, err := s.CreateMergeQueue(ctx, urlQueue("https://shop.example/version"))
	require.NoError(t, err)
	assert.Equal(t, URLPending, q.URLState("https://shop.example/version"))
	assert.Equal(t, []string{"https://shop.example/version"}, q.PendingURLs())

	_, err = s.DecideMergeQueueURL(ctx, q.ID, "https://other.example/version", URLApproved, "Operator")
	assert.ErrorIs(t, err, ErrURLNotInQueue, "only an address a stage names can be decided")
	q, err = s.DecideMergeQueueURL(ctx, q.ID, "https://shop.example/version", URLApproved, "Operator")
	require.NoError(t, err)
	assert.Equal(t, URLApproved, q.URLState("https://shop.example/version"))
	assert.Empty(t, q.PendingURLs())

	q, err = s.GetMergeQueue(ctx, q.ID)
	require.NoError(t, err)
	assert.Equal(t, URLApproved, q.URLState("https://shop.example/version"), "the decision is stored with the queue")

	name := "Shop web"
	q, err = s.UpdateMergeQueue(ctx, q.ID, MergeQueuePatch{Name: &name})
	require.NoError(t, err)
	assert.Equal(t, URLApproved, q.URLState("https://shop.example/version"), "an edit of something else keeps the decision")

	list := urlQueue("https://shop.example/v2/version").Definition.StageList
	q, err = s.UpdateMergeQueue(ctx, q.ID, MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	assert.Equal(t, URLPending, q.URLState("https://shop.example/v2/version"), "a changed text is pending again")
	assert.Empty(t, q.Definition.URLDecisions, "the old address's decision is forgotten with it")

	q, err = s.DecideMergeQueueURL(ctx, q.ID, "https://shop.example/v2/version", URLDenied, "Operator")
	require.NoError(t, err)
	assert.Equal(t, URLDenied, q.URLState("https://shop.example/v2/version"))
	assert.Empty(t, q.PendingURLs(), "a denied address is not asked again until its text changes")
}

// The address's hash names it in a question's button without putting the address in the button.
func TestStageURLHashIsStable(t *testing.T) {
	assert.Equal(t, URLHash("https://shop.example/version"), URLHash("https://shop.example/version"))
	assert.NotEqual(t, URLHash("https://shop.example/version"), URLHash("https://shop.example/version/"))
	assert.Len(t, URLHash("https://shop.example/version"), 16)
}
