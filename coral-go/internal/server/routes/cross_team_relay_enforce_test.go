package routes

import (
	"context"
	"net/http"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// #21890 slice 6b: with the person's switch on (and an own certificate in date), a relayed message needs a valid computer signature, and only what the signature covers is acted on.

type enforceRig struct {
	*crossTeamEnv
	on       atomic.Bool
	verdict  atomic.Value // error
	observed atomic.Int32
	seen     atomic.Value // devicekey.RelayIn
	clock    time.Time
}

// send is one relay, a minute after the last (each takes a rate token).
func (g *enforceRig) send(body map[string]any) (int, map[string]any) {
	g.clock = g.clock.Add(time.Minute)
	return g.relay("auth", "", body)
}

func newEnforceRig(t *testing.T) *enforceRig {
	t.Helper()
	g := &enforceRig{crossTeamEnv: newCrossTeamEnv(t)}
	g.verdict.Store(errBox{})
	g.enable("beta", true)
	_, _ = g.allowServers(relaySrc)
	g.clock = time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	g.h.crossTeam.now = func() time.Time { return g.clock }
	g.h.SetRelayObserver(func(_ context.Context, in devicekey.RelayIn) error {
		g.observed.Add(1)
		g.seen.Store(in)
		return g.verdict.Load().(errBox).err
	})
	g.h.SetRelayEnforce(func(context.Context) bool { return g.on.Load() })
	return g
}

type errBox struct{ err error }

func TestEnforcementIsOffByDefaultAndAnUnsignedRelayIsStillDeliveredAndCounted(t *testing.T) {
	g := newEnforceRig(t)
	g.verdict.Store(errBox{devicekey.ErrRelayUnsigned})
	code, out := g.send(relayBody("e-1", 0, "hello"))
	require.Equal(t, http.StatusOK, code, out)
	assert.EqualValues(t, 1, g.observed.Load(), "the shadow check ran")
}

func TestEnforcementRefusesAnUnsignedOrBadRelayWithTheUniformAnswerAndDeliversNothing(t *testing.T) {
	g := newEnforceRig(t)
	g.on.Store(true)
	before := len(g.betaMessages())
	for _, bad := range []error{devicekey.ErrRelayUnsigned, devicekey.ErrBadForm, devicekey.ErrRelayReplay, devicekey.ErrNotGranted} {
		g.verdict.Store(errBox{bad})
		code, out := g.send(relayBody("e-"+devicekey.RelayCode(bad), 0, "hello"))
		assert.Equal(t, relayedRefusedStatus, code, bad)
		assert.Equal(t, relayedRefusedCode, out["error"], "the same answer as a board that is not there: no oracle for the cause (%v)", bad)
	}
	assert.Len(t, g.betaMessages(), before, "nothing delivered")
	g.verdict.Store(errBox{})
	code, out := g.send(relayBody("e-ok", 0, "hello"))
	require.Equal(t, http.StatusOK, code, out)
	assert.Len(t, g.betaMessages(), before+1, "a valid signature is delivered")
}

func TestEnforcementWithNoVerifierRefusesAndShadowStillAccepts(t *testing.T) {
	g := newEnforceRig(t)
	g.verdict.Store(errBox{devicekey.ErrNoRelayVerifier}) // what the server's check returns with no manager or no verifier
	code, out := g.send(relayBody("nv-off", 0, "hello"))
	require.Equal(t, http.StatusOK, code, out)
	g.on.Store(true)
	before := len(g.betaMessages())
	code, out = g.send(relayBody("nv-on", 0, "hello"))
	assert.Equal(t, relayedRefusedStatus, code, "no verifier is not a pass")
	assert.Equal(t, relayedRefusedCode, out["error"])
	assert.Len(t, g.betaMessages(), before)
}

func TestEnforcementWithNoCheckWiredRefusesEverything(t *testing.T) {
	g := newEnforceRig(t)
	g.h.SetRelayObserver(nil)
	g.on.Store(true)
	code, _ := g.send(relayBody("e-none", 0, "hello"))
	assert.Equal(t, relayedRefusedStatus, code, "no verifier: nothing is proven, so nothing is acted on")
}

func TestEnforcementActsOnlyOnSignedValuesNotTheClaimedTeamLabel(t *testing.T) {
	g := newEnforceRig(t)
	const server = "server 0b6c6a52"
	sendLabel := func(id string) string {
		body := relayBody(id, 0, "hello")
		body["from_board_label"] = "Coral Go Team"
		body["session_name"] = "ignored"
		code, out := g.send(body)
		require.Equal(t, http.StatusOK, code, out)
		msgs := g.betaMessages()
		return msgs[len(msgs)-1]["subscriber_id"].(string)
	}
	assert.Equal(t, "Orchestrator (Coral Go Team, "+server+")", sendLabel("lbl-off"), "switch off: the label is read as before")
	g.on.Store(true)
	assert.Equal(t, "Orchestrator (epoch-tests, "+server+")", sendLabel("lbl-on"), "switch on: the unsigned label is not acted on; the signed board id shows")
	in := g.seen.Load().(devicekey.RelayIn)
	require.NotNil(t, in.Body.SessionName, "session_name reaches the check, where the signature covers it")
	assert.Equal(t, "ignored", *in.Body.SessionName)
}

func TestAnUnreadableSettingsTableRefusesUnderTheRelayPathInsteadOfAccepting(t *testing.T) {
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "c.db"))
	require.NoError(t, err)
	ss := store.NewSessionStore(db)
	assert.False(t, RelayMustBeSigned(t.Context(), ss), "switch off: nothing is required")
	require.NoError(t, ss.SetSetting(t.Context(), RelayRequireSignedSetting, "true"))
	assert.True(t, RelayMustBeSigned(t.Context(), ss))
	require.NoError(t, db.Close())
	assert.True(t, RelayMustBeSigned(t.Context(), ss), "the setting cannot be read: refuse, never let a relay through unchecked")
	assert.False(t, RelayEnforcing(t.Context(), ss), "the state shown to the person does not claim what it could not read")
}
