package live

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28616 (Hub #28614, live_recovery/1): an opaque run id bound at the create, and a read-only lookup of what became of a create sent under an Idempotency-Key.

var runIDRE = regexp.MustCompile(`^[0-9a-f]{24}$`)

func (r *targetRig) look(key string) RequestStatus {
	return r.m.LookupRequest(context.Background(), key, testVia)
}

func TestACreateWithAKeyIsBoundToAnOpaqueRunAndTheLookupSaysSo(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	assert.Regexp(t, runIDRE, l.RunID, "24 lower-case hex digits")
	for _, bad := range []string{"backend", "Backend Dev", "alpha-b1", "alpha"} {
		assert.NotContains(t, l.RunID, bad)
	}
	st := r.look(idemK1)
	assert.Equal(t, OutcomeAllocated, st.Outcome)
	assert.Equal(t, "alpha", st.Team)
	assert.Equal(t, "backend", st.AgentKey)
	assert.Equal(t, l.RunID, st.RunID)
	assert.Equal(t, RunMatched, st.RunStatus)
	assert.Equal(t, r.clk.Now().Unix(), st.CheckedAt)
	assert.Equal(t, l.ID, st.ID)
	assert.Equal(t, l.HubLink, st.HubLink)
	assert.Equal(t, StateDraft, st.State)
	assert.Zero(t, st.ApprovedAt, "a draft was never approved")
	assert.Zero(t, st.ExpiresAt)

	// a retry of the create answers the same link and the same run, and asks the Hub for nothing
	calls := len(r.requests)
	again, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	assert.Equal(t, l.RunID, again.RunID)
	assert.Len(t, r.requests, calls)

	// a create with no key has no run to name and nothing to look up
	nk, err := r.fromHub("alpha", "qa", "")
	require.NoError(t, err)
	assert.Empty(t, nk.RunID)
}

func TestTheRunIsStableForAnInstanceAndNewForAnotherOne(t *testing.T) {
	r := newTargetRig(t)
	a, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	b, err := r.fromHub("alpha", "backend", idemK2) // the same instance, a second create: the same run
	require.NoError(t, err)
	assert.Equal(t, a.RunID, b.RunID)

	r.srcs["alpha"].rows[0].Generation = "alpha-b2" // the agent was replaced
	assert.Equal(t, RunReplaced, r.look(idemK1).RunStatus)
	k3 := hubIDs(77)
	c, err := r.fromHub("alpha", "backend", k3)
	require.NoError(t, err)
	assert.NotEqual(t, a.RunID, c.RunID, "another instance, another run")
	assert.Equal(t, RunMatched, r.look(k3).RunStatus)
	assert.Equal(t, RunReplaced, r.look(idemK1).RunStatus, "the first is still bound to the old one")
	assert.Equal(t, a.RunID, r.look(idemK1).RunID)
}

func TestRunMatchesNeedsOneActiveAgentOfThatKey(t *testing.T) {
	r := newTargetRig(t)
	_, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	require.Equal(t, RunMatched, r.look(idemK1).RunStatus)
	r.srcs["alpha"].rows = append(r.srcs["alpha"].rows, AgentRow{Key: "backend", Generation: "alpha-b1", Name: "Twin"})
	assert.Equal(t, RunAmbiguous, r.look(idemK1).RunStatus, "two agents with the key")
	r.srcs["alpha"].rows[2].Archived = true
	assert.Equal(t, RunMatched, r.look(idemK1).RunStatus, "an archived twin is no second subscriber")
	r.srcs["alpha"].rows[0].Archived = true
	assert.Equal(t, RunAbsent, r.look(idemK1).RunStatus, "archived")
	r.srcs["alpha"].rows = nil
	assert.Equal(t, RunAbsent, r.look(idemK1).RunStatus, "gone")
}

func TestALostCreateReplyIsPendingAndThenAllocatedWithTheSameRun(t *testing.T) {
	r := newTargetRig(t)
	r.script = []error{ErrCreateUncertain}
	_, err := r.fromHub("alpha", "backend", idemK1)
	require.ErrorIs(t, err, ErrCreateUncertain)
	st := r.look(idemK1)
	assert.Equal(t, OutcomePending, st.Outcome)
	assert.Equal(t, "alpha", st.Team)
	assert.Equal(t, "backend", st.AgentKey)
	assert.Regexp(t, runIDRE, st.RunID)
	assert.Equal(t, RunMatched, st.RunStatus)
	assert.Empty(t, st.ID)
	assert.Empty(t, st.HubLink)
	assert.Empty(t, string(st.State))
	assert.Empty(t, st.Audience)
	assert.Empty(t, r.m.List(), "the lookup made nothing")

	l, err := r.fromHub("alpha", "backend", idemK1) // the Hub's retry
	require.NoError(t, err)
	assert.Equal(t, st.RunID, l.RunID, "the same run")
	assert.Equal(t, OutcomeAllocated, r.look(idemK1).Outcome)
	assert.Len(t, r.m.List(), 1)
}

func TestACreateThatEndedWithNoLinkIsNeverAllocated(t *testing.T) {
	r := newTargetRig(t)
	r.script = []error{errors.New("hub said no")}
	_, err := r.fromHub("alpha", "backend", idemK1)
	require.Error(t, err)
	st := r.look(idemK1)
	assert.Equal(t, OutcomeNeverAllocated, st.Outcome)
	assert.Equal(t, "backend", st.AgentKey)
	assert.Regexp(t, runIDRE, st.RunID)

	_, err = r.fromHub("alpha", "nobody", idemK2) // refused before the Hub: no run to bind
	require.ErrorIs(t, err, ErrBadAgent)
	st = r.look(idemK2)
	assert.Equal(t, OutcomeNeverAllocated, st.Outcome)
	assert.Empty(t, st.RunID)
	assert.Equal(t, RunAbsent, st.RunStatus, "no run was bound")
}

// Security's SHOULD on #28616: once the Hub has answered the create with an id it may hold a link, so any failure after that stays pending, never never_allocated.
func TestAFailureAfterTheHubMadeALinkStaysPending(t *testing.T) {
	r := newTargetRig(t)
	badID := func(_ context.Context, request string) (string, error) {
		r.requests = append(r.requests, request)
		return "not-a-uuid", nil
	}
	_, err := r.m.CreateScopedNewFromHub(context.Background(), "alpha", "Alice", testVia, "backend", idemK1, badID)
	require.Error(t, err)
	st := r.look(idemK1)
	assert.Equal(t, OutcomePending, st.Outcome, "the Hub may hold a link: not never_allocated")
	assert.Equal(t, RunMatched, st.RunStatus)
	assert.Empty(t, r.m.List())
}

func TestAKeyNeverSeenIsUnknownAfterRestartAndSoIsAPendingOneAfterARestart(t *testing.T) {
	r := newTargetRig(t)
	st := r.look(hubIDs(99))
	assert.Equal(t, OutcomeUnknownAfterRestart, st.Outcome)
	assert.Empty(t, st.Team)
	assert.Empty(t, st.RunID)

	r.script = []error{ErrCreateUncertain}
	_, err := r.fromHub("alpha", "backend", idemK1)
	require.ErrorIs(t, err, ErrCreateUncertain)
	require.Equal(t, OutcomePending, r.look(idemK1).Outcome)
	r.restart(t)
	assert.Equal(t, OutcomeUnknownAfterRestart, r.look(idemK1).Outcome, "memory only: it never replays")
}

func TestAnAllocatedAndAStoppedLinkSurviveARestartAndKeepTheirRun(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	l2, err := r.fromHub("alpha", "qa", idemK2)
	require.NoError(t, err)
	_, err = r.m.Stop(l2.ID)
	require.NoError(t, err)
	r.restart(t)

	a := r.look(idemK1)
	assert.Equal(t, OutcomeAllocated, a.Outcome)
	assert.Equal(t, l.RunID, a.RunID)
	assert.Equal(t, l.ID, a.ID)
	assert.Equal(t, RunReplaced, a.RunStatus, "the run is kept in memory: after a restart it is another run")
	s := r.look(idemK2)
	assert.Equal(t, OutcomeStopped, s.Outcome)
	assert.Equal(t, StateStopped, s.State)
	assert.Equal(t, l2.RunID, s.RunID)
	assert.Zero(t, s.ApprovedAt, "stopped before it was approved")
}

func TestALostActivationReplyShowsTheLinkLiveWithTheConsentAsGivenNotWhatIsLeft(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	_, err = r.m.SetViews(context.Background(), l.ID, Views{AgentKey: "backend", ExpiresInS: 3600, PeriodDays: 1})
	require.NoError(t, err)
	live, err := r.go_(t, l.ID)
	require.NoError(t, err)
	start := r.clk.Now()
	r.clk.add(20 * time.Minute)
	st := r.look(idemK1)
	assert.Equal(t, OutcomeAllocated, st.Outcome)
	assert.Equal(t, StateLive, st.State)
	assert.Equal(t, live.ID, st.ID)
	assert.Equal(t, "named", st.Audience)
	assert.Equal(t, 3600, st.ExpiresInS, "the length agreed to, not the 2400 s that are left")
	assert.Equal(t, start.Add(time.Hour).Unix(), st.ExpiresAt)
	assert.Equal(t, start.Unix(), st.ApprovedAt)

	_, err = r.m.Stop(l.ID)
	require.NoError(t, err)
	st = r.look(idemK1)
	assert.Equal(t, OutcomeStopped, st.Outcome)
	assert.Equal(t, 3600, st.ExpiresInS)
	assert.Equal(t, start.Add(time.Hour).Unix(), st.ExpiresAt)
}

func TestALookupChangesNothingAndReplaysNothing(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	before := fmt.Sprint(r.m.List())
	calls := len(r.requests)
	for i := 0; i < 3; i++ {
		r.look(idemK1)
		r.look(hubIDs(50))
	}
	assert.Equal(t, before, fmt.Sprint(r.m.List()))
	assert.Len(t, r.requests, calls, "the Hub is asked for nothing")
	assert.Equal(t, l.ID, r.look(idemK1).ID)
}

func TestAnotherHubLinkNeitherSeesNorReusesAKey(t *testing.T) {
	r := newTargetRig(t)
	_, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	other := r.m.LookupRequest(context.Background(), idemK1, "lnk-bbbbbbbb")
	assert.Equal(t, OutcomeUnknownAfterRestart, other.Outcome, "the same word as a key never seen: nothing of another link")
	assert.Empty(t, other.ID)
	assert.Empty(t, other.HubLink)

	// and a create through another Hub link with that key is a conflict, not the first link's answer (Security's SHOULD on #28594)
	_, err = r.m.CreateScopedNewFromHub(context.Background(), "alpha", "Alice", "lnk-bbbbbbbb", "backend", idemK1, r.mint)
	assert.ErrorIs(t, err, ErrIdemConflict)
}

func TestTheTableOfCreatesWithNoLinkIsBoundedAndExpires(t *testing.T) {
	r := newTargetRig(t)
	for i := 0; i < reqMax+40; i++ {
		r.m.reserve(hubIDs(1000+i), "alpha", "backend", testVia, "")
		r.clk.add(time.Millisecond)
	}
	r.m.pmu.Lock()
	n := len(r.m.reqs)
	r.m.pmu.Unlock()
	assert.Equal(t, reqMax, n)
	assert.Equal(t, OutcomePending, r.look(hubIDs(1000+reqMax+39)).Outcome, "the newest is kept")
	assert.Equal(t, OutcomeUnknownAfterRestart, r.look(hubIDs(1000)).Outcome, "the oldest went first")
	r.clk.add(createKeyTTL)
	assert.Equal(t, OutcomeUnknownAfterRestart, r.look(hubIDs(1000+reqMax+39)).Outcome, "kept for the replay window only")
}
