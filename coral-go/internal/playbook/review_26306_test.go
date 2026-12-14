package playbook

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const reviewHead = "name: x\nintake: {source: a}\nteam: {template: coding-team}\n"

// Task #26306: the review: block of a playbook.
func TestParseTheReviewBlock(t *testing.T) {
	p, err := Parse("x", []byte(reviewHead+"review:\n  required: true\n  auto_delegate: false\n  default_reviewers: [Security, QA]\n  reviewer_pool: [QA, QA2, Tech Lead]\n"))
	require.NoError(t, err)
	require.NotNil(t, p.Review)
	require.NotNil(t, p.Review.Required)
	assert.True(t, *p.Review.Required)
	require.NotNil(t, p.Review.AutoDelegate)
	assert.False(t, *p.Review.AutoDelegate)
	assert.Equal(t, []string{"Security", "QA"}, p.Review.DefaultReviewers)
	assert.Equal(t, []string{"QA", "QA2", "Tech Lead"}, p.Review.ReviewerPool)
	assert.True(t, p.Review.ReviewersSet && p.Review.PoolSet)

	none, err := Parse("x", []byte(reviewHead))
	require.NoError(t, err)
	assert.Nil(t, none.Review, "a playbook without the block asks for nothing")

	one, err := Parse("x", []byte(reviewHead+"review: { required: true }\n"))
	require.NoError(t, err)
	assert.False(t, one.Review.ReviewersSet || one.Review.PoolSet, "lists the file does not name are left as the team has them")
	assert.Nil(t, one.Review.AutoDelegate)

	empty, err := Parse("x", []byte(reviewHead+"review: { default_reviewers: [] }\n"))
	require.NoError(t, err)
	assert.True(t, empty.Review.ReviewersSet, "an empty list is named: it clears the team's")
	assert.Empty(t, empty.Review.DefaultReviewers)
}

func TestABadReviewBlockSaysWhy(t *testing.T) {
	names := func(n int) string {
		var b []string
		for i := 0; i < n; i++ {
			b = append(b, "A"+string(rune('a'+i)))
		}
		return "[" + strings.Join(b, ", ") + "]"
	}
	for name, c := range map[string]struct{ block, why string }{
		"empty block":        {"review: {}\n", "names no setting"},
		"unknown key":        {"review: { required: true, surprise: 1 }\n", `no field "surprise"`},
		"required not bool":  {"review: { required: [1] }\n", ""},
		"nine reviewers":     {"review: { default_reviewers: " + names(9) + " }\n", "at most 8"},
		"thirteen in pool":   {"review: { reviewer_pool: " + names(13) + " }\n", "at most 12"},
		"empty name":         {"review: { default_reviewers: ['  '] }\n", "a name is empty"},
		"name twice":         {"review: { reviewer_pool: [QA, qa] }\n", "listed twice"},
		"name with newline":  {"review: { default_reviewers: [\"a\\nb\"] }\n", "line break"},
		"reviewers not list": {"review: { default_reviewers: QA }\n", ""},
	} {
		_, err := Parse("x", []byte(reviewHead+c.block))
		require.Error(t, err, name)
		assert.Contains(t, err.Error(), c.why, name)
	}
	ok := "review: { default_reviewers: " + names(8) + ", reviewer_pool: " + names(12) + " }\n"
	_, err := Parse("x", []byte(reviewHead+ok))
	assert.NoError(t, err, "eight and twelve are the limits")
}

func TestReviewNamesMustBeMembersOfTheTeam(t *testing.T) {
	p, err := Parse("x", []byte(reviewHead+"review: { default_reviewers: [Security], reviewer_pool: [qa] }\n"))
	require.NoError(t, err)
	assert.NoError(t, p.Review.CheckReviewMembers([]string{"Orchestrator", "SECURITY", "QA"}), "compared without regard to case")
	err = p.Review.CheckReviewMembers([]string{"Orchestrator", "QA"})
	require.Error(t, err)
	assert.Contains(t, err.Error(), `review.default_reviewers names "Security", who is not a member`)
	var none *Review
	assert.NoError(t, none.CheckReviewMembers(nil), "no block, nothing to check")
}
