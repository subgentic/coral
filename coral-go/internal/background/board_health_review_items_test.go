package background

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestReviewItems(t *testing.T) {
	reviews := map[string][]int64{"QA": {1, 2, 3, 4}, "Sec": {5, 6}, "Lead": {7, 8, 9}}
	reviewers := map[string]bool{"QA": true, "Sec": true, "Lead": true}
	items := reviewItems(reviews, reviewers, map[string]bool{"9": true}, map[string]bool{"Sec": true})
	require.Len(t, items, 1, "QA has four while Sec is idle; Lead's third is parked")
	assert.Equal(t, "4 reviews waiting (#1, #2, #3, ...) while Sec is idle", items[0].Problem)
	assert.Equal(t, "move one to Sec", items[0].Suggest)
	assert.Empty(t, reviewItems(map[string][]int64{"QA": {1, 2, 3}}, reviewers, nil, map[string]bool{"QA": true}), "the idle one must be another reviewer")
	assert.Empty(t, reviewItems(map[string][]int64{"QA": {1, 2, 3}}, reviewers, nil, map[string]bool{"Bob": true}), "an idle non-reviewer does not count")
	assert.Len(t, reviewItems(map[string][]int64{"QA": {1, 2, 3}}, reviewers, nil, map[string]bool{"Lead": true}), 1, "three is enough")
}
