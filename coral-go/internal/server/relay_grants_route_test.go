package server

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #21890 slice 5b-3: the person at this computer decides about the computers of other owners that may relay to it. Local only; a Hub, an agent and another computer cannot press Keep.
func TestTheRelayGrantRoutesArePersonalAndNeverReachableThroughTheHub(t *testing.T) {
	d := newDKRig(t)
	hub := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), "Content-Type": "application/json"}
	for _, c := range [][2]string{{"GET", "/api/cloud/relay-grants"}, {"POST", "/api/cloud/relay-grants"}, {"POST", "/api/cloud/relay-grants/1/keep"},
		{"POST", "/api/cloud/relay-grants/1/revoke"}, {"DELETE", "/api/cloud/relay-grants/1"}, {"POST", "/api/cloud/computer-revokes"}} {
		rec := call(d.r.srv.Router(), c[0], c[1], `{"grant":"x","revoke":"x"}`, hub)
		assert.Equal(t, 403, rec.Code, c[0]+" "+c[1]+": a Hub request is refused")
	}
}

type relayGrantsOut struct {
	Grants []struct {
		ID    int64  `json:"id"`
		State string `json:"state"`
	} `json:"grants"`
}

func TestARelayGrantIsWaitingThenKeptThenNeedsANewGrantThenEndedThenRemoved(t *testing.T) {
	d := newDKRig(t)
	ctx := context.Background()
	local := map[string]string{"Content-Type": "application/json"}
	router := d.r.srv.Router()
	list := func() relayGrantsOut {
		rec := call(router, "GET", "/api/cloud/relay-grants", "", local)
		require.Equal(t, 200, rec.Code, rec.Body.String())
		var out relayGrantsOut
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		return out
	}
	assert.Empty(t, list().Grants)

	now := time.Now()
	g := store.RelayGrantRow{GrantingOwnerKID: "owner-kid", GranteeSigFP: "fp", GranteeHubID: "https://app.coralhub.dev", GranteeServerID: "s", Kinds: 1, Boards: []string{"beta"}, NotBefore: now.Unix() - 60, NotAfter: now.Unix() + 3600, Epoch: 1}
	id, err := d.ss.AddRelayGrant(ctx, g, now)
	require.NoError(t, err)
	require.Len(t, list().Grants, 1)
	assert.Equal(t, "waiting", list().Grants[0].State, "a received grant authorizes nothing until Keep")

	rec := call(router, "POST", "/api/cloud/relay-grants/"+itoa(id)+"/keep", "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Equal(t, "kept", list().Grants[0].State)

	require.NoError(t, d.ss.RaiseOwnerEpoch(ctx, "owner-kid", 2, now))
	assert.Equal(t, "needs_new_grant", list().Grants[0].State, "after the owner's epoch rose the grant is shown, not dropped")

	rec = call(router, "DELETE", "/api/cloud/relay-grants/"+itoa(id), "", local)
	assert.Equal(t, 404, rec.Code, "a grant that has not ended is revoked first")
	rec = call(router, "POST", "/api/cloud/relay-grants/"+itoa(id)+"/revoke", "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Equal(t, "ended", list().Grants[0].State)
	rec = call(router, "POST", "/api/cloud/relay-grants/"+itoa(id)+"/keep", "", local)
	assert.Equal(t, 404, rec.Code, "an ended grant is never revived")
	rec = call(router, "DELETE", "/api/cloud/relay-grants/"+itoa(id), "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Empty(t, list().Grants)
}

func TestABadGrantOrRevokeRecordIsRefusedAndStoresNothing(t *testing.T) {
	d := newDKRig(t)
	local := map[string]string{"Content-Type": "application/json"}
	router := d.r.srv.Router()
	for _, b := range []string{`{"grant":"not a grant"}`, `{"grant":""}`, `{}`, `{"grant":"x","extra":1}`, `not json`} {
		rec := call(router, "POST", "/api/cloud/relay-grants", b, local)
		assert.GreaterOrEqual(t, rec.Code, 400, b)
		assert.Less(t, rec.Code, 500, b)
	}
	for _, b := range []string{`{"revoke":"not a record"}`, `{}`, `not json`} {
		rec := call(router, "POST", "/api/cloud/computer-revokes", b, local)
		assert.GreaterOrEqual(t, rec.Code, 400, b)
		assert.Less(t, rec.Code, 500, b)
	}
	rows, err := d.ss.ListRelayGrants(context.Background())
	require.NoError(t, err)
	assert.Empty(t, rows)
	rec := call(router, "POST", "/api/cloud/relay-grants/abc/keep", "", local)
	assert.Equal(t, 400, rec.Code)
}

// anchorRig is an owner anchor passkey this computer has learned, and what it takes to make the statements it signs.
type anchorRig struct {
	t    *testing.T
	priv *ecdsa.PrivateKey
	kid  string
}

func newAnchorRig(t *testing.T, ss *store.SessionStore) *anchorRig {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	e, err := priv.ECDH()
	require.NoError(t, err)
	pk := e.PublicKey().Bytes()
	_, err = ss.SetOwnerAnchor(context.Background(), pk, "cred", false, time.Now())
	require.NoError(t, err)
	return &anchorRig{t: t, priv: priv, kid: store.AnchorKID(pk)}
}

// assertion signs a challenge the way the owner's passkey does for the Hub's origin.
func (a *anchorRig) assertion(ch []byte, key *ecdsa.PrivateKey) (ad, cd, sig string) {
	a.t.Helper()
	enc := base64.RawURLEncoding
	rp := sha256.Sum256([]byte("app.coralhub.dev"))
	adb := append(append([]byte{}, rp[:]...), 0x05, 0, 0, 0, 1)
	cdb, err := json.Marshal(map[string]any{"type": "webauthn.get", "challenge": enc.EncodeToString(ch), "origin": "https://app.coralhub.dev"})
	require.NoError(a.t, err)
	cdh := sha256.Sum256(cdb)
	h := sha256.Sum256(append(append([]byte{}, adb...), cdh[:]...))
	if key == nil {
		key = a.priv
	}
	r, s, err := ecdsa.Sign(rand.Reader, key, h[:])
	require.NoError(a.t, err)
	der, err := asn1.Marshal(struct{ R, S *big.Int }{r, s})
	require.NoError(a.t, err)
	return enc.EncodeToString(adb), enc.EncodeToString(cdb), enc.EncodeToString(der)
}

func (a *anchorRig) wire(m map[string]any) string {
	b, err := json.Marshal(m)
	require.NoError(a.t, err)
	return base64.RawURLEncoding.EncodeToString(b)
}

func (a *anchorRig) grant(g devicekey.RelayGrant, key *ecdsa.PrivateKey) string {
	ad, cd, sig := a.assertion(devicekey.RelayGrantChallenge(g), key)
	return a.wire(map[string]any{"granting_owner_kid": g.GrantingOwnerKID, "grantee_computer_sig_fp": g.GranteeSigFP, "grantee_hub_id": g.GranteeHubID, "grantee_server_id": g.GranteeServerID,
		"kinds": g.Kinds, "boards": g.Boards, "not_before": g.NotBefore, "not_after": g.NotAfter, "epoch": g.Epoch, "authenticator_data": ad, "client_data_json": cd, "signature": sig})
}

func TestASignedGrantFromTheOwnersAnchorIsStoredWaitingAndOnlyKeepMakesItLive(t *testing.T) {
	d := newDKRig(t)
	ctx := context.Background()
	a := newAnchorRig(t, d.ss)
	local := map[string]string{"Content-Type": "application/json"}
	router := d.r.srv.Router()
	sum := sha256.Sum256([]byte("a computer"))
	fp := base64.RawURLEncoding.EncodeToString(sum[:])
	now := time.Now()
	g := devicekey.RelayGrant{GrantingOwnerKID: a.kid, GranteeSigFP: fp, GranteeHubID: "https://app.coralhub.dev", GranteeServerID: "peer-1", Kinds: devicekey.KindMessage, Boards: []string{"beta"},
		NotBefore: now.Unix() - 60, NotAfter: now.Unix() + 86400, Epoch: 1}

	other, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	rec := call(router, "POST", "/api/cloud/relay-grants", jsonText(t, map[string]string{"grant": a.grant(g, other)}), local)
	assert.Equal(t, 403, rec.Code, "a grant signed by a key that is not this computer's owner anchor is refused: "+rec.Body.String())
	rows, _ := d.ss.ListRelayGrants(ctx)
	assert.Empty(t, rows)

	rec = call(router, "POST", "/api/cloud/relay-grants", jsonText(t, map[string]string{"grant": a.grant(g, nil)}), local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	rows, err = d.ss.ListRelayGrants(ctx)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Zero(t, rows[0].KeptAt, "it waits: nothing is live before Keep")
	live, _ := d.ss.RelayGrantRows(ctx, fp, now)
	assert.Empty(t, live)

	rec = call(router, "POST", "/api/cloud/relay-grants/"+itoa(rows[0].ID)+"/keep", "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	live, _ = d.ss.RelayGrantRows(ctx, fp, now)
	assert.Len(t, live, 1)
}

func TestASignedRevokeRecordFromTheOwnersAnchorIsStored(t *testing.T) {
	d := newDKRig(t)
	a := newAnchorRig(t, d.ss)
	local := map[string]string{"Content-Type": "application/json"}
	sum := sha256.Sum256([]byte("revoked computer"))
	fp := base64.RawURLEncoding.EncodeToString(sum[:])
	r := devicekey.ComputerRevoke{OwnerKID: a.kid, ComputerSigFP: fp, Epoch: 1, IssuedAt: time.Now().Unix()}
	ad, cd, sig := a.assertion(devicekey.ComputerRevokeChallenge(r), nil)
	rec := call(d.r.srv.Router(), "POST", "/api/cloud/computer-revokes", jsonText(t, map[string]string{"revoke": a.wire(map[string]any{"owner_kid": r.OwnerKID, "computer_sig_fp": r.ComputerSigFP, "epoch": r.Epoch, "issued_at": r.IssuedAt,
		"authenticator_data": ad, "client_data_json": cd, "signature": sig})}), local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	gone, err := d.ss.ComputerRevoked(context.Background(), a.kid, fp)
	require.NoError(t, err)
	assert.True(t, gone)
}

func TestTheRequireSignedSwitchIsOffUntilThePersonTurnsItOnAndNeverSetByTheSettingsRoute(t *testing.T) {
	d := newDKRig(t)
	local := map[string]string{"Content-Type": "application/json"}
	router := d.r.srv.Router()
	rec := call(router, "GET", "/api/cloud/relay-grants", "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Contains(t, rec.Body.String(), `"require_signed":false`)
	rec = call(router, "PUT", "/api/cloud/relay-require-signed", `{}`, local)
	assert.Equal(t, 400, rec.Code, "require is required")
	rec = call(router, "PUT", "/api/cloud/relay-require-signed", `{"require":true}`, local)
	require.Equal(t, 409, rec.Code, "no lock-out: not while no certificate of this computer's own is stored")
	assert.Contains(t, rec.Body.String(), "needs_certificate")
	require.NoError(t, d.ss.SetOwnComputerCert(context.Background(), store.OwnComputerCert{Cert: "c", NotAfter: time.Now().Add(-time.Hour).Unix()}, time.Now()))
	rec = call(router, "PUT", "/api/cloud/relay-require-signed", `{"require":true}`, local)
	require.Equal(t, 409, rec.Code, "a lapsed certificate is no certificate")
	require.NoError(t, d.ss.SetOwnComputerCert(context.Background(), store.OwnComputerCert{Cert: "c", NotAfter: time.Now().Add(time.Hour).Unix()}, time.Now()))
	rec = call(router, "PUT", "/api/cloud/relay-require-signed", `{"require":true}`, local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Contains(t, rec.Body.String(), `"require_signed":true`)
	assert.Contains(t, rec.Body.String(), `"enforcing":true`)
	ctx := context.Background()
	assert.True(t, routes.RelayEnforcing(ctx, d.ss))
	assert.Empty(t, routes.OwnCertNotice(ctx, d.ss, time.Now()))
	notice := routes.OwnCertNotice(ctx, d.ss, time.Now().Add(2*time.Hour))
	assert.Contains(t, notice, "certificate lapsed", "a lapsed own certificate is shown to the person")
	assert.True(t, routes.RelayEnforcing(ctx, d.ss), "and enforcement goes on: it checks the sender's certificate, never its own, so protection never lapses with it")
	require.NoError(t, d.ss.ClearOwnComputerCert(ctx))
	assert.True(t, routes.RelayEnforcing(ctx, d.ss), "a forgotten own certificate does not end it either")
	assert.Contains(t, routes.OwnCertNotice(ctx, d.ss, time.Now()), "certificate lapsed")
	rec = call(router, "PUT", "/api/settings", `{"relay_require_signed":"false"}`, local)
	assert.Equal(t, 400, rec.Code, "the generic settings route refuses the key")
	rec = call(router, "PUT", "/api/cloud/relay-require-signed", `{"require":false}`, local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Contains(t, rec.Body.String(), `"require_signed":false`)
}

func TestOwnCertificateRoutesRefuseAGarbageCertificateAndAHubCaller(t *testing.T) {
	d := newDKRig(t)
	local := map[string]string{"Content-Type": "application/json"}
	router := d.r.srv.Router()
	rec := call(router, "GET", "/api/cloud/computer-certificate", "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Contains(t, rec.Body.String(), `"held":false`)
	rec = call(router, "POST", "/api/cloud/computer-certificate", `{"cert":"garbage"}`, local)
	assert.GreaterOrEqual(t, rec.Code, 400)
	assert.Less(t, rec.Code, 500)
	_, has, err := d.ss.OwnComputerCertRow(context.Background())
	require.NoError(t, err)
	assert.False(t, has)
	hub := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), "Content-Type": "application/json"}
	for _, c := range [][2]string{{"GET", "/api/cloud/computer-certificate"}, {"POST", "/api/cloud/computer-certificate"}, {"DELETE", "/api/cloud/computer-certificate"}, {"PUT", "/api/cloud/relay-require-signed"}} {
		assert.Equal(t, 403, call(router, c[0], c[1], `{"cert":"x","require":true}`, hub).Code, c[0]+" "+c[1]+": a Hub request is refused")
	}
}

func jsonText(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	require.NoError(t, err)
	return string(b)
}
