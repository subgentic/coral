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

// #21890 slice 5a: the stores. A grant authorizes nothing until the person here keeps it; a renewal replaces the old grant at Keep; a revoke takes effect on the very next relay; the revoke list refuses a same-owner key at once.
func TestAKeptGrantFromTheStoreAuthorizesAndARevokeEndsItAtOnce(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	foreign := newSigner(t)
	fo := &ocRig{rig: r.rig, anchor: foreign}
	foreignCert := fo.computerCert(r.key, ccOptsT{signKey: foreign.priv, mut: func(c *devicekey.ComputerCert) { c.OwnerKID = foreign.kid }})
	clock := t0
	r.rv.Grants = devicekey.StoreRelayGrants{S: r.ss, Now: func() time.Time { return clock }}
	send := func() error {
		in, _ := r.relay(t, r.computer, clock, nil)
		in.Cert = foreignCert
		return r.rv.VerifyRelay(ctx, in, clock)
	}
	g := devicekey.RelayGrant{GrantingOwnerKID: r.anchor.kid, GranteeSigFP: r.key.Fingerprint(), GranteeHubID: ccHub, GranteeServerID: ccServer, Kinds: devicekey.KindMessage, Boards: []string{"beta"}, NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 86400, Epoch: 1}

	id, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g), t0)
	require.NoError(t, err)
	assert.ErrorIs(t, send(), devicekey.ErrNotGranted, "a grant nobody kept authorizes nothing")
	require.NoError(t, r.ss.KeepRelayGrant(ctx, id, t0))
	require.NoError(t, send())

	// a renewal is a new row: it takes over only when kept, and the old one ends then
	g2 := g
	g2.Boards = []string{"gamma"}
	id2, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g2), t0)
	require.NoError(t, err)
	require.NoError(t, send(), "the old grant still stands until the new one is kept")
	require.NoError(t, r.ss.KeepRelayGrant(ctx, id2, t0))
	assert.ErrorIs(t, send(), devicekey.ErrNotGranted, "the renewal replaced the old grant's boards")

	require.NoError(t, r.ss.RevokeRelayGrant(ctx, id2, t0))
	g3 := g
	id3, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g3), t0)
	require.NoError(t, err)
	require.NoError(t, r.ss.KeepRelayGrant(ctx, id3, t0))
	require.NoError(t, send())
	require.NoError(t, r.ss.RevokeRelayGrant(ctx, id3, t0))
	assert.ErrorIs(t, send(), devicekey.ErrNotGranted, "a revoke takes effect on the next relay")
	assert.ErrorIs(t, r.ss.RevokeRelayGrant(ctx, id3, t0), store.ErrUnknownRelayGrant, "already ended")
	assert.ErrorIs(t, r.ss.KeepRelayGrant(ctx, id3, t0), store.ErrUnknownRelayGrant, "an ended grant is never revived")

	// after its window it stands no more
	id4, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g), t0)
	require.NoError(t, err)
	require.NoError(t, r.ss.KeepRelayGrant(ctx, id4, t0))
	clock = t0.Add(25 * time.Hour)
	assert.ErrorIs(t, send(), devicekey.ErrNotGranted)
	all, err := r.ss.ListRelayGrants(ctx)
	require.NoError(t, err)
	assert.Len(t, all, 1, "ended rows (the replaced and revoked ones) were pruned when the next grant was added")
}

func TestTheRevokeListRefusesASameOwnerComputerKeyAtOnce(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	r.rv.Revoked = devicekey.StoreRevoked(r.ss)
	in, _ := r.relay(t, r.computer, t0, nil)
	require.NoError(t, r.rv.VerifyRelay(ctx, in, t0))
	require.NoError(t, r.ss.AddComputerRevoke(ctx, r.anchor.kid, r.key.Fingerprint(), 7, t0.Unix()))
	again, _ := r.relay(t, r.computer, t0, nil)
	assert.ErrorIs(t, r.rv.VerifyRelay(ctx, again, t0), devicekey.ErrCertNotAllowed)
	require.NoError(t, r.ss.AddComputerRevoke(ctx, r.anchor.kid, r.key.Fingerprint(), 3, t0.Unix())) // a lower epoch changes nothing
	revoked, err := r.ss.ComputerRevoked(ctx, r.anchor.kid, r.key.Fingerprint())
	require.NoError(t, err)
	assert.True(t, revoked)
	none, err := r.ss.ComputerRevoked(ctx, r.anchor.kid, fp("other"))
	require.NoError(t, err)
	assert.False(t, none)
}

func TestTheGrantTableIsBounded(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	g := devicekey.RelayGrant{GrantingOwnerKID: r.anchor.kid, GranteeSigFP: fp("x"), GranteeHubID: ccHub, GranteeServerID: "s", Kinds: 1, Boards: []string{"a"}, NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 86400, Epoch: 1}
	for i := 0; i < store.RelayGrantCap; i++ {
		_, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g), t0)
		require.NoError(t, err)
	}
	_, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g), t0)
	assert.ErrorIs(t, err, store.ErrRelayGrantLimit)
}

func TestAGrantBelowTheOwnersCurrentEpochStandsNoMore(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	g := devicekey.RelayGrant{GrantingOwnerKID: r.anchor.kid, GranteeSigFP: fp("e"), GranteeHubID: ccHub, GranteeServerID: ccServer, Kinds: 1, Boards: []string{"a"}, NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 86400, Epoch: 1}
	id, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g), t0)
	require.NoError(t, err)
	require.NoError(t, r.ss.KeepRelayGrant(ctx, id, t0))
	rows, err := r.ss.RelayGrantRows(ctx, g.GranteeSigFP, t0)
	require.NoError(t, err)
	assert.Len(t, rows, 1)
	require.NoError(t, r.ss.RaiseOwnerEpoch(ctx, r.anchor.kid, 2, t0))
	rows, err = r.ss.RelayGrantRows(ctx, g.GranteeSigFP, t0)
	require.NoError(t, err)
	assert.Empty(t, rows, "the anchor raised its epoch: the older grant is void, like an older certificate")
}

func TestEndedGrantRowsDoNotCountAgainstTheCapAndCanBePruned(t *testing.T) {
	r := newRelayRig(t)
	ctx := context.Background()
	g := devicekey.RelayGrant{GrantingOwnerKID: r.anchor.kid, GranteeSigFP: fp("p"), GranteeHubID: ccHub, GranteeServerID: ccServer, Kinds: 1, Boards: []string{"a"}, NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 86400, Epoch: 1}
	var first int64
	for i := 0; i < store.RelayGrantCap; i++ {
		id, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g), t0)
		require.NoError(t, err)
		if i == 0 {
			first = id
		}
		require.NoError(t, r.ss.RevokeRelayGrant(ctx, id, t0))
	}
	_, err := r.ss.AddRelayGrant(ctx, devicekey.RelayGrantRowOf(g), t0)
	require.NoError(t, err, "a full table of ended rows must not block a new grant")
	all, err := r.ss.ListRelayGrants(ctx)
	require.NoError(t, err)
	assert.Len(t, all, 1, "the ended rows were pruned")
	assert.ErrorIs(t, r.ss.RemoveRelayGrant(ctx, all[0].ID, t0), store.ErrUnknownRelayGrant, "a pending grant is not removed, only revoked then removed")
	require.NoError(t, r.ss.RevokeRelayGrant(ctx, all[0].ID, t0))
	require.NoError(t, r.ss.RemoveRelayGrant(ctx, all[0].ID, t0))
	n, err := r.ss.PruneRelayGrants(ctx, t0)
	require.NoError(t, err)
	assert.Zero(t, n)
	_ = first
}
