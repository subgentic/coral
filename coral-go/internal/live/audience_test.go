package live

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Live from the Hub, slice 3: an audience (named or public), the limits of a public link, one live link per agent and audience, renew, and the Hub's end.

func audMgr(t *testing.T) (*Manager, *Switches, *fakeClock) {
	t.Helper()
	hubLinkUp = true
	sw := &Switches{}
	clk := &fakeClock{t: time.Unix(1700000000, 0)}
	n := 0
	src := &mutSource{rows: []AgentRow{{Key: "backend", Generation: "s1@t1", Name: "Backend Dev", Role: "backend"}, {Key: "qa", Generation: "s2@t1", Name: "QA", Role: "qa"}}}
	m, err := NewManager(Config{Clock: clk, Store: &MemStore{}, LinkActive: linkActive, Source: func(string) LiveSource { return src }, Redactor: hubScan(),
		ChatAvailable: func(AgentRow) bool { return true },
		NewID:         func() string { n++; return fmt.Sprintf("L%d", n) },
		Switches:      func() Switches { return *sw }})
	require.NoError(t, err)
	return m, sw, clk
}

func hubN(n int) string { return fmt.Sprintf("11111111-2222-3333-4444-%012d", n) }

// scoped makes a one-agent draft with the given views and returns its id.
func scoped(t *testing.T, m *Manager, n int, agent string, v Views) string {
	t.Helper()
	l, err := m.CreateScoped(context.Background(), hubN(n), "team", "Operator", testVia, agent)
	require.NoError(t, err)
	v.AgentKey = agent
	_, err = m.SetViews(context.Background(), l.ID, v)
	require.NoError(t, err)
	return l.ID
}

func goNow(t *testing.T, m *Manager, id string) (Link, error) {
	t.Helper()
	p, err := m.Preview(context.Background(), id)
	require.NoError(t, err)
	return m.GoLive(context.Background(), id, p.Hash, true)
}

func pubViews(expS, delay int) Views {
	return Views{Audience: AudiencePublic, ExpiresInS: expS, DelayS: delay, PeriodDays: 7}
}

func TestAPublicLinkNeedsAnExpiryOfOneHourToThirtyDays(t *testing.T) {
	m, _, _ := audMgr(t)
	l, err := m.CreateScoped(context.Background(), hubN(1), "team", "Operator", testVia, "backend")
	require.NoError(t, err)
	for _, s := range []int{0, 59 * 60, 30*24*3600 + 1} {
		v := pubViews(s, 30)
		v.AgentKey = "backend"
		_, err := m.SetViews(context.Background(), l.ID, v)
		if s > 30*24*3600 {
			require.ErrorIs(t, err, ErrBadViews, "over 30 days is refused for every audience")
		} else {
			require.ErrorIs(t, err, ErrPublicExpiry, "%d s", s)
		}
	}
	for _, s := range []int{3600, 30 * 24 * 3600} {
		v := pubViews(s, 30)
		v.AgentKey = "backend"
		got, err := m.SetViews(context.Background(), l.ID, v)
		require.NoError(t, err, "%d s", s)
		assert.Equal(t, s, got.Views.ExpiresInS)
		assert.Equal(t, "custom", got.Views.ExpiresIn)
	}
}

func TestAPublicLinksDelayIsThirtyToNinetySeconds(t *testing.T) {
	m, _, _ := audMgr(t)
	l, err := m.CreateScoped(context.Background(), hubN(1), "team", "Operator", testVia, "backend")
	require.NoError(t, err)
	for _, d := range []int{0, 29, 91, -1} {
		v := pubViews(3600, d)
		v.AgentKey = "backend"
		_, err := m.SetViews(context.Background(), l.ID, v)
		require.ErrorIs(t, err, ErrPublicDelay, "delay %d", d)
	}
	for _, d := range []int{30, 60, 90} {
		v := pubViews(3600, d)
		v.AgentKey = "backend"
		_, err := m.SetViews(context.Background(), l.ID, v)
		require.NoError(t, err, "delay %d", d)
	}
}

func TestANamedLinkKeepsItsOwnRulesAndTheOldLabelsStillWork(t *testing.T) {
	m, _, _ := audMgr(t)
	id := scoped(t, m, 1, "backend", Views{ExpiresIn: "7d", DelayS: 0, PeriodDays: 7})
	l, err := m.Get(id)
	require.NoError(t, err)
	assert.Equal(t, AudienceNamed, l.Views.Audience)
	assert.Equal(t, 7*24*3600, l.Views.ExpiresInS)
	assert.Equal(t, "7d", l.Views.ExpiresIn)
	assert.Equal(t, 0, l.Views.DelayS, "a named link's delay 0 stays 0: no hold")
	_, err = m.SetViews(context.Background(), id, Views{AgentKey: "backend", Audience: "everyone", PeriodDays: 7})
	require.ErrorIs(t, err, ErrBadViews)
	_, err = m.SetViews(context.Background(), id, Views{AgentKey: "backend", ExpiresIn: "9d", PeriodDays: 7})
	require.ErrorIs(t, err, ErrBadViews)
	live, err := goNow(t, m, id)
	require.NoError(t, err)
	assert.Equal(t, live.ExpiresAt, time.Unix(1700000000, 0).Add(7*24*time.Hour))
}

func TestAPublicLinkGoesLiveOnlyWithTheSwitchOnAndTheWaitOver(t *testing.T) {
	m, sw, clk := audMgr(t)
	id := scoped(t, m, 1, "backend", pubViews(3600, 30))
	_, err := goNow(t, m, id)
	require.ErrorIs(t, err, ErrPublicOff, "the switch is off")
	sw.Public, sw.PublicHubOnAt = true, clk.t
	_, err = goNow(t, m, id)
	require.ErrorIs(t, err, ErrPublicWait, "a Hub switch-on waits 15 minutes")
	clk.add(PublicWait - time.Second)
	_, err = goNow(t, m, id)
	require.ErrorIs(t, err, ErrPublicWait)
	clk.add(time.Second)
	l, err := goNow(t, m, id)
	require.NoError(t, err)
	assert.Equal(t, AudiencePublic, l.Approved.Audience)
	require.NoError(t, m.CanPush(l.ID, hubN(1)))

	// every public push asks again: the switch turned off, or a newer Hub switch-on, stops the frames
	sw.Public = false
	require.ErrorIs(t, m.CanPush(l.ID, hubN(1)), ErrPublicOff)
	sw.Public, sw.PublicHubOnAt = true, clk.t
	require.ErrorIs(t, m.CanPush(l.ID, hubN(1)), ErrPublicWait)
	clk.add(PublicWait)
	require.NoError(t, m.CanPush(l.ID, hubN(1)))
}

func TestAPersonsSwitchOnHereHasNoWait(t *testing.T) {
	m, sw, _ := audMgr(t)
	sw.Public = true // no stored Hub-ON time
	id := scoped(t, m, 1, "backend", pubViews(3600, 30))
	_, err := goNow(t, m, id)
	require.NoError(t, err)
}

func TestOnlyOneLinkPerAgentAndAudienceIsLive(t *testing.T) {
	m, sw, _ := audMgr(t)
	sw.Public = true
	a := scoped(t, m, 1, "backend", Views{PeriodDays: 7})
	b := scoped(t, m, 2, "backend", Views{PeriodDays: 7})
	_, err := goNow(t, m, a)
	require.NoError(t, err)
	_, err = goNow(t, m, b)
	require.ErrorIs(t, err, ErrAlreadyLive, "a second named link of the same agent")
	other := scoped(t, m, 3, "qa", Views{PeriodDays: 7})
	_, err = goNow(t, m, other)
	require.NoError(t, err, "another agent is fine")
	pub := scoped(t, m, 4, "backend", pubViews(3600, 30))
	_, err = goNow(t, m, pub)
	require.NoError(t, err, "the same agent's public link is a different audience")
	pub2 := scoped(t, m, 5, "backend", pubViews(3600, 30))
	_, err = goNow(t, m, pub2)
	require.ErrorIs(t, err, ErrAlreadyLive, "a second public link of the same agent")
	_, err = m.Stop(a)
	require.NoError(t, err)
	_, err = goNow(t, m, b)
	require.NoError(t, err, "a stopped link frees the place")
}

func TestARenewMovesTheEndAndKeepsTheRest(t *testing.T) {
	m, sw, clk := audMgr(t)
	sw.Public = true
	id := scoped(t, m, 1, "backend", pubViews(2*3600, 30))
	live, err := goNow(t, m, id)
	require.NoError(t, err)
	start := clk.t
	clk.add(30 * time.Minute)
	got, err := m.Renew(id, 3600)
	require.NoError(t, err)
	assert.Equal(t, start.Add(3*time.Hour), got.ExpiresAt, "the end moves by what was asked")
	assert.Equal(t, live.HubLink, got.HubLink, "same address")
	assert.Equal(t, live.ConfirmedAt, got.ConfirmedAt, "a renew is no re-confirm: the clock is not lifted")
	assert.Equal(t, live.Approved.Hash, got.Approved.Hash)
	got, err = m.Renew(id, 100*24*3600)
	require.NoError(t, err)
	assert.Equal(t, clk.t.Add(MaxExpiry), got.ExpiresAt, "never past 30 days from now")
	got, err = m.Renew(id, 3600)
	require.NoError(t, err)
	assert.Equal(t, clk.t.Add(MaxExpiry), got.ExpiresAt, "already at the cap: nothing more")
	for _, add := range []int{0, -5} {
		_, err = m.Renew(id, add)
		require.ErrorIs(t, err, ErrBadViews)
	}
	sw.Public = false
	_, err = m.Renew(id, 60)
	require.ErrorIs(t, err, ErrPublicOff, "no renew of a public link with the switch off")
	_, err = m.Renew("nope", 60)
	require.ErrorIs(t, err, ErrNotFound)
}

func TestARenewOfALinkWithNoEndOrNotLiveIsRefused(t *testing.T) {
	m, _, _ := audMgr(t)
	id := scoped(t, m, 1, "backend", Views{PeriodDays: 7})
	_, err := m.Renew(id, 60)
	require.ErrorIs(t, err, ErrState, "a draft")
	_, err = goNow(t, m, id)
	require.NoError(t, err)
	_, err = m.Renew(id, 60)
	require.ErrorIs(t, err, ErrState, "no end to move")
}

func TestTheLowerOfCoralsEndAndTheHubsEndWins(t *testing.T) {
	m, sw, clk := audMgr(t)
	sw.Public = true
	id := scoped(t, m, 1, "backend", pubViews(24*3600, 30))
	live, err := goNow(t, m, id)
	require.NoError(t, err)
	own := live.ExpiresAt
	require.NoError(t, m.LowerExpiry(id, own.Add(time.Hour)))
	l, _ := m.Get(id)
	assert.Equal(t, own, l.ExpiresAt, "a later Hub end never extends it")
	require.NoError(t, m.LowerExpiry(id, time.Time{}))
	l, _ = m.Get(id)
	assert.Equal(t, own, l.ExpiresAt, "no Hub end changes nothing")
	require.NoError(t, m.LowerExpiry(id, clk.t.Add(2*time.Hour)))
	l, _ = m.Get(id)
	assert.Equal(t, clk.t.Add(2*time.Hour), l.ExpiresAt)
	clk.add(2 * time.Hour)
	require.NoError(t, m.Tick(context.Background()))
	l, _ = m.Get(id)
	assert.Equal(t, StateStopped, l.State, "it ends at the Hub's earlier end")
	require.ErrorIs(t, m.LowerExpiry("nope", clk.t), ErrNotFound)
}

func TestAnOldLinkWithoutAnAudienceIsNamed(t *testing.T) {
	var l Link
	assert.False(t, l.Public())
	l.Views.Audience = AudiencePublic
	assert.True(t, l.Public())
	assert.Equal(t, AudienceNamed, audienceOf(&Link{}))
}

// The Orchestrator's answer on #28290: a named link's delay 0 is no hold; a public link always holds 30 seconds or more.
func TestANamedLinkWithDelayZeroSendsItsFirstFrameAtOnce(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	_, err := m.Create(hubA, "team", "Operator", testVia)
	require.NoError(t, err)
	_, err = m.SetViews(context.Background(), "L1", Views{PeriodDays: 10, ExpiresIn: "24h", DelayS: 0})
	require.NoError(t, err)
	pr, err := m.Preview(context.Background(), "L1")
	require.NoError(t, err)
	_, err = m.GoLive(context.Background(), "L1", pr.Hash, true)
	require.NoError(t, err)
	step(p, clk, 3)
	require.NotEmpty(t, h.only(PathFrame), "no hold: a frame goes out in the first seconds, not after 30")
}
