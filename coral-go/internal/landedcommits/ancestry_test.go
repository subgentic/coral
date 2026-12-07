package landedcommits

import (
	"context"
	"fmt"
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
	assert.ErrorIs(t, err, ErrChecking, "no time: it is being read in the background, not failed")
	tag, err := a.ReleaseOf(ctx, root, head)
	assert.Empty(t, tag)
	assert.ErrorIs(t, err, ErrChecking)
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

// patchRepo has a main with one commit and a side branch of two commits made from it; side is returned with its tip.
func patchRepo(t *testing.T) (root, tip, first string) {
	t.Helper()
	root = newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "base.txt")
	git(t, root, "x", "2026-10-21T00:00:00Z", "checkout", "-q", "-b", "side")
	commit(t, root, "a", "2026-10-21T10:00:00Z", "s1.txt")
	first = gitOut(t, root, "rev-parse", "HEAD")
	commit(t, root, "a", "2026-10-21T11:00:00Z", "s2.txt")
	tip = gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-21T12:00:00Z", "checkout", "-q", "main")
	commit(t, root, "a", "2026-10-21T13:00:00Z", "other.txt") // main moved on meanwhile
	return root, tip, first
}

func TestLandedAsAnAncestorIsItsOwnCommit(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
	head := gitOut(t, root, "rev-parse", "HEAD")
	var a Ancestry
	state, as, err := a.LandedAs(context.Background(), root, "refs/heads/main", head)
	require.NoError(t, err)
	assert.Equal(t, Yes, state)
	assert.Equal(t, head, as)
}

func TestLandedAsACherryPickedHeadIsLandedAsTheNewCommit(t *testing.T) {
	root, tip, first := patchRepo(t)
	git(t, root, "x", "2026-10-22T00:00:00Z", "cherry-pick", first, tip)
	landed := gitOut(t, root, "rev-parse", "HEAD")
	require.NotEqual(t, tip, landed)
	var a Ancestry
	state, as, err := a.LandedAs(context.Background(), root, "refs/heads/main", tip)
	require.NoError(t, err)
	assert.Equal(t, Yes, state, "the same change under other commits is landed")
	assert.Equal(t, landed, as, "and the commit it landed as is named")
}

func TestLandedAsARebasedHeadIsLanded(t *testing.T) {
	root, tip, _ := patchRepo(t)
	git(t, root, "x", "2026-10-22T00:00:00Z", "checkout", "-q", "-b", "rebased", tip)
	git(t, root, "x", "2026-10-22T01:00:00Z", "rebase", "-q", "main")
	rebased := gitOut(t, root, "rev-parse", "HEAD")
	require.NotEqual(t, tip, rebased)
	git(t, root, "x", "2026-10-22T02:00:00Z", "checkout", "-q", "main")
	git(t, root, "x", "2026-10-22T03:00:00Z", "merge", "-q", "--ff-only", "rebased")
	var a Ancestry
	state, as, err := a.LandedAs(context.Background(), root, "refs/heads/main", tip)
	require.NoError(t, err)
	assert.Equal(t, Yes, state)
	assert.Equal(t, rebased, as)
}

func TestLandedAsASquashMergeOrHalfTheCommitsIsNotLanded(t *testing.T) {
	root, tip, first := patchRepo(t)
	var a Ancestry
	ctx := context.Background()
	git(t, root, "x", "2026-10-22T00:00:00Z", "cherry-pick", first) // only the first of two commits
	state, as, err := a.LandedAs(ctx, root, "refs/heads/main", tip)
	require.NoError(t, err)
	assert.Equal(t, No, state, "half of the work on the branch is not landed")
	assert.Empty(t, as)

	root2, tip2, _ := patchRepo(t)
	git(t, root2, "x", "2026-10-22T00:00:00Z", "merge", "--squash", "-q", "side")
	git(t, root2, "x", "2026-10-22T01:00:00Z", "commit", "-q", "-m", "squash")
	state, _, err = a.LandedAs(ctx, root2, "refs/heads/main", tip2)
	require.NoError(t, err)
	assert.Equal(t, No, state, "a squash of several commits is one different patch: not recognised, and says no rather than guess")
}

func TestLandedAsPatchIdentityKeepsUnknownUnknownAndIsCached(t *testing.T) {
	root, tip, first := patchRepo(t)
	git(t, root, "x", "2026-10-22T00:00:00Z", "cherry-pick", first, tip)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var a Ancestry
	state, _, err := a.LandedAs(ctx, root, "refs/heads/main", tip)
	assert.Equal(t, Unknown, state, "no time to read: unknown, not no")
	assert.Error(t, err)

	now := time.Now()
	b := Ancestry{now: func() time.Time { return now }}
	state, as, _ := b.LandedAs(context.Background(), root, "refs/heads/main", tip)
	require.Equal(t, Yes, state)
	now = now.Add(48 * time.Hour)
	state2, as2, _ := b.LandedAs(ctx, root, "refs/heads/main", tip) // a dead context: a cached yes still answers
	assert.Equal(t, Yes, state2)
	assert.Equal(t, as, as2)
}

// Task #24671: landed changes flipped to Unknown between two refreshes because a read that ran out of time overwrote the answer it had. A re-ask that times out says what was last known.
func TestAncestryKeepsTheLastAnswerWhenARereadRunsOutOfTime(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
	git(t, root, "x", "2026-10-20T11:00:00Z", "tag", "v2.1.10")
	commit(t, root, "a", "2026-10-21T10:00:00Z", "b.txt")
	head := gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-21T00:00:00Z", "checkout", "-q", "-b", "side")
	commit(t, root, "a", "2026-10-21T12:00:00Z", "c.txt")
	side := gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-21T13:00:00Z", "checkout", "-q", "main")
	now := time.Now()
	a := Ancestry{now: func() time.Time { return now }}
	ctx := context.Background()
	st, _ := a.Landed(ctx, root, "refs/heads/main", side)
	require.Equal(t, No, st)
	tag, err := a.ReleaseOf(ctx, root, head)
	require.NoError(t, err)
	require.Equal(t, "", tag)

	now = now.Add(time.Hour) // every ttl has passed
	dead, cancel := context.WithCancel(ctx)
	cancel()
	st, _, err = a.LandedAs(dead, root, "refs/heads/main", side)
	assert.Equal(t, No, st, "out of time: the last answer, not Unknown")
	assert.NoError(t, err)
	tag, err = a.ReleaseOf(dead, root, head)
	assert.NoError(t, err)
	assert.Equal(t, "", tag)

	// a sha never asked before still comes back Unknown when there is no time
	st, _, err = a.LandedAs(dead, root, "refs/heads/main", gitOut(t, root, "rev-parse", "v2.1.10"))
	assert.Equal(t, Unknown, st)
	assert.Error(t, err)
}

// Task #24671: the commits after the newest tag are listed once, for every row of a request.
func TestUnreleasedIsTheCommitsAfterTheNewestTag(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-10-20T10:00:00Z", "a.txt")
	tagged := gitOut(t, root, "rev-parse", "HEAD")
	git(t, root, "x", "2026-10-20T11:00:00Z", "tag", "v2.1.10")
	commit(t, root, "a", "2026-10-21T10:00:00Z", "b.txt")
	waiting := gitOut(t, root, "rev-parse", "HEAD")
	var a Ancestry
	set, ok := a.Unreleased(context.Background(), root, "refs/heads/main")
	require.True(t, ok)
	assert.True(t, set[waiting])
	assert.False(t, set[tagged], "a commit a tag holds is not waiting")

	// a newest tag on another line is not the branch's: no list is better than a wrong one
	git(t, root, "x", "2026-10-22T00:00:00Z", "checkout", "-q", "-b", "hotfix", tagged)
	commit(t, root, "a", "2026-10-22T10:00:00Z", "h.txt")
	git(t, root, "x", "2026-10-22T11:00:00Z", "tag", "v2.1.11")
	git(t, root, "x", "2026-10-22T12:00:00Z", "checkout", "-q", "main")
	var b Ancestry
	_, ok = b.Unreleased(context.Background(), root, "refs/heads/main")
	assert.False(t, ok)
}

// #24759 (the Operator's live Queue): a page of approved changes that were rebased before they landed (the team's own rule for approved heads) is not ancestors of main, so each row took the patch search,
// which read the same four hundred patches again, and after the first few rows the request's four seconds were gone: every later row said "could not be read in time". Thirty rows now share one read of the
// branch's patches, and each answers Yes (with the commit that holds the change) or No inside one short request.
func TestManyRebasedAndUnlandedRowsAreAnsweredFromOneReadOfThePatches(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-12-01T00:00:00Z", "base.txt")
	base := gitOut(t, root, "rev-parse", "HEAD")
	type row struct {
		sha string
		yes bool
	}
	var rows []row
	for i := 0; i < 35; i++ {
		name := fmt.Sprintf("w%02d", i)
		date := fmt.Sprintf("2026-12-02T%02d:00:00Z", i%24)
		git(t, root, "x", date, "checkout", "-q", "-b", name, base)
		commit(t, root, "a", date, name+"_a.txt")
		commit(t, root, "a", date, name+"_b.txt")
		tip := gitOut(t, root, "rev-parse", "HEAD")
		git(t, root, "x", date, "checkout", "-q", "main")
		yes := i < 30 // the last five never land
		if yes {
			git(t, root, "x", "2026-12-03T00:00:00Z", "cherry-pick", name+"~1", tip) // the rebased copy: a new commit with the same patch
		}
		rows = append(rows, row{tip, yes})
	}

	var a Ancestry
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second) // one request's budget, shared by every row (generous: what is asserted is the number of reads, not the clock)
	defer cancel()
	for i, r := range rows {
		state, as, err := a.LandedAs(ctx, root, "refs/heads/main", r.sha)
		require.NoError(t, err, "row %d", i)
		if r.yes {
			assert.Equal(t, Yes, state, "row %d", i)
			assert.NotEmpty(t, as, "row %d: the commit that holds the change is named", i)
			assert.NotEqual(t, r.sha, as, "row %d: it is the rebased copy", i)
		} else {
			assert.Equal(t, No, state, "row %d", i)
		}
	}
	assert.EqualValues(t, 1, a.idxBuilds.Load(), "the branch's patches are read once for all thirty-five rows")
}

func TestReleaseTimeIsTheTagCommitsDateAndOnlyOfAReleaseTag(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-12-01T10:00:00Z", "a.txt")
	git(t, root, "x", "2026-12-01T10:00:00Z", "tag", "v2.1.29")
	git(t, root, "x", "2026-12-01T10:00:00Z", "tag", "v2.1.30-dev")
	got, err := ReleaseTime(context.Background(), root, "v2.1.29")
	require.NoError(t, err)
	assert.True(t, got.Equal(time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)), got.String())
	_, err = ReleaseTime(context.Background(), root, "v2.1.30-dev")
	assert.Error(t, err, "a prerelease tag is not a release")
	_, err = ReleaseTime(context.Background(), root, "v9.9.9")
	assert.Error(t, err)
	_, err = ReleaseTime(context.Background(), root, "--upload-pack=x")
	assert.Error(t, err)
}

// Task #24937: a read that ran out of time is not an answer. The Operator's Merges view showed 165 rows "Unknown: the repository could not be read in time; try again" and trying again changed nothing, because the
// timeout was remembered for five seconds like a real answer.
func TestATimeoutIsNotRememberedAsAnAnswer(t *testing.T) {
	root, tip, _ := patchRepo(t)
	dead, cancel := context.WithCancel(context.Background())
	cancel()
	var a Ancestry
	st, _, _ := a.LandedAs(dead, root, "refs/heads/main", tip)
	require.Equal(t, Unknown, st)
	tag, _ := a.ReleaseOf(dead, root, tip)
	require.Empty(t, tag)
	st, _, err := a.LandedAs(context.Background(), root, "refs/heads/main", tip) // try again, with time
	assert.NoError(t, err, "the second ask reads the repository, it does not repeat the first one's timeout")
	assert.Equal(t, No, st)
	_, err = a.ReleaseOf(context.Background(), root, tip)
	assert.NoError(t, err)
}

// 200 approved changes, half of them landed and half not, asked with no time at all: every row says it is being checked (never "try again"), the background pass places them all, and the next ask answers every one.
func TestRowsWithNoTimeAreFilledInInTheBackgroundAndPlacedByTheNextAsk(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-12-01T00:00:00Z", "base.txt")
	base := gitOut(t, root, "rev-parse", "HEAD")
	var shas []string
	landed := map[string]bool{}
	for i := 0; i < 200; i++ {
		name := fmt.Sprintf("w%03d", i)
		git(t, root, "x", "2026-12-02T00:00:00Z", "checkout", "-q", "-b", name, base)
		commit(t, root, "a", "2026-12-02T00:00:00Z", name+".txt")
		sha := gitOut(t, root, "rev-parse", "HEAD")
		git(t, root, "x", "2026-12-02T00:00:00Z", "checkout", "-q", "main")
		if i%2 == 0 {
			git(t, root, "x", "2026-12-03T00:00:00Z", "merge", "-q", "--no-ff", "-m", "merge "+name, name)
			landed[sha] = true
		}
		shas = append(shas, sha)
	}
	var a Ancestry
	dead, cancel := context.WithCancel(context.Background())
	cancel()
	for _, s := range shas {
		st, _, err := a.LandedAs(dead, root, "refs/heads/main", s)
		assert.Equal(t, Unknown, st)
		assert.ErrorIs(t, err, ErrChecking)
	}
	require.Eventually(t, func() bool { return a.Pending() == 0 }, 90*time.Second, 50*time.Millisecond, "the background pass finishes")
	for _, s := range shas {
		st, _, err := a.LandedAs(context.Background(), root, "refs/heads/main", s)
		require.NoError(t, err)
		if landed[s] {
			assert.Equal(t, Yes, st)
		} else {
			assert.Equal(t, No, st)
		}
	}
}

// The landed ones are told apart from one read of the branch's commits, not one git call each.
func TestLandedRowsShareOneReadOfTheBranchsCommits(t *testing.T) {
	root := newRepo(t, "main")
	var shas []string
	for i := 0; i < 60; i++ {
		commit(t, root, "a", "2026-12-02T00:00:00Z", fmt.Sprintf("f%02d.txt", i))
		shas = append(shas, gitOut(t, root, "rev-parse", "HEAD"))
	}
	var a Ancestry
	for _, s := range shas {
		st, as, err := a.LandedAs(context.Background(), root, "refs/heads/main", s)
		require.NoError(t, err)
		assert.Equal(t, Yes, st)
		assert.Equal(t, s, as)
	}
	assert.EqualValues(t, 1, a.ancBuilds.Load(), "the branch's commits are listed once for sixty rows")
}

// Task #24937: the branch's ref is asked once per TTL, not once per row and stage; a dead request still gets the kept ref.
func TestBranchRefIsKeptForTheTTL(t *testing.T) {
	root := newRepo(t, "main")
	commit(t, root, "a", "2026-12-01T00:00:00Z", "a.txt")
	var a Ancestry
	ref := a.BranchRef(context.Background(), root, "main")
	require.NotEmpty(t, ref)
	dead, cancel := context.WithCancel(context.Background())
	cancel()
	assert.Equal(t, ref, a.BranchRef(dead, root, "main"), "answered from the kept ref, no git call")
	var b Ancestry
	b.BranchRef(dead, root, "main")
	assert.Empty(t, b.refs, "an answer given with no time left is not remembered")
}
