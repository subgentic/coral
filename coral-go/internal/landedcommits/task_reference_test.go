package landedcommits

import (
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"testing"
)

func TestTaskCommitMatchesExactSubjectOrScopedTrailer(t *testing.T) {
	for _, tc := range []struct {
		name, message string
		found         bool
	}{
		{"subject", "Fix toolbar (#42)", true},
		{"trailer", "Fix toolbar\n\nCoral-Task: team#42", true},
		{"prefix", "Fix toolbar (#420)", false},
		{"body", "Fix toolbar\n\nSee #42 for discussion", false},
		{"other team", "Fix toolbar\n\nCoral-Task: other#42", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := newRepo(t, "main")
			commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
			git(t, root, "a", "2026-10-20T10:00:00Z", "commit", "--amend", "-q", "-m", tc.message)
			var a Ancestry
			sha, err := a.TaskCommit(t.Context(), root, "refs/heads/main", "team", 42)
			require.NoError(t, err)
			assert.Equal(t, tc.found, sha != "")
		})
	}
}
