package server

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #29611 (Hub #382390) and #29631 (Hub #382644): a Hub person's PUT /api/people/me/name always needs a verified v4 device signature (kind person-self-name-id) bound to the route, the body, the link, the label and the
// person's 128-bit id, with hub_require_trusted_device off as well as on; and the key that signs holds that same person.
func TestAHubPersonSelfNamePutAlwaysNeedsASignatureBoundToItsRouteBodyAndPerson(t *testing.T) {
	g := newRelayRig(t)
	ctx := t.Context()
	ss := store.NewSessionStore(g.d.r.db)
	const target = "/api/people/me/name"
	const body = `{"name":"Dana Kim"}`
	h := g.d.r.srv.Router()
	base := relayReq{kind: devicekey.PersonSelfNameID, method: "PUT", target: target, body: body, priv: g.boundP, kid: g.bndPK, actor: relayPerson}
	for _, on := range []bool{false, true} {
		name := map[bool]string{false: "switch off", true: "switch on"}[on]
		require.NoError(t, ss.SetSetting(ctx, routes.HubRequireTrustedDeviceSetting, map[bool]string{false: "false", true: "true"}[on]))

		// unsigned: no Coral-Device-* headers
		hdr := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.ActorHeader: relayPerson, tunnel.PersonHeader: relayPersonID, "Content-Type": "application/json"}
		rec := call(h, "PUT", target, body, hdr)
		assert.Equal(t, 403, rec.Code, name+": "+rec.Body.String())
		assert.Equal(t, "device_required", relayCode(rec), name+": unsigned is refused with the switch's own code")

		// tampered body: signed one text, arrived another
		q := base
		other := `{"name":"Dana Kin"}` // one byte different
		q.signed = &other
		assert.Equal(t, "bad_signature", relayCode(g.signed(q)), name+": a body that is not the signed one")
		q = base
		q.body = body + "\n" // a trailing newline is a different body
		signedBody := body
		q.signed = &signedBody
		assert.Equal(t, "bad_signature", relayCode(g.signed(q)), name+": a trailing newline")
		// the generic hub-write kind never signs a route that has its own kind
		q = base
		q.kind = devicekey.HubWrite
		assert.NotEmpty(t, relayCode(g.signed(q)), name+": hub-write on PUT /api/people/me/name")
		// another method signed, sent as PUT
		assert.NotEmpty(t, relayCode(g.signedAs(base, "POST")), name+": a signature for another method")
		// another kind's signature for this route
		q = base
		q.kind = devicekey.SendToAgent
		assert.NotEmpty(t, relayCode(g.signed(q)), name+": a signature of another kind")
		// another path signed
		q = base
		q.signTgt = "/api/people/me"
		assert.NotEmpty(t, relayCode(g.signed(q)), name+": a signature for another route")
		// the person-self-name-id kind on another route
		q = base
		q.target, q.method = "/api/settings/git-diff-mode", "PUT"
		if on { // with the switch off a route no kind lists ignores the headers, as it always did; with it on the route wants hub-write
			assert.NotEmpty(t, relayCode(g.signed(q)), name+": the kind signs nothing but its own route")
		}
		// the signed text names another person than the stamp does, and another than the key's
		q = base
		q.signPer = relayOtherPersonID
		assert.Equal(t, "bad_signature", relayCode(g.signed(q)), name+": a signature made for another person's id")
	}
	// the valid one is taken with the switch off or on
	for _, on := range []bool{false, true} {
		require.NoError(t, ss.SetSetting(ctx, routes.HubRequireTrustedDeviceSetting, map[bool]string{false: "false", true: "true"}[on]))
		rec := g.signed(base)
		assert.Equal(t, 200, rec.Code, rec.Body.String())
		assert.Empty(t, relayCode(rec))
		base.nonce = "" // a fresh nonce for the second pass
	}
	// a stamp-less local PUT is not a Hub person
	rec := call(h, "PUT", target, body, map[string]string{"Content-Type": "application/json"})
	assert.Equal(t, 403, rec.Code, rec.Body.String())
}

// Hub #382660/#382697: two accounts that share a short label on one link are two people. A key that holds no person id (every key made before the id) is refused outside_pair for any person's stamp, the label never
// being enough; the key of one person never signs for the other; a key made with the person's id is the positive control.
func TestTwoAccountsWithOneShortLabelNeverConvertALegacyKeyAndKeepTheirOwnKeys(t *testing.T) {
	g := newRelayRig(t)
	const target = "/api/people/me/name"
	const body = `{"name":"Dana Kim"}`
	legacy := relayReq{kind: devicekey.PersonSelfNameID, method: "PUT", target: target, body: body, priv: g.bound, kid: g.bndK, actor: relayPerson} // bound to (link, label), no person id
	for _, person := range []string{relayPersonID, relayOtherPersonID} {
		q := legacy
		q.person = person
		rec := g.signed(q)
		assert.Equal(t, "outside_pair", relayCode(rec), "a label-only key never signs for "+person)
		assert.Equal(t, 403, rec.Code)
	}
	// the key of the first account, held for its id, does not sign for the second account, with the same label
	q := relayReq{kind: devicekey.PersonSelfNameID, method: "PUT", target: target, body: body, priv: g.boundP, kid: g.bndPK, actor: relayPerson, person: relayOtherPersonID}
	assert.Equal(t, "outside_pair", relayCode(g.signed(q)), "another person's id on the same label")
	// positive control: the key made with the person's id signs for that person
	q.person = relayPersonID
	rec := g.signed(q)
	assert.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Empty(t, relayCode(rec))
}

// A legacy owner key stays refused after a new owner key has pinned a person on the same link (Hub #382697): the pin alone never qualifies it, and its other actions still work.
func TestALegacyOwnerKeyIsStillRefusedAfterANewOwnerKeyPinsThePerson(t *testing.T) {
	g := newRelayRig(t)
	const target = "/api/people/me/name"
	const body = `{"name":"Owen Ray"}`
	newKey := relayReq{kind: devicekey.PersonSelfNameID, method: "PUT", target: target, body: body, priv: g.ownerP, kid: g.ownPK, actor: relayOwner, person: relayOwnerPersonID}
	rec := g.signed(newKey)
	assert.Equal(t, 200, rec.Code, rec.Body.String()) // the new owner key holds the id and the pin names the same person
	assert.Empty(t, relayCode(rec))
	legacy := newKey
	legacy.priv, legacy.kid, legacy.nonce = g.owner, g.ownK, ""
	rec = g.signed(legacy)
	assert.Equal(t, "outside_pair", relayCode(rec), "a link-wide pin alone never qualifies an old owner key")
	assert.Equal(t, 403, rec.Code)
	// the owner's other actions on the legacy key are unchanged
	send := relayReq{kind: devicekey.SendToAgent, method: "POST", target: "/api/sessions/live/agent1/send", body: `{"text":"hi"}`, priv: g.owner, kid: g.ownK, actor: relayOwner}
	assert.Empty(t, relayCode(g.signed(send)), "the legacy owner key still signs what it signed before")
	// an owner key that holds another person's id, signing for that person, is refused: the pin names the owner's person only
	other, otherKid := g.addKeyPerson(store.PairOwner, store.PairOwner, relayOtherPersonID)
	stray := newKey
	stray.priv, stray.kid, stray.nonce, stray.person = other, otherKid, "", relayOtherPersonID
	recS := g.signed(stray)
	assert.Equal(t, "outside_pair", relayCode(recS), "the key and the stamp agree, the link's pin does not: "+recS.Body.String())
	// and a new owner key whose person is not the pinned one is refused
	elsewhere := newKey
	elsewhere.nonce, elsewhere.person = "", relayOtherPersonID
	assert.Equal(t, "outside_pair", relayCode(g.signed(elsewhere)), "the pin names the owner's person only")
}

// A stamp with no person id (an old Hub, a version this computer does not know) is 403 person_id_required, signed or not; the 8-hex label is never a stand-in.
func TestAStampWithoutAKnownPersonIdIsRefusedPersonIDRequired(t *testing.T) {
	g := newRelayRig(t)
	const target = "/api/people/me/name"
	const body = `{"name":"Dana Kim"}`
	h := g.d.r.srv.Router()
	rec := call(h, "PUT", target, body, map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.ActorHeader: relayPerson, "Content-Type": "application/json"})
	assert.Equal(t, 403, rec.Code)
	assert.Contains(t, rec.Body.String(), "person_id_required")
	for name, id := range map[string]string{"an unknown version": "hub-person-v2-00112233445566778899aabbccddeeff", "a short one": "hub-person-v1-0011", "upper case": "hub-person-v1-00112233445566778899AABBCCDDEEFF"} {
		hdr := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.ActorHeader: relayPerson, tunnel.PersonHeader: id, "Content-Type": "application/json"}
		rec := call(h, "PUT", target, body, hdr)
		assert.Equal(t, 403, rec.Code, name)
		assert.Contains(t, rec.Body.String(), "person_id_required", name)
	}
	_ = context.Background()
}
