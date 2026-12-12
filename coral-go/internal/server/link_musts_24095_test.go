package server

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #24095, Security's MUSTs 1, 3, 4, 5 and 7 for the relayed join, with the gate itself still shut in the shipped build (these tests open it for themselves).

func (g *linkRig) setOrigin(origin string) {
	g.t.Helper()
	_, err := g.d.r.db.ExecContext(context.Background(), `UPDATE device_keys SET origin = ? WHERE kid = ?`, origin, g.ownK)
	require.NoError(g.t, err)
}

// MUST 1: the origin rule holds for all four kinds with the local switch OFF (it is off by default). An owner-marked key a Hub could plant (no proof, bootstrap) signs none of them.
func TestAKeyThatCouldBePlantedSignsNoRelayedJoinKindWithTheSwitchOff(t *testing.T) {
	for _, origin := range []string{store.DeviceOriginNoProof, store.DeviceOriginBootstrap} {
		t.Run(origin, func(t *testing.T) { noPlantedKeySigns(t, origin) }) // each in its own test: the open gate is held by one test at a time
	}
}

func noPlantedKeySigns(t *testing.T, origin string) {
	{
		g := newLinkRig(t, true)
		g.setOrigin(origin)
		id := g.pending(t, "interact")
		b := newBrowser(t)
		keyRec, _ := g.makeKey(t, "Hub C", b, nil)
		allow := g.do(devicekey.AllowLink, "POST", "/api/cloud/link-requests/"+id+"/allow?box_pk="+b.pk, `{"cap":"view"}`, g.nonceN(), nil)
		revoke := g.do(devicekey.RevokeLinkKey, "DELETE", "/api/cloud/link-keys/lk-00000000", "", g.nonceN(), nil)
		deny := g.deny(id, nil)
		for name, rec := range map[string]int{"make": keyRec.Code, "allow": allow.Code, "revoke": revoke.Code, "deny": deny.Code} {
			assert.Equal(t, 403, rec, "%s with a %s key: %s", name, origin, allow.Body.String())
		}
		assert.Contains(t, allow.Body.String(), "signer_no_proof", "the guard names why")
		assert.Empty(t, g.keys(), "no key was made")
		st, _ := g.cs.LinkRequestByID(context.Background(), id, time.Now())
		assert.Equal(t, "pending", st.State, "nothing was allowed or denied")
	}
}

func TestAPairedOwnerDeviceStillSignsEveryRelayedJoinKindWithTheSwitchOff(t *testing.T) {
	g := newLinkRig(t, true)
	id := g.pending(t, "interact")
	b := newBrowser(t)
	keyRec, _ := g.makeKey(t, "Hub C", b, nil)
	assert.Equal(t, 200, keyRec.Code, keyRec.Body.String())
	assert.Equal(t, 200, g.deny(id, nil).Code)
}

// MUST 3: a view-mode owner device and a Hub person's bound device cannot Allow; and a hub-write signature is no key to any of the four.
func TestNoOtherSignatureOpensARelayedJoinKind(t *testing.T) {
	g := newLinkRig(t, true)
	id := g.pending(t, "interact")
	b := newBrowser(t)
	viewKey, viewKid := g.ownerKeyOfMode("view")
	rec := g.do(devicekey.AllowLink, "POST", "/api/cloud/link-requests/"+id+"/allow?box_pk="+b.pk, `{"cap":"view"}`, g.nonceN(), func(q *relayReq) { q.priv, q.kid = viewKey, viewKid })
	assert.NotEqual(t, 200, rec.Code, "a view-mode owner device: %s", rec.Body.String())
	rec = g.do(devicekey.AllowLink, "POST", "/api/cloud/link-requests/"+id+"/allow?box_pk="+b.pk, `{"cap":"view"}`, g.nonceN(), func(q *relayReq) { q.priv, q.kid, q.actor = g.bound, g.bndK, relayPerson })
	assert.NotEqual(t, 200, rec.Code, "a Hub person's device: %s", rec.Body.String())
	rec = g.do(devicekey.HubWrite, "POST", "/api/cloud/link-requests/"+id+"/allow?box_pk="+b.pk, `{"cap":"view"}`, g.nonceN(), nil)
	assert.NotEqual(t, 200, rec.Code, "a hub-write signature: %s", rec.Body.String())
	rec = g.do(devicekey.HubWrite, "POST", "/api/cloud/link-requests/"+id+"/deny", `{}`, g.nonceN(), nil)
	assert.NotEqual(t, 200, rec.Code, "a hub-write signature on deny: %s", rec.Body.String())
	st, _ := g.cs.LinkRequestByID(context.Background(), id, time.Now())
	assert.Equal(t, "pending", st.State)
}

// MUST 4: the kill switch. Off, all four kinds and both reads refuse as done at this computer; on again, they work.
func TestTheKillSwitchRefusesEveryRelayedJoinRouteAndBothReads(t *testing.T) {
	g := newLinkRig(t, true)
	ctx := context.Background()
	ss := store.NewSessionStore(g.d.r.db)
	id := g.pending(t, "interact")
	b := newBrowser(t)
	require.NoError(t, ss.SetSetting(ctx, "hub_relayed_join", "false"))
	keyRec, _ := g.makeKey(t, "Hub C", b, nil)
	allow := g.do(devicekey.AllowLink, "POST", "/api/cloud/link-requests/"+id+"/allow?box_pk="+b.pk, `{"cap":"view"}`, g.nonceN(), nil)
	revoke := g.do(devicekey.RevokeLinkKey, "DELETE", "/api/cloud/link-keys/lk-00000000", "", g.nonceN(), nil)
	deny := g.deny(id, nil)
	for name, rec := range map[string]int{"make": keyRec.Code, "allow": allow.Code, "revoke": revoke.Code, "deny": deny.Code, "requests": g.get("/api/cloud/link-requests", relayOwner).Code, "keys": g.get("/api/cloud/link-keys", relayOwner).Code} {
		assert.Equal(t, 403, rec, name)
	}
	assert.Contains(t, allow.Body.String(), "done at this computer")
	assert.Empty(t, g.keys())
	st, _ := g.cs.LinkRequestByID(ctx, id, time.Now())
	assert.Equal(t, "pending", st.State)

	require.NoError(t, ss.SetSetting(ctx, "hub_relayed_join", "true"))
	assert.Equal(t, 200, g.get("/api/cloud/link-requests", relayOwner).Code, "on again")
	assert.Equal(t, 200, g.deny(id, nil).Code, "on again")
}

func TestTheKillSwitchIsOnByDefaultAndItsRouteIsNeverThroughAHub(t *testing.T) {
	g := newLinkRig(t, true)
	s, err := store.NewSessionStore(g.d.r.db).GetSettings(context.Background())
	require.NoError(t, err)
	assert.Empty(t, s["hub_relayed_join"], "nothing stored: the default is on")
	assert.Equal(t, 200, g.get("/api/cloud/link-requests", relayOwner).Code, "on by default")
	rec := call(g.d.r.srv.Router(), "PUT", "/api/cloud/hub-relayed-join", `{"allow":false}`, map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.ActorHeader: relayOwner, tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: relayOwner, "Content-Type": "application/json"})
	assert.NotEqual(t, 200, rec.Code, "a Hub cannot turn it off or on: %s", rec.Body.String())
	s, _ = store.NewSessionStore(g.d.r.db).GetSettings(context.Background())
	assert.Empty(t, s["hub_relayed_join"])
}

// MUST 5: the person at the computer gets a notice for every relayed Allow and key made, naming the device, and holding no code or key.
func TestEveryRelayedAllowAndKeyLeavesANoticeAtTheComputer(t *testing.T) {
	g := newLinkRig(t, true)
	ns := g.d.r.srv.cloudHandler.NotificationStore()
	require.NotNil(t, ns, "the notice store is wired")
	b := newBrowser(t)
	keyRec, _ := g.makeKey(t, "Hub C", b, nil)
	require.Equal(t, 200, keyRec.Code, keyRec.Body.String())
	id := g.pending(t, "interact")
	allow := g.do(devicekey.AllowLink, "POST", "/api/cloud/link-requests/"+id+"/allow?box_pk="+b.pk, `{"cap":"view"}`, g.nonceN(), nil)
	require.Equal(t, 200, allow.Code, allow.Body.String())
	items, _ := ns.Since(0)
	require.Len(t, items, 2)
	for _, n := range items {
		assert.Contains(t, n.Message, "signed by Phone", "the device label")
		raw, _ := json.Marshal(n)
		assert.NotContains(t, string(raw), b.pk, "no browser key")
		assert.NotRegexp(t, `\d{8}`, string(raw), "no code")
	}
	assert.True(t, strings.Contains(items[0].Message, "key") && strings.Contains(items[1].Message, "allowed at view"), "%+v", items)
	// A refused one leaves none.
	before := len(items)
	g.deny(id, nil)
	after, _ := ns.Since(0)
	assert.Len(t, after, before, "a deny is not an allow")
}
