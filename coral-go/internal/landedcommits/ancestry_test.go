package landedcommits

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/gitutil"
)

func TestAncestryAnswersYesNoAndUnknown(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
	out := gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-21T00:00:00Z", "checkout", "-q", "-b", "side")
	commit(t, root, "a", "2026-10-21T10:00:00Z", "b.txt")
	side := gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-21T11:00:00Z", "checkout", "-q", "main")

	var a Ancestry
	ctx := context.Background()
	state, err := a.Landed(ctx, root, "refs/heads/main", out)
	require.NoError(t, err)
	assert.Equal(t, Yes, state)
	state, err = a.Landed(ctx, root, "refs/heads/main", side)
	require.NoError(t, err)
	assert.Equal(t, No, state)
	state, err = a.Landed(ctx, root, "refs/heads/main", "0123456789abcdef0123456789abcdef01234567")
	assert.Equal(t, Unknown, state)
	assert.ErrorIs(t, err, ErrNoCommit)
	state, err = a.Landed(ctx, root, "refs/heads/main", "")
	assert.Equal(t, Unknown, state)
	assert.Error(t, err)
	state, err = a.Landed(ctx, root, "refs/heads/main", "--upload-pack=x")
	assert.Equal(t, Unknown, state, "a name that is not a hex commit never reaches git")
	assert.Error(t, err)
}

func TestAncestryNoIsRereadAfterItsTTLAndYesIsKept(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
	git(t, root, "x", "2026-10-21T00:00:00Z", "checkout", "-q", "-b", "side")
	commit(t, root, "a", "2026-10-21T10:00:00Z", "b.txt")
	side := gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-21T11:00:00Z", "checkout", "-q", "main")
	now := time.Now()
	a := Ancestry{now: func() time.Time { return now }}
	ctx := context.Background()
	state, _ := a.Landed(ctx, root, "refs/heads/main", side)
	require.Equal(t, No, state)
	git(t, root, "x", "2026-10-22T00:00:00Z", "merge", "-q", "--ff-only", "side") // the branch moves: it lands
	state, _ = a.Landed(ctx, root, "refs/heads/main", side)
	assert.Equal(t, No, state, "a no is reused inside its TTL")
	now = now.Add(AncestryTTL + time.Second)
	state, _ = a.Landed(ctx, root, "refs/heads/main", side)
	assert.Equal(t, Yes, state, "and read again after it")
	now = now.Add(24 * time.Hour)
	state, _ = a.Landed(ctx, root, "refs/heads/main", side)
	assert.Equal(t, Yes, state, "a yes does not expire")
}

func TestAncestryTimesOutAsUnknownNeverNo(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
	head := gitOut(t, root, "rev-parse", "HEAD")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var a Ancestry
	state, err := a.Landed(ctx, root, "refs/heads/main", head)
	assert.Equal(t, Unknown, state)
	assert.ErrorContains(t, err, "in time")
	tag, err := a.ReleaseOf(ctx, root, head)
	assert.Empty(t, tag)
	assert.ErrorContains(t, err, "in time")
}

func TestReleaseOfIsTheFirstProductionTagAndNextVersionRaisesThePatch(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
	first := gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-20T11:00:00Z", "tag", "v2.1.9-dev")
	git(t, root, "x", "2026-10-20T11:00:00Z", "tag", "v2.1.10")
	commit(t, root, "a", "2026-10-21T10:00:00Z", "b.txt")
	second := gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-21T11:00:00Z", "tag", "v2.1.11")
	commit(t, root, "a", "2026-10-22T10:00:00Z", "c.txt")
	third := gitOut(t, root, "rev-parse", "HEAD")
	var a Ancestry
	ctx := context.Background()
	tag, err := a.ReleaseOf(ctx, root, first)
	require.NoError(t, err)
	assert.Equal(t, "v2.1.10", tag, "a prerelease tag is not a release; the first containing tag in version order")
	tag, _ = a.ReleaseOf(ctx, root, second)
	assert.Equal(t, "v2.1.11", tag)
	tag, _ = a.ReleaseOf(ctx, root, third)
	assert.Equal(t, "", tag, "in no tag yet")
	latest, err := LatestRelease(ctx, root)
	require.NoError(t, err)
	assert.Equal(t, "v2.1.11", latest, "version order, so v2.1.11 is above v2.1.9 and v2.1.10")
	assert.Equal(t, "v2.1.12", NextVersion(latest))
	assert.Equal(t, "", NextVersion("v2.1.9-dev"))
	assert.Equal(t, "", NextVersion(""))
}

func gitOut(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := gitutilOutput(dir, args...)
	require.NoError(t, err)
	return out
}

func gitutilOutput(dir string, args ...string) (string, error) {
	out, err := gitutil.Command(context.Background(), dir, args...).Output()
	return strings.TrimSpace(string(out)), err
}
