package live

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26273: the Hub makes the link's id. The computer sends a request key (a random v4 UUID made per attempt, kept in memory only) and keeps the id the Hub answers.

const hubV4A = "5b3e8c1a-9d2f-4a6b-8c7d-1e2f3a4b5c6d"
const hubV4B = "6c4f9d2b-0e3a-4b7c-9d8e-2f3a4b5c6d7e"

// hubMadeRig is a Manager and a fake Hub that makes the links.
type hubMadeRig struct {
	m        *Manager
	clk      *fakeClock
	requests []string          // the key of every call, in order
	made     map[string]string // key -> the id the Hub made for it
	ids      []string          // the ids the Hub hands out, in order
	next     int
	script   []error // the answer of the next calls: nil = answer with the id; an error = answer with it (after making the link when it is ErrCreateUncertain)
	badID    string  // when set, the id answered, whatever it is
}

func newHubMadeRig(t *testing.T) *hubMadeRig {
	t.Helper()
	hubLinkUp = true
	src := &mutSource{rows: []AgentRow{{Key: "backend", Generation: "s1@t1", Name: "Backend Dev", Role: "backend"}}}
	clk := &fakeClock{t: time.Unix(1700000000, 0)}
	n := 0
	m, err := NewManager(Config{Clock: clk, Store: &MemStore{}, LinkActive: linkActive, Source: func(string) LiveSource { return src }, Redactor: hubScan(),
		ChatAvailable: func(a AgentRow) bool { return true }, NewID: func() string { n++; return "L" + string(rune('0'+n)) }, OneAgentOnly: true})
	require.NoError(t, err)
	return &hubMadeRig{m: m, clk: clk, made: map[string]string{}, ids: []string{hubV4A, hubV4B}}
}

func (r *hubMadeRig) mint(_ context.Context, request string) (string, error) {
	r.requests = append(r.requests, request)
	var err error
	if len(r.script) > 0 {
		err, r.script = r.script[0], r.script[1:]
	}
	if err != nil && !errors.Is(err, ErrCreateUncertain) {
		return "", err // a refusal: nothing made
	}
	id, seen := r.made[request]
	if !seen {
		id = r.ids[r.next]
		r.next++
		r.made[request] = id
	}
	if err != nil {
		return "", err // the link is made and the reply is lost
	}
	if r.badID != "" {
		return r.badID, nil
	}
	return id, nil
}

func (r *hubMadeRig) create(t *testing.T) (Link, error) {
	t.Helper()
	return r.m.CreateScopedNew(context.Background(), "team", "Operator", testVia, "backend", r.mint)
}

func TestTheHubMadeIdIsKeptAndANewClickGetsANewKey(t *testing.T) {
	r := newHubMadeRig(t)
	l, err := r.create(t)
	require.NoError(t, err)
	assert.Equal(t, hubV4A, l.HubLink, "the Hub's id, not one this computer made")
	assert.True(t, l.HubMade)
	assert.Equal(t, StateDraft, l.State)
	require.Len(t, r.requests, 1)
	assert.Regexp(t, `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`, r.requests[0], "a random v4 key")
	_, err = r.m.Stop(l.ID)
	require.NoError(t, err)
	l2, err := r.create(t)
	require.NoError(t, err)
	assert.Equal(t, hubV4B, l2.HubLink)
	assert.NotEqual(t, r.requests[0], r.requests[1], "an answer ends the key: the next click has a new one")
}

func TestALostReplyIsRepeatedWithTheSameKeyAndKeepsOneLink(t *testing.T) {
	r := newHubMadeRig(t)
	r.script = []error{errors.Join(ErrHubDown, ErrCreateUncertain)}
	_, err := r.create(t)
	require.ErrorIs(t, err, ErrHubDown)
	assert.Empty(t, r.m.List(), "no draft is made on an unknown outcome")
	l, err := r.create(t)
	require.NoError(t, err)
	require.Len(t, r.requests, 2)
	assert.Equal(t, r.requests[0], r.requests[1], "the repeat of that click sends the same key")
	assert.Len(t, r.made, 1, "the Hub made one link")
	assert.Equal(t, hubV4A, l.HubLink)
	assert.Len(t, r.m.List(), 1)

}

func TestARefusalOrAnAnswerDropsTheKey(t *testing.T) {
	for name, refusal := range map[string]error{
		"conflict":    ErrCreateConflict,
		"unavailable": ErrCreateUnavailable,
		"rate limit":  &RateLimited{After: time.Minute},
		"try later":   ErrTryLater,
		"hub down":    ErrHubDown, // an error that is not marked uncertain, such as Live off on the Hub
	} {
		r := newHubMadeRig(t)
		r.script = []error{errors.Join(ErrHubDown, ErrCreateUncertain), refusal}
		_, _ = r.create(t) // lost reply: key kept
		_, err := r.create(t)
		require.Error(t, err, name)
		assert.Equal(t, r.requests[0], r.requests[1], name+": the repeat reuses the key")
		_, err = r.create(t)
		require.NoError(t, err, name)
		assert.NotEqual(t, r.requests[1], r.requests[2], name+": after the refusal the next click has a new key")
		assert.Len(t, r.m.List(), 1, name)
	}
}

func TestAKeyIsKeptForTheHubsReplayWindowOnly(t *testing.T) {
	r := newHubMadeRig(t)
	r.script = []error{errors.Join(ErrHubDown, ErrCreateUncertain)}
	_, _ = r.create(t)
	r.clk.add(createKeyTTL - time.Second)
	_, _ = r.create(t)
	assert.Equal(t, r.requests[0], r.requests[1], "inside the window")
	r = newHubMadeRig(t)
	r.script = []error{errors.Join(ErrHubDown, ErrCreateUncertain)}
	_, _ = r.create(t)
	r.clk.add(createKeyTTL)
	_, _ = r.create(t)
	assert.NotEqual(t, r.requests[0], r.requests[1], "after 15 minutes the key is gone")
}

func TestAnIdThatIsNotACanonicalV4OrIsHeldLocallyIsNeverConfirmed(t *testing.T) {
	for _, bad := range []string{" ", "not-a-uuid", strings.ToUpper(hubV4A), "11111111-2222-1333-8444-555555555555" /* version 1 */, hubV4A + "x"} {
		r := newHubMadeRig(t)
		r.badID = bad
		_, err := r.create(t)
		require.Error(t, err, bad)
		assert.Empty(t, r.m.List(), "nothing is stored for %q", bad)
	}
	// The Hub answers an id a live local link already holds.
	r := newHubMadeRig(t)
	_, err := r.create(t)
	require.NoError(t, err)
	r.ids = []string{hubV4A, hubV4A}
	r.next = 1
	_, err = r.create(t)
	require.ErrorIs(t, err, ErrBadHubLink)
	assert.Len(t, r.m.List(), 1)
}

func TestTheRequestKeyIsNeverInALinkOrItsJSON(t *testing.T) {
	r := newHubMadeRig(t)
	l, err := r.create(t)
	require.NoError(t, err)
	b, _ := json.Marshal(r.m.List())
	assert.NotContains(t, string(b), r.requests[0])
	assert.NotContains(t, l.HubLink, r.requests[0])
}
