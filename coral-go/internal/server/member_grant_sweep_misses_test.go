package server

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28206: one failed read of the grant table (a busy database) ended every open stream of every Hub person, the owner's included, so a test whose tunnel request was in flight at that sweep
// failed with "stream rejected: upstream_error". Security's terms: only a read ERROR is forgiven, for memberGrantSweepMisses sweeps in a row; a read that finds the grant ended ends the stream at
// once; a good read resets the count; a new request on a read error is refused as before. The sweeps here are called one by one: no ticker, no waits.

// failGrantReads makes every grant read fail while *on is true.
func failGrantReads(t *testing.T, on *atomic.Bool) {
	was := readMemberGrants
	readMemberGrants = func(s *board.Store, ctx context.Context, link, user string, now time.Time) ([]board.MemberGrant, bool, error) {
		if on.Load() {
			return nil, false, errors.New("database is locked")
		}
		return was(s, ctx, link, user, now)
	}
	t.Cleanup(func() { readMemberGrants = was })
}

// sweepRig is a granted person's open stream and a sweeper, with the grant reads switchable to failing.
type sweepRig struct {
	bs    *board.Store
	cp    *guardCap
	g     *board.MemberGrant
	ended *atomic.Int32
	fail  *atomic.Bool
	sw    grantSweeper
}

func newSweepRig(t *testing.T) *sweepRig {
	board.AllowMemberGatesForTest(t)
	bs := guardStore(t)
	cp := &guardCap{}
	cp.set(tunnel.TierLaunch)
	g, err := bs.CreateMemberGrant(context.Background(), guardGrant(guardUser, board.MemberLevelFull))
	require.NoError(t, err)
	r := &sweepRig{bs: bs, cp: cp, g: g, ended: &atomic.Int32{}, fail: &atomic.Bool{}}
	t.Cleanup(tunnel.RegisterOpenStream(guardLink, guardUser, tunnel.TierLaunch, "GET", "/api/sessions/live/a/terminal", func() { r.ended.Add(1) }))
	failGrantReads(t, r.fail)
	return r
}

func (r *sweepRig) sweep() int { return r.sw.sweep(context.Background(), r.bs, r.cp.get, time.Now()) }

func TestAFailedGrantReadKeepsTheOpenStreamsUntilTheThirdSweepInARow(t *testing.T) {
	r := newSweepRig(t)
	r.fail.Store(true)
	for i := 1; i < memberGrantSweepMisses; i++ {
		assert.Zero(t, r.sweep(), "failed read %d of %d: nothing ended", i, memberGrantSweepMisses)
		assert.Zero(t, r.ended.Load(), "failed read %d: the stream is still open", i)
	}
	assert.Equal(t, 1, r.sweep(), "failed read %d in a row: the sweeper fails closed", memberGrantSweepMisses)
	assert.EqualValues(t, 1, r.ended.Load())
}

func TestAReadThatFindsTheGrantEndedEndsTheStreamAtOnce(t *testing.T) {
	r := newSweepRig(t)
	r.fail.Store(true)
	assert.Zero(t, r.sweep(), "a failed read first: the count is at one")
	r.fail.Store(false)
	_, err := r.bs.RevokeMemberGrant(context.Background(), r.g.GrantID, time.Now())
	require.NoError(t, err)
	assert.Equal(t, 1, r.sweep(), "the table is read and the grant is gone: ended on this sweep, no grace")
	assert.EqualValues(t, 1, r.ended.Load())
}

func TestAGoodGrantReadResetsTheFailedSweepCount(t *testing.T) {
	r := newSweepRig(t)
	for round := 0; round < 3; round++ {
		r.fail.Store(true)
		for i := 1; i < memberGrantSweepMisses; i++ {
			assert.Zero(t, r.sweep(), "round %d, failed read %d", round, i)
		}
		r.fail.Store(false)
		assert.Zero(t, r.sweep(), "round %d: a good read, the grant is live", round)
	}
	assert.Zero(t, r.ended.Load(), "never %d failed reads in a row: the stream stayed open", memberGrantSweepMisses)
	r.fail.Store(true)
	for i := 1; i < memberGrantSweepMisses; i++ {
		r.sweep()
	}
	assert.Equal(t, 1, r.sweep(), "and %d in a row still fail closed", memberGrantSweepMisses)
}

func TestTheSweeperStaysClosedWhileTheGrantTableCannotBeRead(t *testing.T) {
	r := newSweepRig(t)
	r.fail.Store(true)
	for i := 0; i < memberGrantSweepMisses; i++ {
		r.sweep()
	}
	require.EqualValues(t, 1, r.ended.Load())
	ended := &atomic.Int32{}
	t.Cleanup(tunnel.RegisterOpenStream(guardLink, guardUser, tunnel.TierLaunch, "GET", "/api/sessions/live/b/terminal", func() { ended.Add(1) }))
	r.sweep() // the first stream is still registered (its end only counts here), so this sweep ends it again with the new one
	assert.EqualValues(t, 1, ended.Load(), "past the bound, a stream found on the next sweep that cannot read is ended on that sweep")
}

func TestANewRequestIsStillRefusedWhenTheGrantTableCannotBeRead(t *testing.T) {
	r := newSweepRig(t)
	r.fail.Store(true)
	ok, code := memberGrantAllows(context.Background(), r.bs, r.cp.get, cloud.Via{LinkID: guardLink, HubUser: guardUser}, tunnel.TierView, time.Now(), nil)
	assert.False(t, ok, "fail closed for a request")
	assert.Equal(t, memberGrantEndedCode, code)
	ok, _ = memberGrantAllows(context.Background(), r.bs, r.cp.get, cloud.Via{LinkID: guardLink, HubUser: "hub-user-zzzz9999"}, tunnel.TierView, time.Now(), nil)
	assert.False(t, ok, "a person with no grant rows is refused too while the table cannot be read, as before")
}
