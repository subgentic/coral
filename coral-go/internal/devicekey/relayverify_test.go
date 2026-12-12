package devicekey_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
)

// #21890 slice 4: what B does with a signed relay, in shadow mode: verify, count, and keep the nonce for the window.

type fakeGrants map[string][]devicekey.RelayGrant

func (f fakeGrants) RelayGrantsFor(_ context.Context, fp string) ([]devicekey.RelayGrant, error) {
	return f[fp], nil
}

type relayRig struct {
	*ocRig
	rv   *devicekey.RelayVerifier
	key  *devicekey.ComputerSignKey
	cert string
}

func newRelayRig(t *testing.T) *relayRig {
	t.Helper()
	o := newOCRig(t, newSigner(t))
	k := o.newSignKey()
	rv := &devicekey.RelayVerifier{V: o.v, Nonces: o.ss}
	return &relayRig{ocRig: o, rv: rv, key: k, cert: o.computerCert(k, ccOptsT{})}
}

// relay builds what the sender sends: its certificate, the signature over the text for target, and the body.
func (r *relayRig) relay(t *testing.T, target string, ts time.Time, mut func(*devicekey.RelayText)) (devicekey.RelayIn, devicekey.RelayText) {
	t.Helper()
	nonce, err := devicekey.NewRelayNonce()
	require.NoError(t, err)
	txt := devicekey.RelayText{MessageID: "msg-1", Body: devicekey.RelayBody{FromBoard: "alpha", SubscriberID: "sub-1", Content: "hello", To: sp("beta")},
		Sender: r.key.Fingerprint(), Target: target, HubID: ccHub, ServerID: ccServer, Ts: ts.Unix(), Nonce: nonce}
	if mut != nil {
		mut(&txt)
	}
	sig, err := r.key.SignRelay(txt)
	require.NoError(t, err)
	return devicekey.RelayIn{Cert: r.cert, Sig: devicekey.EncodeRelaySig(txt.Ts, txt.Nonce, sig), MessageID: txt.MessageID, Body: txt.Body, HubID: ccHub, ServerID: ccServer, Kind: devicekey.KindMessage, Board: "beta"}, txt
}

func TestASignedRelayFromTheSameOwnerVerifiesAndIsCounted(t *testing.T) {
	r := newRelayRig(t)
	in, _ := r.relay(t, r.computer, t0, nil)
	require.NoError(t, r.rv.Observe(context.Background(), in, t0))
	c := r.rv.Counts.Snapshot()
	assert.Equal(t, int64(1), c.Signed)
	assert.Zero(t, c.Unsigned+c.Bad)
}

// Security's INFO on slice 3: the signature alone does not stop a replay inside the five minutes; the nonce is kept and a repeat is refused, also after a restart (MUST D).
func TestARepeatedRelayIsRefusedInsideTheWindowAndAfterARestart(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	in, _ := r.relay(t, r.computer, t0, nil)
	require.NoError(t, r.rv.VerifyRelay(ctx, in, t0))
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, in, t0.Add(time.Second)), devicekey.ErrRelayReplay)
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, in, t0.Add(4*time.Minute)), devicekey.ErrRelayReplay, "still inside the window")

	restarted := &devicekey.RelayVerifier{V: r.v, Nonces: r.ss} // a new process over the same persisted store
	assert.ErrorIs(t, restarted.VerifyRelay(ctx, in, t0.Add(2*time.Minute)), devicekey.ErrRelayReplay, "the cache survives a restart")
	assert.Equal(t, "relay_replay", devicekey.RelayCode(devicekey.ErrRelayReplay))
}

func TestARelayWithNoSignatureIsUnsignedAndADowngradeIsCounted(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	unsigned := devicekey.RelayIn{MessageID: "m", Body: devicekey.RelayBody{FromBoard: "a", SubscriberID: "s", Content: "c"}, HubID: ccHub, ServerID: ccServer, Kind: devicekey.KindMessage, Board: "beta"}
	assert.ErrorIs(t, r.rv.Observe(ctx, unsigned, t0), devicekey.ErrRelayUnsigned)
	c := r.rv.Counts.Snapshot()
	assert.Equal(t, int64(1), c.Unsigned)
	assert.Zero(t, c.Downgrade, "no signed relay was seen from that server yet")

	in, _ := r.relay(t, r.computer, t0, nil)
	require.NoError(t, r.rv.Observe(ctx, in, t0))
	assert.ErrorIs(t, r.rv.Observe(ctx, unsigned, t0), devicekey.ErrRelayUnsigned)
	c = r.rv.Counts.Snapshot()
	assert.Equal(t, int64(2), c.Unsigned)
	assert.Equal(t, int64(1), c.Downgrade, "an unsigned relay after a signed one from the same server")
	assert.Equal(t, int64(2), c.ByCode["relay_unsigned"])

	half := in
	half.Sig = ""
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, half, t0), devicekey.ErrBadForm, "a certificate without a signature")
}

func TestARelayWhoseSignatureFailsSpendsNoNonceAndOneForAnotherComputerIsRefused(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	in, _ := r.relay(t, r.computer, t0, nil)

	tampered := in
	tampered.Body.Content = "hello!"
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, tampered, t0), devicekey.ErrRelaySigBad, "a value changed after signing")
	require.NoError(t, r.rv.VerifyRelay(ctx, in, t0), "the refused one spent no nonce")

	other, _ := r.relay(t, fp("not this computer"), t0, nil)
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, other, t0), devicekey.ErrRelaySigBad, "signed for another computer's id: B recomputes with its own")

	old, _ := r.relay(t, r.computer, t0.Add(-6*time.Minute), nil)
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, old, t0), devicekey.ErrRelaySigBad, "outside the window")

	r.v.SetRefuseBefore(t0.Add(time.Minute))
	early, _ := r.relay(t, r.computer, t0, nil)
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, early, t0), devicekey.ErrBeforeStart, "stamped before this process started plus the window")
	r.v.SetRefuseBefore(time.Time{})

	// signed by a key that is not the certificate's
	imp := r.newSignKey()
	nonce, _ := devicekey.NewRelayNonce()
	txt := devicekey.RelayText{MessageID: "m", Body: in.Body, Sender: r.key.Fingerprint(), Target: r.computer, HubID: ccHub, ServerID: ccServer, Ts: t0.Unix(), Nonce: nonce}
	forged := in
	forged.Sig = devicekey.EncodeRelaySig(txt.Ts, nonce, b64.EncodeToString(imp.Sign(devicekey.RelayTextBytes(txt))))
	forged.MessageID = "m"
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, forged, t0), devicekey.ErrRelaySigBad)
}

func TestARelayWhoseCertificateIsNotForThisHubAndServerIsRefused(t *testing.T) {
	r := newRelayRig(t)
	in, _ := r.relay(t, r.computer, t0, nil)
	in.ServerID = "99999999-2222-3333-4444-555555555555" // B's own stamp says another server
	assert.ErrorIs(t, r.rv.VerifyRelay(context.Background(), in, t0), devicekey.ErrCertNotAllowed, "MUST B: the certificate never authorizes a server id")
	in.ServerID = ccServer
	in.HubID = "https://other.example"
	assert.ErrorIs(t, r.rv.VerifyRelay(context.Background(), in, t0), devicekey.ErrCertNotAllowed)
}

func TestARelayFromAnotherOwnerNeedsAGrantNamingItsKeyBoardAndKind(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	// the sender's certificate was signed by an anchor this computer does not list: it only carries the key
	foreign := newSigner(t)
	fo := &ocRig{rig: r.rig, anchor: foreign}
	foreignCert := fo.computerCert(r.key, ccOptsT{signKey: foreign.priv, mut: func(c *devicekey.ComputerCert) { c.OwnerKID = foreign.kid }})
	in, _ := r.relay(t, r.computer, t0, nil)
	in.Cert = foreignCert

	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, in, t0), devicekey.ErrNotGranted, "no grant store at all")
	r.rv.Grants = fakeGrants{}
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, in, t0), devicekey.ErrNotGranted, "no grant")

	g := devicekey.RelayGrant{GranteeSigFP: r.key.Fingerprint(), GranteeHubID: ccHub, GranteeServerID: ccServer, Kinds: devicekey.KindMessage, Boards: []string{"beta"}, NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 86400}
	r.rv.Grants = fakeGrants{r.key.Fingerprint(): {g}}
	require.NoError(t, r.rv.VerifyRelay(ctx, in, t0))

	nin, _ := r.relay(t, r.computer, t0, nil)
	nin.Cert = foreignCert
	nin.Board = "gamma"
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, nin, t0), devicekey.ErrNotGranted, "another board")
	nin.Board = "beta"
	nin.Kind = devicekey.KindArtifact
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, nin, t0), devicekey.ErrNotGranted, "another kind")
	nin.Kind = devicekey.KindMessage
	nin.ServerID = "another-server"
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, nin, t0), devicekey.ErrNotGranted, "another server id")

	other := r.newSignKey()
	r.rv.Grants = fakeGrants{other.Fingerprint(): {g}}
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, devicekey.RelayIn{Cert: foreignCert, Sig: in.Sig, MessageID: in.MessageID, Body: in.Body, HubID: ccHub, ServerID: ccServer, Kind: 1, Board: "beta"}, t0), devicekey.ErrNotGranted, "a grant for another computer")
}

func TestOneSenderCannotUseUpTheRelayNonceRoom(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	for i := 0; i < store.RelayNonceSenderShare; i++ {
		in, _ := r.relay(t, r.computer, t0, nil)
		require.NoError(t, r.rv.VerifyRelay(ctx, in, t0))
	}
	in, _ := r.relay(t, r.computer, t0, nil)
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, in, t0), devicekey.ErrNonceStoreFull, "this sender's share is full; the live nonces stay")
	assert.Equal(t, "nonce_store_full", devicekey.RelayCode(devicekey.ErrNonceStoreFull))
}

func TestARelaySigValueIsParsedStrictly(t *testing.T) {
	nonce, _ := devicekey.NewRelayNonce()
	sig := b64.EncodeToString(make([]byte, 64))
	ok, err := devicekey.ParseRelaySig(devicekey.EncodeRelaySig(5, nonce, sig))
	require.NoError(t, err)
	assert.Equal(t, int64(5), ok.Ts)
	for name, h := range map[string]string{
		"empty":         "",
		"not base64":    "!!",
		"a short nonce": devicekey.EncodeRelaySig(5, "abc", sig),
		"a short sig":   devicekey.EncodeRelaySig(5, nonce, "abc"),
		"ts 0":          devicekey.EncodeRelaySig(0, nonce, sig),
		"an extra key":  enc(t, map[string]any{"ts": 5, "nonce": nonce, "sig": sig, "x": 1}),
	} {
		_, err := devicekey.ParseRelaySig(h)
		assert.ErrorIs(t, err, devicekey.ErrBadForm, name)
	}
}
