package live

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #28684 (Hub #368257): a confirm says "this link is live now". One made before a pause, a stop or a new approval is stale, and sending or retrying it late could reopen a pause the Hub has since recorded.

func confirmQueued(p *Pusher) bool {
	for _, o := range p.out {
		if o.path == PathConfirm {
			return true
		}
	}
	return false
}

// The confirm cannot get through (a timeout, no tunnel); the Hub's answer to a frame is pause; the confirm is dropped, and is not sent when the tunnel is back.
func TestAConfirmRetryingAfterATimeoutIsDroppedWhenAFrameIsAnsweredPause(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	h.reply = func(path string, n int) ([]byte, error) {
		switch path {
		case PathConfirm:
			return nil, errors.New("timeout")
		case PathFrame:
			return []byte(`{"pause":true}`), nil
		}
		return []byte(`{"ok":true}`), nil
	}
	goLive(t, m)
	step(p, clk, 40)
	l, _ := m.Get("L1")
	require.Equal(t, StatePaused, l.State)
	require.Equal(t, ReasonHub, l.PausedReason)
	require.False(t, confirmQueued(p), "no confirm is held after the Hub paused the link")

	h.reply = nil // the tunnel is back
	before := len(h.only(PathConfirm))
	step(p, clk, 120)
	require.Len(t, h.only(PathConfirm), before, "no confirm went out after the pause")
}

func TestAConfirmQueuedWhenTheHubStopsTheLinkIsDropped(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	h.reply = func(path string, n int) ([]byte, error) {
		switch path {
		case PathConfirm:
			return nil, errNoTunnel
		case PathFrame:
			return []byte(`{"stop":true}`), nil
		}
		return []byte(`{"ok":true}`), nil
	}
	goLive(t, m)
	step(p, clk, 40)
	l, _ := m.Get("L1")
	require.Equal(t, StateStopped, l.State)
	require.False(t, confirmQueued(p))
	h.reply = nil
	n := len(h.only(PathConfirm))
	step(p, clk, 60)
	require.Len(t, h.only(PathConfirm), n)
}

// A confirm still queued when the state changed without the pusher being told (it asks the Manager before every send, and a retry is a send).
func TestAConfirmIsNotSentOrRetriedOnceTheLinkIsNoLongerLive(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	h.reply = func(path string, n int) ([]byte, error) { return nil, errNoTunnel }
	goLive(t, m)
	step(p, clk, 3)
	require.True(t, confirmQueued(p), "retrying")
	m.HubReply("L1", false, true, nil) // paused by the Hub, learned some other way
	h.reply = nil
	n := len(h.only(PathConfirm))
	step(p, clk, 60)
	require.Len(t, h.only(PathConfirm), n, "dropped, not sent")
	require.False(t, confirmQueued(p))

	// the same for a link that was stopped here
	p2, m2, h2, clk2, _ := pushFixture(t)
	h2.reply = func(path string, n int) ([]byte, error) { return nil, errNoTunnel }
	goLive(t, m2)
	step(p2, clk2, 3)
	_, err := m2.Stop("L1")
	require.NoError(t, err)
	h2.reply = nil
	n2 := len(h2.only(PathConfirm))
	step(p2, clk2, 5)
	require.Len(t, h2.only(PathConfirm), n2)
}

// A new approval makes the older confirm stale; ConfirmCurrent is what the pusher asks.
func TestAConfirmMadeUnderAnOlderApprovalIsNotCurrent(t *testing.T) {
	_, m, _, clk, _ := pushFixture(t)
	goLive(t, m)
	first := m.Drain()
	require.Len(t, first, 1)
	require.True(t, m.ConfirmCurrent(first[0].LinkID, first[0].Gen))
	require.NotZero(t, first[0].Gen)

	m.HubReply("L1", false, true, nil)
	require.False(t, m.ConfirmCurrent(first[0].LinkID, first[0].Gen), "paused")
	clk.add(2e9)
	p, err := m.Preview(context.Background(), "L1")
	require.NoError(t, err)
	_, err = m.Resume(context.Background(), "L1", p.Hash)
	require.NoError(t, err)
	second := m.Drain()
	require.Len(t, second, 1)
	require.True(t, second[0].Person)
	require.NotEqual(t, first[0].Gen, second[0].Gen, "a resume is a new approval")
	require.False(t, m.ConfirmCurrent(first[0].LinkID, first[0].Gen), "live again, but under another approval")
	require.True(t, m.ConfirmCurrent(second[0].LinkID, second[0].Gen))
	require.False(t, m.ConfirmCurrent("nope", second[0].Gen))
}

// A person's newer act is kept: the confirm of a re-confirm replaces the failing one and is sent once, and a resume after a Hub pause is sent.
func TestANewerHumanConfirmIsKeptAndSentOnce(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	h.reply = func(path string, n int) ([]byte, error) { return nil, errNoTunnel }
	goLive(t, m)
	step(p, clk, 3)
	_, err := m.Reconfirm("L1")
	require.NoError(t, err)
	h.reply = nil
	h.got = nil
	step(p, clk, 5)
	require.Len(t, h.only(PathConfirm), 1, "one confirm, the newer")

	// Hub pause, then a person's resume: its confirm is current and goes out
	h.reply = func(path string, n int) ([]byte, error) {
		if path == PathFrame {
			return []byte(`{"pause":true}`), nil
		}
		return []byte(`{"ok":true}`), nil
	}
	step(p, clk, 70)
	l, _ := m.Get("L1")
	require.Equal(t, StatePaused, l.State)
	h.got = nil
	pr, err := m.Preview(context.Background(), "L1")
	require.NoError(t, err)
	_, err = m.Resume(context.Background(), "L1", pr.Hash)
	require.NoError(t, err)
	step(p, clk, 3)
	require.Len(t, h.only(PathConfirm), 1, "the resume's confirm is not mistaken for a stale one")
}
