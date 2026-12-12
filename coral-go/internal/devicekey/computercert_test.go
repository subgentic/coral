package devicekey_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/asn1"
	"encoding/json"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
)

// #21890 slice 2: the computer certificate, the relay grant and the revoke record. Only parsing and verifying: no relay, no route.

const (
	ccHub    = "https://app.coralhub.dev"
	ccServer = "11111111-2222-3333-4444-555555555555"
)

func (o *ocRig) anchorAssertion(ch []byte, key *ecdsa.PrivateKey) (string, string, string) {
	o.t.Helper()
	rp := sha256.Sum256([]byte("app.coralhub.dev"))
	ad := append(append([]byte{}, rp[:]...), 0x05, 0, 0, 0, 1)
	cd, err := json.Marshal(map[string]any{"type": "webauthn.get", "challenge": b64.EncodeToString(ch), "origin": hubOrigin})
	require.NoError(o.t, err)
	cdh := sha256.Sum256(cd)
	h := sha256.Sum256(append(append([]byte{}, ad...), cdh[:]...))
	if key == nil {
		key = o.anchor.priv
	}
	rr, ss, err := ecdsa.Sign(rand.Reader, key, h[:])
	require.NoError(o.t, err)
	der, err := asn1.Marshal(struct{ R, S *big.Int }{rr, ss})
	require.NoError(o.t, err)
	return b64.EncodeToString(ad), b64.EncodeToString(cd), b64.EncodeToString(der)
}

// fp is a well-formed 43-character id derived from a name.
func fp(name string) string { h := sha256.Sum256([]byte(name)); return b64.EncodeToString(h[:]) }

func enc(t *testing.T, m map[string]any) string {
	t.Helper()
	b, err := json.Marshal(m)
	require.NoError(t, err)
	return b64.EncodeToString(b)
}

type ccOptsT struct {
	mut     func(*devicekey.ComputerCert)
	signKey *ecdsa.PrivateKey
	chal    []byte // sign this instead of the certificate's own challenge
}

func (o *ocRig) newSignKey() *devicekey.ComputerSignKey {
	k, err := devicekey.LoadOrCreateComputerSignKey(o.t.TempDir())
	require.NoError(o.t, err)
	return k
}

func (o *ocRig) computerCert(k *devicekey.ComputerSignKey, opts ccOptsT) string {
	o.t.Helper()
	c := devicekey.ComputerCert{OwnerKID: o.anchor.kid, Label: "Mac mini", ComputerSigPK: b64.EncodeToString(k.Pub()), ComputerFP: fp("B"), HubID: ccHub, ServerID: ccServer,
		NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 30*86400, Epoch: 1}
	if opts.mut != nil {
		opts.mut(&c)
	}
	ch := opts.chal
	if ch == nil {
		ch = devicekey.ComputerCertChallenge(c)
	}
	ad, cd, sig := o.anchorAssertion(ch, opts.signKey)
	return enc(o.t, map[string]any{"owner_kid": c.OwnerKID, "label": c.Label, "computer_sig_pk": c.ComputerSigPK, "computer": c.ComputerFP, "hub_id": c.HubID, "server_id": c.ServerID,
		"not_before": c.NotBefore, "not_after": c.NotAfter, "epoch": c.Epoch, "authenticator_data": ad, "client_data_json": cd, "signature": sig})
}

func (o *ocRig) verifyCert(hdr string, now time.Time) (devicekey.ComputerCert, error) {
	return o.v.VerifyComputerCert(context.Background(), hdr, ccHub, ccServer, nil, now)
}

func TestAComputerCertificateFromTheListedAnchorVerifiesAndGivesTheTarget(t *testing.T) {
	o := newOCRig(t, newSigner(t))
	k := o.newSignKey()
	c, err := o.verifyCert(o.computerCert(k, ccOptsT{}), t0)
	require.NoError(t, err)
	assert.Equal(t, k.Fingerprint(), c.ComputerSigFP())
	assert.Equal(t, fp("B"), c.ComputerFP, "the target a sender names comes from the certificate (MUST F)")
	assert.Equal(t, int64(1), o.epoch(), "the highest epoch seen is adopted")
	msg := []byte("x")
	pk, _ := b64.DecodeString(c.ComputerSigPK)
	assert.True(t, ed25519.Verify(pk, msg, k.Sign(msg)))
}

func TestAComputerCertificateIsRefusedWithOneCodePerClass(t *testing.T) {
	o := newOCRig(t, newSigner(t))
	k := o.newSignKey()
	good := o.computerCert(k, ccOptsT{})
	other := newSigner(t)

	_, err := o.v.VerifyComputerCert(context.Background(), good, ccHub, "99999999-2222-3333-4444-555555555555", nil, t0)
	assert.ErrorIs(t, err, devicekey.ErrCertNotAllowed, "MUST B: a certificate never authorizes a server id it was not issued for")
	_, err = o.v.VerifyComputerCert(context.Background(), good, "https://other.example", ccServer, nil, t0)
	assert.ErrorIs(t, err, devicekey.ErrCertNotAllowed, "nor another Hub")
	_, err = o.v.VerifyComputerCert(context.Background(), good, "", ccServer, nil, t0)
	assert.ErrorIs(t, err, devicekey.ErrCertNotAllowed, "B's own stamp is required")
	_, err = o.verifyCert(good, t0.Add(31*24*time.Hour))
	assert.ErrorIs(t, err, devicekey.ErrCertExpired)
	_, err = o.verifyCert(good, t0.Add(-time.Hour))
	assert.ErrorIs(t, err, devicekey.ErrCertExpired, "not yet valid")

	_, err = o.verifyCert(o.computerCert(k, ccOptsT{mut: func(c *devicekey.ComputerCert) { c.OwnerKID = other.kid }}), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature, "an owner this computer did not list")
	_, err = o.verifyCert(o.computerCert(k, ccOptsT{signKey: other.priv}), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature, "not signed by the anchor")
	_, err = o.verifyCert(o.computerCert(k, ccOptsT{mut: func(c *devicekey.ComputerCert) { c.ComputerFP = fp("C") }, chal: devicekey.ComputerCertChallenge(devicekey.ComputerCert{OwnerKID: o.anchor.kid, Label: "Mac mini", ComputerSigPK: b64.EncodeToString(k.Pub()), ComputerFP: fp("B"), HubID: ccHub, ServerID: ccServer, NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 30*86400, Epoch: 1})}), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature, "a changed X25519 id is not what the anchor signed")

	require.NoError(t, o.ss.RaiseOwnerEpoch(context.Background(), o.anchor.kid, 5, t0))
	_, err = o.verifyCert(good, t0)
	assert.ErrorIs(t, err, devicekey.ErrCertEpoch)
	assert.Equal(t, int64(5), o.epoch())

	gone := func(context.Context, string, string) (bool, error) { return true, nil }
	_, err = o.v.VerifyComputerCert(context.Background(), o.computerCert(k, ccOptsT{mut: func(c *devicekey.ComputerCert) { c.Epoch = 6 }}), ccHub, ccServer, gone, t0)
	assert.ErrorIs(t, err, devicekey.ErrCertNotAllowed, "a revoked signing key is refused at once")
}

func TestAComputerCertificateIsParsedStrictlyAndCapped(t *testing.T) {
	o := newOCRig(t, newSigner(t))
	k := o.newSignKey()
	good := o.computerCert(k, ccOptsT{})
	for name, mut := range map[string]func(*devicekey.ComputerCert){
		"a 91-day life":    func(c *devicekey.ComputerCert) { c.NotAfter = c.NotBefore + 91*86400 },
		"a NUL label":      func(c *devicekey.ComputerCert) { c.Label = "Mac\x00mini" },
		"a NUL server id":  func(c *devicekey.ComputerCert) { c.ServerID = "a\x00b" },
		"a NUL Hub id":     func(c *devicekey.ComputerCert) { c.HubID = "https://app.coralhub.dev\x00" },
		"an empty server":  func(c *devicekey.ComputerCert) { c.ServerID = "" },
		"a short target":   func(c *devicekey.ComputerCert) { c.ComputerFP = "short" },
		"a non-normal Hub": func(c *devicekey.ComputerCert) { c.HubID = "https://App.CoralHub.dev/" },
		"a bad label":      func(c *devicekey.ComputerCert) { c.Label = " padded " },
		"a bad owner":      func(c *devicekey.ComputerCert) { c.OwnerKID = "x" },
	} {
		_, err := o.verifyCert(o.computerCert(k, ccOptsT{mut: mut}), t0)
		assert.ErrorIs(t, err, devicekey.ErrBadForm, name)
	}
	_, err := devicekey.ParseComputerCert("")
	assert.ErrorIs(t, err, devicekey.ErrBadForm)
	_, err = devicekey.ParseComputerCert(strings.Repeat("A", devicekey.CertHeaderMax+1))
	assert.ErrorIs(t, err, devicekey.ErrBadForm)
	_, err = devicekey.ParseComputerCert("not base64 !")
	assert.ErrorIs(t, err, devicekey.ErrBadForm)
	raw, _ := b64.DecodeString(good)
	var m map[string]any
	require.NoError(t, json.Unmarshal(raw, &m))
	m["extra"] = "x"
	_, err = devicekey.ParseComputerCert(enc(t, m))
	assert.ErrorIs(t, err, devicekey.ErrBadForm, "an unknown key")
	delete(m, "extra")
	m["epoch"] = "1"
	_, err = devicekey.ParseComputerCert(enc(t, m))
	assert.ErrorIs(t, err, devicekey.ErrBadForm, "a wrong type")
	dup := strings.Replace(string(raw), `"label"`, `"label":"x","label"`, 1)
	_, err = devicekey.ParseComputerCert(b64.EncodeToString([]byte(dup)))
	assert.ErrorIs(t, err, devicekey.ErrBadForm, "a repeated key")
}

// MUST H: a value cannot shift into the next field.
func TestTheChallengeTextsLengthPrefixEveryVariableField(t *testing.T) {
	k := make([]byte, 32)
	pk := b64.EncodeToString(k)
	mk := func(label, server string) devicekey.ComputerCert {
		return devicekey.ComputerCert{OwnerKID: strings.Repeat("A", 43), Label: label, ComputerSigPK: pk, ComputerFP: fp("B"), HubID: ccHub, ServerID: server, NotBefore: 1, NotAfter: 2, Epoch: 3}
	}
	assert.NotEqual(t, devicekey.ComputerCertChallenge(mk("ab", "c")), devicekey.ComputerCertChallenge(mk("a", "bc")), "the boundary between two fields is part of the text")
	assert.Nil(t, devicekey.ComputerCertChallenge(mk("a\x00b", "c")), "a NUL has no challenge")
	assert.Nil(t, devicekey.ComputerCertChallenge(mk("a", "c\x00")))

	g := func(boards ...string) devicekey.RelayGrant {
		return devicekey.RelayGrant{GrantingOwnerKID: strings.Repeat("A", 43), GranteeSigFP: fp("B"), GranteeHubID: ccHub, GranteeServerID: "s", Kinds: 1, Boards: boards, NotBefore: 1, NotAfter: 2, Epoch: 3}
	}
	assert.NotEqual(t, devicekey.RelayGrantChallenge(g("ab", "c")), devicekey.RelayGrantChallenge(g("a", "bc")))
	assert.Nil(t, devicekey.RelayGrantChallenge(g("a\x00b")), "a NUL inside a board name")
	assert.Nil(t, devicekey.RelayGrantChallenge(g()), "no boards")
	assert.Nil(t, devicekey.RelayGrantChallenge(g("b", "a")), "unsorted boards")
	assert.Nil(t, devicekey.RelayGrantChallenge(g("a", "a")), "repeated boards")
	assert.Nil(t, devicekey.ComputerRevokeChallenge(devicekey.ComputerRevoke{OwnerKID: "a\x00", ComputerSigFP: "b"}))
}

func (o *ocRig) grant(mut func(*devicekey.RelayGrant), signKey *ecdsa.PrivateKey, chal []byte) string {
	o.t.Helper()
	g := devicekey.RelayGrant{GrantingOwnerKID: o.anchor.kid, GranteeSigFP: fp("G"), GranteeHubID: ccHub, GranteeServerID: "peer-1", Kinds: devicekey.KindMessage, Boards: []string{"alpha", "beta"},
		NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 30*86400, Epoch: 1}
	if mut != nil {
		mut(&g)
	}
	if chal == nil {
		chal = devicekey.RelayGrantChallenge(g)
	}
	ad, cd, sig := o.anchorAssertion(chal, signKey)
	return enc(o.t, map[string]any{"granting_owner_kid": g.GrantingOwnerKID, "grantee_computer_sig_fp": g.GranteeSigFP, "grantee_hub_id": g.GranteeHubID, "grantee_server_id": g.GranteeServerID,
		"kinds": g.Kinds, "boards": g.Boards, "not_before": g.NotBefore, "not_after": g.NotAfter, "epoch": g.Epoch, "authenticator_data": ad, "client_data_json": cd, "signature": sig})
}

func TestARelayGrantFromTheReceivingOwnerNamesAComputerBoardsAndKinds(t *testing.T) {
	o := newOCRig(t, newSigner(t))
	g, err := o.v.VerifyRelayGrant(context.Background(), o.grant(nil, nil, nil), t0)
	require.NoError(t, err)
	gfp := fp("G")
	assert.True(t, g.Covers(gfp, ccHub, "peer-1", devicekey.KindMessage, "alpha", t0))
	assert.True(t, g.Covers(gfp, "https://APP.coralhub.dev:443/", "peer-1", devicekey.KindMessage, "beta", t0), "two spellings of one Hub origin")
	assert.False(t, g.Covers(fp("H"), ccHub, "peer-1", devicekey.KindMessage, "alpha", t0), "another computer, even of the same owner")
	assert.False(t, g.Covers(gfp, ccHub, "peer-2", devicekey.KindMessage, "alpha", t0), "another server id")
	assert.False(t, g.Covers(gfp, "https://other.example", "peer-1", devicekey.KindMessage, "alpha", t0), "another Hub")
	assert.False(t, g.Covers(gfp, ccHub, "peer-1", devicekey.KindMessage, "gamma", t0), "a board not named")
	assert.False(t, g.Covers(gfp, ccHub, "peer-1", devicekey.KindMessage, "alph", t0), "board names are exact")
	assert.False(t, g.Covers(gfp, ccHub, "peer-1", devicekey.KindArtifact, "alpha", t0), "a kind not named")
	assert.False(t, g.Covers(gfp, ccHub, "peer-1", 0, "alpha", t0))
	assert.False(t, g.Covers(gfp, ccHub, "peer-1", devicekey.KindMessage, "alpha", t0.Add(31*24*time.Hour)), "after it ends")
}

func TestARelayGrantIsRefusedWhenNotTheReceivingOwnersOrMalformed(t *testing.T) {
	o := newOCRig(t, newSigner(t))
	other := newSigner(t)
	v := func(h string, now time.Time) error {
		_, err := o.v.VerifyRelayGrant(context.Background(), h, now)
		return err
	}
	assert.ErrorIs(t, v(o.grant(nil, other.priv, nil), t0), devicekey.ErrBadSignature, "not signed by this computer's anchor")
	assert.ErrorIs(t, v(o.grant(func(g *devicekey.RelayGrant) { g.GrantingOwnerKID = other.kid }, nil, nil), t0), devicekey.ErrBadSignature, "an owner this computer did not list")
	assert.ErrorIs(t, v(o.grant(nil, nil, nil), t0.Add(31*24*time.Hour)), devicekey.ErrCertExpired)
	assert.ErrorIs(t, v(o.grant(func(g *devicekey.RelayGrant) { g.Kinds = 3 }, nil, devicekey.RelayGrantChallenge(devicekey.RelayGrant{GrantingOwnerKID: o.anchor.kid, GranteeSigFP: fp("G"), GranteeHubID: ccHub, GranteeServerID: "peer-1", Kinds: 1, Boards: []string{"alpha", "beta"}, NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 30*86400, Epoch: 1})), t0), devicekey.ErrBadSignature, "widened after signing")
	assert.ErrorIs(t, v(o.grant(func(g *devicekey.RelayGrant) { g.Epoch = 1 }, nil, nil), t0), nil)
	require.NoError(t, o.ss.RaiseOwnerEpoch(context.Background(), o.anchor.kid, 4, t0))
	assert.ErrorIs(t, v(o.grant(nil, nil, nil), t0), devicekey.ErrCertEpoch)

	for name, mut := range map[string]func(*devicekey.RelayGrant){
		"no boards":       func(g *devicekey.RelayGrant) { g.Boards = nil },
		"unsorted":        func(g *devicekey.RelayGrant) { g.Boards = []string{"b", "a"} },
		"kinds 0":         func(g *devicekey.RelayGrant) { g.Kinds = 0 },
		"kinds 4":         func(g *devicekey.RelayGrant) { g.Kinds = 4 },
		"a 91-day life":   func(g *devicekey.RelayGrant) { g.NotAfter = g.NotBefore + 91*86400 },
		"a NUL board":     func(g *devicekey.RelayGrant) { g.Boards = []string{"a\x00b"} },
		"33 boards":       func(g *devicekey.RelayGrant) { g.Boards = manyBoards(33) },
		"a non-normal id": func(g *devicekey.RelayGrant) { g.GranteeHubID = "https://App.CoralHub.dev/" },
	} {
		assert.ErrorIs(t, v(o.grant(mut, nil, make([]byte, 32)), t0), devicekey.ErrBadForm, name)
	}
}

func manyBoards(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = "b" + strings.Repeat("a", i/10) + string(rune('a'+i%10)) + string(rune('0'+i/10))
	}
	return out
}

func (o *ocRig) revokeRec(epoch int64, signKey *ecdsa.PrivateKey) string {
	o.t.Helper()
	r := devicekey.ComputerRevoke{OwnerKID: o.anchor.kid, ComputerSigFP: fp("R"), Epoch: epoch, IssuedAt: t0.Unix()}
	ad, cd, sig := o.anchorAssertion(devicekey.ComputerRevokeChallenge(r), signKey)
	return enc(o.t, map[string]any{"owner_kid": r.OwnerKID, "computer_sig_fp": r.ComputerSigFP, "epoch": r.Epoch, "issued_at": r.IssuedAt, "authenticator_data": ad, "client_data_json": cd, "signature": sig})
}

func TestAComputerRevokeRecordVoidsAKeyAndRaisesTheEpochWithinTheStepCap(t *testing.T) {
	o := newOCRig(t, newSigner(t))
	ctx := context.Background()
	r, err := o.v.VerifyComputerRevoke(ctx, o.revokeRec(3, nil), t0)
	require.NoError(t, err)
	assert.Equal(t, fp("R"), r.ComputerSigFP)
	assert.Equal(t, int64(3), o.epoch())
	_, err = o.v.VerifyComputerRevoke(ctx, o.revokeRec(3, nil), t0)
	assert.NoError(t, err, "an equal epoch is fine and changes nothing")
	_, err = o.v.VerifyComputerRevoke(ctx, o.revokeRec(2, nil), t0)
	assert.ErrorIs(t, err, devicekey.ErrCertEpoch)
	_, err = o.v.VerifyComputerRevoke(ctx, o.revokeRec(3+store.EpochStepCap+1, nil), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadForm)
	_, err = o.v.VerifyComputerRevoke(ctx, o.revokeRec(4, newSigner(t).priv), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature)
	assert.Equal(t, int64(3), o.epoch(), "a refused record changes nothing")
}

// MUST C: each of the signed texts, signed by the anchor for itself, is refused when presented as either of the others, and the four prefixes are different.
func TestEachSignedTextIsRefusedWhenPresentedAsAnother(t *testing.T) {
	o := newOCRig(t, newSigner(t))
	k := o.newSignKey()
	ctx := context.Background()
	certH, grantH, revH := o.computerCert(k, ccOptsT{}), o.grant(nil, nil, nil), o.revokeRec(2, nil)

	// swap the assertion fields (the anchor's answer) between statements whose other fields stay
	assertionOf := func(h string) map[string]any {
		raw, _ := b64.DecodeString(h)
		var m map[string]any
		require.NoError(t, json.Unmarshal(raw, &m))
		return m
	}
	graft := func(into, from string) string {
		m, f := assertionOf(into), assertionOf(from)
		for _, k := range []string{"authenticator_data", "client_data_json", "signature"} {
			m[k] = f[k]
		}
		return enc(t, m)
	}
	_, err := o.verifyCert(graft(certH, grantH), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature, "a grant answer presented as a certificate")
	_, err = o.verifyCert(graft(certH, revH), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature, "a revoke answer presented as a certificate")
	_, err = o.v.VerifyRelayGrant(ctx, graft(grantH, certH), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature)
	_, err = o.v.VerifyRelayGrant(ctx, graft(grantH, revH), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature)
	_, err = o.v.VerifyComputerRevoke(ctx, graft(revH, certH), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature)
	_, err = o.v.VerifyComputerRevoke(ctx, graft(revH, grantH), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature)

	// and a browser owner certificate's answer is not a computer certificate either
	dev := newSigner(t)
	browser := o.certHeader(dev, ocOpts{})
	_, err = o.verifyCert(graft(certH, browser), t0)
	assert.ErrorIs(t, err, devicekey.ErrBadSignature)

	// the four prefixes are four different texts over the same bytes
	f := make([]byte, 32)
	seen := map[string]bool{}
	for _, p := range []string{"coral-hub/device-keys/5/computer-cert", "coral-hub/device-keys/5/relay-grant", "coral-hub/device-keys/5/computer-revoke", devicekey.RelayTextPrefix} {
		h := sha256.Sum256(append([]byte(p), f...))
		seen[string(h[:])] = true
	}
	assert.Len(t, seen, 4)
	assert.Equal(t, "coral-hub/device-keys/5/relay-text", devicekey.RelayTextPrefix)
}

func TestTheHubIDHasOneSpelling(t *testing.T) {
	for in, want := range map[string]string{
		"https://app.coralhub.dev":       "https://app.coralhub.dev",
		"https://APP.CoralHub.dev/":      "https://app.coralhub.dev",
		"https://app.coralhub.dev:443":   "https://app.coralhub.dev",
		"https://app.coralhub.dev:8443/": "https://app.coralhub.dev:8443",
		"http://localhost:8080":          "http://localhost:8080",
		"http://localhost:80":            "http://localhost",
		"https://app.coralhub.dev/path":  "",
		"https://app.coralhub.dev?x=1":   "",
		"https://user@app.coralhub.dev":  "",
		"ftp://app.coralhub.dev":         "",
		"http://app.coralhub.dev":        "",
		"http://127.0.0.1:8080/":         "http://127.0.0.1:8080",
		"http://[::1]:8080":              "http://[::1]:8080",
		"":                               "",
		"https://app.coralhub.dev:0":     "",
		"https://app.coralhub.dev\x00":   "",
		"https://app.coralhub.dev#frag":  "",
		"https://app.coralhub.dev:99999": "",
		"https://app .coralhub.dev":      "",
	} {
		assert.Equal(t, want, devicekey.NormalizeHubID(in), in)
	}
}

func TestAValidCertificateForAnotherComputerIsNotStoredAsOurOwn(t *testing.T) {
	o := newOCRig(t, newSigner(t))
	mine, other := o.newSignKey(), o.newSignKey()
	c, err := o.verifyCert(o.computerCert(other, ccOptsT{}), t0)
	require.NoError(t, err, "the certificate itself is valid")
	err = devicekey.CheckOwnCert(c, mine.Fingerprint(), fp("B"))
	require.Error(t, err)
	assert.Equal(t, "cert_not_allowed", devicekey.RelayCode(err))
	assert.ErrorIs(t, devicekey.CheckOwnCert(c, other.Fingerprint(), fp("C")), devicekey.ErrCertNotAllowed, "another computer's X25519 id is refused too")
	assert.ErrorIs(t, devicekey.CheckOwnCert(c, "", fp("B")), devicekey.ErrCertNotAllowed, "no key of our own: nothing is ours")
	assert.NoError(t, devicekey.CheckOwnCert(c, other.Fingerprint(), fp("B")))
}
