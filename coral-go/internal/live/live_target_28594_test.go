package live

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28594 (Hub #365813, #365826, #365909, #365979): a Hub-started link is for the exact agent asked for and the instance it was made for, and the Hub's Idempotency-Key makes a create happen once.

const (
	idemK1 = "7d5a0e3c-1f4b-4c8d-ae9f-3a4b5c6d7e8f"
	idemK2 = "8e6b1f4d-2a5c-4d9e-bfa0-4b5c6d7e8f90"
)

// targetRig is a Manager over two teams (the same agent names and keys in both) and a fake Hub that keeps what it made under a request key.
type targetRig struct {
	m        *Manager
	st       *MemStore
	clk      *fakeClock
	srcs     map[string]*mutSource
	requests []string          // the request key of every call to the Hub, in order
	made     map[string]string // request key -> the id the Hub made
	script   []error           // the answer of the next calls (see mint)
	nextID   int
}

func hubIDs(n int) string { return fmt.Sprintf("5b3e8c1a-9d2f-4a6b-8c7d-%012d", n) }

func newTargetRig(t *testing.T) *targetRig {
	t.Helper()
	hubLinkUp = true
	r := &targetRig{st: &MemStore{}, clk: &fakeClock{t: time.Unix(1700000000, 0)}, made: map[string]string{}, srcs: map[string]*mutSource{
		"alpha": {rows: []AgentRow{{Key: "backend", Generation: "alpha-b1", Name: "Backend Dev"}, {Key: "qa", Generation: "alpha-q1", Name: "QA Engineer"}}},
		"beta":  {rows: []AgentRow{{Key: "backend", Generation: "beta-b1", Name: "Backend Dev"}}},
	}}
	r.restart(t)
	return r
}

// restart is a new Manager over the same store: what a restart of Coral is.
func (r *targetRig) restart(t *testing.T) {
	t.Helper()
	n := 0
	m, err := NewManager(Config{Clock: r.clk, Store: r.st, LinkActive: linkActive, Redactor: hubScan(), ChatAvailable: func(AgentRow) bool { return true }, OneAgentOnly: true,
		Source: func(team string) LiveSource {
			if s, ok := r.srcs[team]; ok {
				return s
			}
			return &mutSource{}
		},
		NewID: func() string { n++; return fmt.Sprintf("L%d-%d", n, time.Now().UnixNano()) }})
	require.NoError(t, err)
	r.m = m
}

// mint is the fake Hub: a request key it has seen gets the same id back (its 15-minute replay), a new one a new id. An error in the script is the answer of that call: ErrCreateUncertain after the Hub made the link.
func (r *targetRig) mint(_ context.Context, request string) (string, error) {
	r.requests = append(r.requests, request)
	var err error
	if len(r.script) > 0 {
		err, r.script = r.script[0], r.script[1:]
	}
	if err != nil && !errors.Is(err, ErrCreateUncertain) {
		return "", err
	}
	id, seen := r.made[request]
	if !seen {
		r.nextID++
		id = hubIDs(r.nextID)
		r.made[request] = id
	}
	if err != nil {
		return "", err
	}
	return id, nil
}

func (r *targetRig) fromHub(team, agent, idem string) (Link, error) {
	return r.m.CreateScopedNewFromHub(context.Background(), team, "Alice", testVia, agent, idem, r.mint)
}

func (r *targetRig) go_(t *testing.T, id string) (Link, error) {
	t.Helper()
	p, err := r.m.Preview(context.Background(), id)
	if err != nil {
		return Link{}, err
	}
	return r.m.GoLive(context.Background(), id, p.Hash, true)
}

func TestTheTargetIsTheExactKeyOfThatTeamsAgentAndNothingElse(t *testing.T) {
	r := newTargetRig(t)
	for name, c := range map[string]struct{ team, agent string }{
		"display name":               {"alpha", "Backend Dev"},
		"another case":               {"alpha", "Backend"},
		"upper case":                 {"alpha", "BACKEND"},
		"padded":                     {"alpha", " backend"},
		"padded after":               {"alpha", "backend "},
		"an agent of the other team": {"beta", "qa"},
		"no such team":               {"gamma", "backend"},
	} {
		_, err := r.fromHub(c.team, c.agent, idemK1)
		assert.ErrorIs(t, err, ErrBadAgent, name)
	}
	assert.Empty(t, r.requests, "a refused target never reaches the Hub")
	assert.Empty(t, r.m.List())
}

func TestTwoTeamsWithTheSameAgentKeyGetTheirOwnInstance(t *testing.T) {
	r := newTargetRig(t)
	a, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	b, err := r.fromHub("beta", "backend", idemK2)
	require.NoError(t, err)
	assert.Equal(t, "alpha-b1", a.TargetGen)
	assert.Equal(t, "beta-b1", b.TargetGen)
	assert.True(t, a.TargetBound && b.TargetBound)
	// the other team's agent restarting does not touch this team's link
	r.srcs["beta"].rows[0].Generation = "beta-b2"
	_, err = r.go_(t, a.ID)
	require.NoError(t, err, "alpha's backend is the instance it was made for")
	_, err = r.go_(t, b.ID)
	assert.ErrorIs(t, err, ErrTargetStale)
}

func TestTwoAgentsOfOneTeamAreToldApartAndADuplicateKeyIsAmbiguous(t *testing.T) {
	r := newTargetRig(t)
	q, err := r.fromHub("alpha", "qa", idemK1)
	require.NoError(t, err)
	assert.Equal(t, "alpha-q1", q.TargetGen, "bound to qa, not to the first agent of the team")
	assert.Equal(t, "qa", q.Views.AgentKey)
	// two active agents with one key: nothing is guessed
	r.srcs["alpha"].rows = append(r.srcs["alpha"].rows, AgentRow{Key: "backend", Generation: "alpha-b9", Name: "Another"})
	before := len(r.requests)
	_, err = r.fromHub("alpha", "backend", idemK2)
	assert.ErrorIs(t, err, ErrTargetAmbiguous)
	assert.Len(t, r.requests, before, "nothing was asked of the Hub")
	// an archived twin is not a second target
	r.srcs["alpha"].rows[2].Archived = true
	_, err = r.fromHub("alpha", "backend", idemK2)
	require.NoError(t, err)
}

func TestAReplacedAgentRefusesThePreviewAndTheGoLiveAndAnArchivedOrGoneOneToo(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	_, err = r.m.Preview(context.Background(), l.ID)
	require.NoError(t, err)

	// replaced between the create and the preview
	r.srcs["alpha"].rows[0].Generation = "alpha-b2"
	_, err = r.m.Preview(context.Background(), l.ID)
	require.ErrorIs(t, err, ErrTargetStale)
	_, err = r.m.GoLive(context.Background(), l.ID, "anything", true)
	require.ErrorIs(t, err, ErrTargetStale)

	// replaced between the preview and the go live (the hash was read before it)
	r.srcs["alpha"].rows[0].Generation = "alpha-b1"
	p, err := r.m.Preview(context.Background(), l.ID)
	require.NoError(t, err)
	r.srcs["alpha"].rows[0].Generation = "alpha-b3"
	_, err = r.m.GoLive(context.Background(), l.ID, p.Hash, true)
	require.ErrorIs(t, err, ErrTargetStale)

	// archived, and gone
	r.srcs["alpha"].rows[0].Generation = "alpha-b1"
	r.srcs["alpha"].rows[0].Archived = true
	_, err = r.m.Preview(context.Background(), l.ID)
	require.ErrorIs(t, err, ErrTargetStale)
	r.srcs["alpha"].rows = r.srcs["alpha"].rows[1:]
	_, err = r.m.Preview(context.Background(), l.ID)
	require.ErrorIs(t, err, ErrTargetStale)

	// the same instance again: it goes live
	r.srcs["alpha"].rows = []AgentRow{{Key: "backend", Generation: "alpha-b1"}}
	live, err := r.go_(t, l.ID)
	require.NoError(t, err)
	assert.Equal(t, StateLive, live.State)
}

func TestAResumeOfAPausedLinkWhoseAgentWasReplacedIsRefused(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	_, err = r.go_(t, l.ID)
	require.NoError(t, err)
	_, err = r.m.Pause(l.ID)
	require.NoError(t, err)
	r.srcs["alpha"].rows[0].Generation = "alpha-b2"
	p, err := r.m.Preview(context.Background(), l.ID)
	require.ErrorIs(t, err, ErrTargetStale)
	_, err = r.m.Resume(context.Background(), l.ID, p.Hash)
	require.ErrorIs(t, err, ErrTargetStale)
}

func TestALinkMadeHereIsNotBoundToAnInstance(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.m.CreateScopedNew(context.Background(), "alpha", "Operator", testVia, "backend", r.mint)
	require.NoError(t, err)
	assert.False(t, l.TargetBound)
	r.srcs["alpha"].rows[0].Generation = "alpha-b2"
	_, err = r.go_(t, l.ID)
	assert.NoError(t, err, "a link a person made here is widened here: only a Hub-started link is held to its instance")
}

func TestTheHubsKeyIsSentUnchangedAndARepeatAfterALostReplyMakesNoSecondLink(t *testing.T) {
	r := newTargetRig(t)
	r.script = []error{errors.Join(ErrHubDown, ErrCreateUncertain)}
	_, err := r.fromHub("alpha", "backend", idemK1)
	require.ErrorIs(t, err, ErrHubDown)
	assert.Empty(t, r.m.List(), "no link on an unknown outcome")
	l, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	assert.Equal(t, []string{idemK1, idemK1}, r.requests, "the exact key, unchanged, on the first call and on the retry")
	assert.Len(t, r.made, 1, "the Hub made one link")
	assert.Equal(t, idemK1, l.IdemKey)
	assert.Len(t, r.m.List(), 1)
}

func TestARepeatOfADoneCreateAnswersTheLinkAndAsksTheHubForNothing(t *testing.T) {
	r := newTargetRig(t)
	first, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	again, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	assert.Equal(t, first.ID, again.ID)
	assert.Equal(t, first.HubLink, again.HubLink)
	assert.Len(t, r.requests, 1, "the Hub was asked once")
	assert.Len(t, r.m.List(), 1)
	// a state of the link does not change that: live, stopped
	_, err = r.go_(t, first.ID)
	require.NoError(t, err)
	_, err = r.m.Stop(first.ID)
	require.NoError(t, err)
	stopped, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	assert.Equal(t, StateStopped, stopped.State, "a stopped link is answered as it is; it is never replaced by a second one")
	assert.Len(t, r.requests, 1)
	_, err = r.m.Stop(first.ID)
	assert.NoError(t, err, "a repeated Stop is fine")
}

func TestTheSameKeyForAnotherTeamOrAgentIsAConflict(t *testing.T) {
	r := newTargetRig(t)
	_, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	_, err = r.fromHub("alpha", "qa", idemK1)
	assert.ErrorIs(t, err, ErrIdemConflict, "another agent")
	_, err = r.fromHub("beta", "backend", idemK1)
	assert.ErrorIs(t, err, ErrIdemConflict, "another team")
	assert.Len(t, r.requests, 1)
	assert.Len(t, r.m.List(), 1)
}

func TestARetryAfterTheReplayWindowOrARestartNeverMakesASecondLink(t *testing.T) {
	r := newTargetRig(t)
	first, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)

	// after the Hub's replay window (the 15 minutes) and a day: the link is found by its key, the Hub is not asked
	r.clk.add(createKeyTTL + time.Hour)
	got, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	assert.Equal(t, first.ID, got.ID)

	// after a restart: a live link a Hub account started is stopped by the restart, and still answers its key
	_, err = r.go_(t, first.ID)
	require.NoError(t, err)
	r.restart(t)
	got, err = r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	assert.Equal(t, first.ID, got.ID)
	assert.Equal(t, StateStopped, got.State, "a restart ends a Hub-started link: the retry is told so, and no second link is made")
	assert.Len(t, r.requests, 1, "the Hub was asked once, ever")
	assert.Len(t, r.m.List(), 1)
}

func TestAHubRefusalOnAStaleKeyIsSurfacedAndMakesNoLink(t *testing.T) {
	r := newTargetRig(t)
	r.script = []error{ErrCreateConflict} // the Hub's 409 create_conflict: the key expired or was revoked there, and no link here knows it
	_, err := r.fromHub("alpha", "backend", idemK1)
	require.ErrorIs(t, err, ErrCreateConflict)
	assert.Empty(t, r.m.List())
	assert.Equal(t, []string{idemK1}, r.requests, "the same key; no second key is made up")
}

func TestTwoCreatesWithOneKeyAtOnceMakeOneLink(t *testing.T) {
	r := newTargetRig(t)
	var wg sync.WaitGroup
	ids := make([]string, 8)
	for i := range ids {
		wg.Add(1)
		go func() {
			defer wg.Done()
			l, err := r.m.CreateScopedNewFromHub(context.Background(), "alpha", "Alice", testVia, "backend", idemK1, func(ctx context.Context, request string) (string, error) {
				time.Sleep(20 * time.Millisecond) // the Hub is slow: the others arrive while it answers
				return r.mint(ctx, request)
			})
			if err == nil {
				ids[i] = l.ID
			}
		}()
	}
	wg.Wait()
	assert.Len(t, r.requests, 1, "one call to the Hub")
	assert.Len(t, r.m.List(), 1)
	for _, id := range ids {
		assert.Equal(t, ids[0], id)
		assert.NotEmpty(t, id)
	}
}

func TestAKeyThatIsNotACanonicalLowerCaseV4UuidIsRefused(t *testing.T) {
	r := newTargetRig(t)
	for _, k := range []string{"x", "7D5A0E3C-1F4B-4C8D-AE9F-3A4B5C6D7E8F", "7d5a0e3c1f4b4c8dae9f3a4b5c6d7e8f", "7d5a0e3c-1f4b-1c8d-ae9f-3a4b5c6d7e8f", "7d5a0e3c-1f4b-4c8d-ce9f-3a4b5c6d7e8f", " " + idemK1} {
		_, err := r.fromHub("alpha", "backend", k)
		assert.ErrorIs(t, err, ErrBadIdemKey, k)
	}
	assert.Empty(t, r.requests)
}

func TestACreateWithNoKeyKeepsItsOwnKeyAndLeavesNoneBehind(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.fromHub("alpha", "backend", "")
	require.NoError(t, err)
	assert.Empty(t, l.IdemKey)
	require.Len(t, r.requests, 1)
	assert.True(t, ValidHubID(r.requests[0]), "this computer's own random v4 key, as before")
	assert.NotEqual(t, idemK1, r.requests[0])
}

func TestTheIdAndTheHubLinkOfALinkHaveTheirOwnShapes(t *testing.T) {
	r := newTargetRig(t)
	l, err := r.fromHub("alpha", "backend", idemK1)
	require.NoError(t, err)
	assert.True(t, ValidHubID(l.HubLink), "the Hub link is a canonical lower-case v4 UUID")
	assert.NotEqual(t, l.ID, l.HubLink)
	// the id here is randomID(): 24 lower-case hex characters
	assert.Regexp(t, regexp.MustCompile(`^[0-9a-f]{24}$`), randomID())
}
