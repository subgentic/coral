package branches

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24460: the Branches heading read "Counted against --end-of-optionsorigin/main": rev-parse --abbrev-ref echoes --end-of-options as a line before its answer.
func TestTheBaseOfARepoWithARemoteReadsOriginMainAndNothingElse(t *testing.T) {
	remote := t.TempDir()
	runGit(t, remote, "init", "-q", "--bare", "-b", "main")
	work := t.TempDir()
	runGit(t, work, "init", "-q", "-b", "main")
	require.NoError(t, os.WriteFile(filepath.Join(work, "a.txt"), []byte("a\n"), 0o644))
	runGit(t, work, "add", "a.txt")
	runGit(t, work, "commit", "-q", "-m", "base")
	runGit(t, work, "remote", "add", "origin", remote)
	runGit(t, work, "push", "-q", "origin", "main")
	runGit(t, work, "remote", "set-head", "origin", "main") // refs/remotes/origin/HEAD: the path that asks rev-parse --abbrev-ref

	name, sha := New().base(context.Background(), work)
	assert.Equal(t, "origin/main", name)
	assert.Equal(t, runGit(t, work, "rev-parse", "HEAD"), sha)
}

func TestAnAnswerWithTheMarkerEchoedKeepsOnlyTheAnswer(t *testing.T) {
	assert.Equal(t, "origin/main", lastLine([]byte("--end-of-options\norigin/main\n")))
	assert.Equal(t, "origin/main", lastLine([]byte("origin/main\n")))
	assert.Equal(t, "", lastLine(nil))
}

func TestARefThatIsNotARefsNameIsNeverPassedToGit(t *testing.T) {
	c := New()
	called := false
	c.run = func(context.Context, string, ...string) ([]byte, error) { called = true; return []byte("x"), nil }
	for _, ref := range []string{"-x", "--output=/tmp/x", "origin/main", ""} {
		assert.Equal(t, "", c.shortName(context.Background(), t.TempDir(), ref), ref)
	}
	assert.False(t, called)
	// and a marker that git echoes with nothing after it is no name
	c.run = func(context.Context, string, ...string) ([]byte, error) { return []byte("--end-of-options\n"), nil }
	assert.Equal(t, "", c.shortName(context.Background(), t.TempDir(), "refs/remotes/origin/HEAD"))
}
