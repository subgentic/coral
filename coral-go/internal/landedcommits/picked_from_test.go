package landedcommits

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/gitutil"
)

func head(t *testing.T, root string) string {
	t.Helper()
	out, err := gitutil.Command(t.Context(), root, "rev-parse", "HEAD").Output()
	require.NoError(t, err)
	return strings.TrimSpace(string(out))
}

// Task #26084: a release holds a change as a "git cherry-pick -x" whose patch differs from the approved commit (a conflict was resolved), so neither ancestry nor the patch match sees it. The trailer
// "(cherry picked from commit <sha>)" names the original, and that is a release holding the task's change.
func TestACherryPickWithAResolvedConflictCountsAsHoldingTheOriginal(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "base.txt")
	git(t, root, "a", "2026-10-20T10:01:00Z", "checkout", "-q", "-b", "work")
	commit(t, root, "a", "2026-10-20T11:00:00Z", "feature.txt")
	orig := head(t, root)
	git(t, root, "a", "2026-10-20T12:00:00Z", "checkout", "-q", "main")
	git(t, root, "a", "2026-10-20T12:01:00Z", "cherry-pick", "-x", orig)
	// The pick as released: the resolved change differs from the original (an extra line), so its patch id is not the original's.
	require.NoError(t, os.WriteFile(filepath.Join(root, "feature.txt"), []byte("feature.txt2026-10-20T11:00:00Z\nresolved\n"), 0o644))
	git(t, root, "a", "2026-10-20T12:02:00Z", "commit", "-a", "--amend", "-q", "--no-edit")

	var a Ancestry
	state, _, err := a.LandedAs(t.Context(), root, "refs/heads/main", orig)
	require.NoError(t, err)
	assert.Equal(t, No, state, "ancestry and the patch match both miss it: that is the bug's setting")

	sha, err := a.PickedFrom(t.Context(), root, "refs/heads/main", []string{orig})
	require.NoError(t, err)
	assert.Equal(t, head(t, root), sha, "the trailer names the original")

	other, err := a.PickedFrom(t.Context(), root, "refs/heads/main", []string{strings.Repeat("a", 40)})
	require.NoError(t, err)
	assert.Empty(t, other, "a commit nobody picked")
}

func TestAMentionOfACommitIsNotAPick(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "base.txt")
	orig := head(t, root)
	git(t, root, "a", "2026-10-20T10:05:00Z", "commit", "--allow-empty", "-q", "-m", "Look at "+orig+"\n\ncherry picked from commit "+orig+" is how it is written")
	var a Ancestry
	sha, err := a.PickedFrom(t.Context(), root, "refs/heads/main", []string{orig})
	require.NoError(t, err)
	assert.Empty(t, sha, "only the exact trailer line counts")
}
