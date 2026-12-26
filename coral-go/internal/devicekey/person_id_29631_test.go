package devicekey_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
)

// Task #29631 (Hub #382644): a key holds a Hub person's 128-bit id only from an approving key's or a passkey's own row; an approver with none leaves the new key label-only; nothing converts a key.
const (
	personOne = "hub-person-v1-00112233445566778899aabbccddeeff"
	personTwo = "hub-person-v1-ffeeddccbbaa99887766554433221100"
)

func (r *rig) addPairedPerson(s signer, mode, link, hubUser, person string) {
	r.t.Helper()
	raw, _ := b64.DecodeString(s.pk)
	_, err := r.ss.AddDeviceKey(context.Background(), store.DeviceKey{KID: s.kid, PK: raw, Label: "dev", Mode: mode, Origin: store.DeviceOriginPairing, Kind: store.DeviceKindDevice, Link: link, HubUser: hubUser, HubPerson: person}, t0.Add(-time.Hour))
	require.NoError(r.t, err)
}

func (r *rig) personOfKey(kid string) string {
	k, ok := r.listed(kid)
	require.True(r.t, ok)
	return k.HubPerson
}

func TestAKeyApprovedByAKeyWithAPersonTakesThatPersonAndOneApprovedByAKeyWithNoneTakesNone(t *testing.T) {
	r := newRig(t)
	withPerson, label := newSigner(t), newSigner(t)
	r.addPairedPerson(withPerson, "interact", linkA, userA, personOne)
	r.addPaired(label, "interact", linkA, userA) // the same pair, no person id
	t1, t2 := newSigner(t), newSigner(t)
	require.NoError(t, r.handleOn(linkA, r.approve(withPerson, t1, "view"), withPerson))
	require.NoError(t, r.handleOn(linkA, r.approve(label, t2, "view"), label))
	assert.Equal(t, personOne, r.personOfKey(t1.kid), "inherited from the approving row, which the computer verified")
	assert.Empty(t, r.personOfKey(t2.kid), "a label-only approver makes a label-only key: no person is ever guessed")
}

func TestAPasskeyTrustedByAKeyWithAPersonCarriesThePersonToTheKeysItCertifies(t *testing.T) {
	r := newRig(t)
	a := newSigner(t)
	r.addPairedPerson(a, "interact", linkA, userA, personTwo)
	f := fixture(t)
	m := r.msg(devicekey.TrustPasskey, a)
	m.PasskeyPK, m.Label = f.passkeyPK, "Phone"
	require.NoError(t, r.handleOn(linkA, m, a))
	assert.Equal(t, personTwo, r.personOfKey(kidOf(f.passkeyPK)))
}

func TestAnExistingKeyNeverGainsAPersonFromAnApprovalOrAPairing(t *testing.T) {
	r := newRig(t)
	approver, existing, listed := newSigner(t), newSigner(t), newSigner(t)
	r.addPairedPerson(approver, "interact", linkA, userA, personOne)
	r.addPaired(existing, "view", linkA, userA) // a legacy key
	assert.Empty(t, r.personOfKey(existing.kid), "a key made without a person has none, and an approver's person does not reach it")
	// and a pairing for an owner key already listed (a bootstrap key) does not put a person on it either
	r.add(listed, "view", store.DeviceOriginBootstrap, store.DeviceKindDevice)
	raw, _ := b64.DecodeString(listed.pk)
	require.NoError(t, devicekey.AddPairedKeyFor(context.Background(), r.ss, listed.kid, raw, "dev", "view", personTwo, t0))
	assert.Empty(t, r.personOfKey(listed.kid))
}

func TestAV4TextNamesTheIdAndOnlyAKnownVersionOfIt(t *testing.T) {
	f := fixture(t)
	m := f.relayed(devicekey.PersonSelfNameID, `{"name":"Dana Kim"}`)
	c, err := m.Canonical()
	require.NoError(t, err)
	assert.Contains(t, string(c), `"link":"lnk_1","hub_person":"`+m.HubPerson+`","hub_user":"hub-user-0a1b2c3d","method"`, "the id before the label, both signed")
	back, err := devicekey.ParseRelayed(devicekey.PersonSelfNameID, c)
	require.NoError(t, err)
	assert.Equal(t, m, back)
	assert.Contains(t, string(devicekey.RelayedSigningInput(devicekey.PersonSelfNameID, c)), "coral-hub/device-keys/4/person-self-name-id\x00{")
	assert.Contains(t, string(devicekey.RelayedSigningInput(devicekey.SendToAgent, c)), "coral-hub/device-keys/3/send-to-agent\x00", "the v3 label is unchanged")
	for name, bad := range map[string]string{"unknown version": "hub-person-v2-0123456789abcdef0123456789abcdef", "short": "hub-person-v1-0123", "none": "", "label": "hub-user-0a1b2c3d", "upper case": "hub-person-v1-0123456789ABCDEF0123456789abcdef"} {
		x := m
		x.HubPerson = bad
		_, err := x.Canonical()
		assert.ErrorIs(t, err, devicekey.ErrBadForm, name)
	}
	v3 := f.relayed(devicekey.SendToAgent, "{}")
	v3.HubPerson = m.HubPerson
	_, err = v3.Canonical()
	assert.ErrorIs(t, err, devicekey.ErrBadForm, "a v3 kind names no person")
	_, err = devicekey.ParseRelayed(devicekey.PersonSelfNameID, []byte(strings.Replace(string(c), `"hub_person":"`+m.HubPerson+`","hub_user"`, `"hub_user"`, 1)))
	assert.ErrorIs(t, err, devicekey.ErrBadForm, "a v4 text without the id is not one")
	assert.False(t, relayedKindStillThere("person-self-name"), "the unreleased v3 kind and rebind-person are gone")
	assert.False(t, relayedKindStillThere("rebind-person"))
}

func relayedKindStillThere(name string) bool {
	for _, k := range devicekey.RelayedKinds {
		if string(k) == name {
			return true
		}
	}
	return false
}
