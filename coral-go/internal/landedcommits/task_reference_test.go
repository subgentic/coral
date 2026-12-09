package landedcommits

import (
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/gitutil"
	"strings"
	"testing"
)

func TestTaskCommitMatchesExactSubjectOrScopedTrailer(t *testing.T) {
	for _, tc := range []struct {
		name, message string
		found         bool
	}{
		{"subject", "Fix toolbar (#42)", true},
		{"trailer", "Fix toolbar\n\nCoral-Task: team#42", true},
		{"mention", "Build on top of #42", false},
		{"revert", "Revert \"Fix toolbar (#42)\"", false},
		{"non trailing", "Fix (#42) follow-up", false},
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

// Unrelated substring matches must never hide the real commit behind a limit.
func TestTaskCommitSearchesPastFiftySubstringMentions(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
	git(t, root, "a", "2026-10-20T10:00:00Z", "commit", "--amend", "-q", "-m", "Fix toolbar (#42)")
	want, err := gitutil.Command(t.Context(), root, "rev-parse", "HEAD").Output()
	require.NoError(t, err)
	for i := 0; i < 51; i++ {
		git(t, root, "a", "2026-10-20T10:00:00Z", "commit", "--allow-empty", "-q", "-m", "Discuss #420 and on top of #42")
	}
	var a Ancestry
	got, err := a.TaskCommit(t.Context(), root, "refs/heads/main", "team", 42)
	require.NoError(t, err)
	assert.Equal(t, strings.TrimSpace(string(want)), got)
}
