package devicekey

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/store"
)

// Task #29631 (Hub #382697): the v4 rule alone, on its own table. A key signs for a person only if its own person, the signed one and the stamp's are the same id; an owner key also needs the link's pin to name them.
func TestThePersonRuleOfAV4KindOnItsOwnTable(t *testing.T) {
	const a, b = "hub-person-v1-00112233445566778899aabbccddeeff", "hub-person-v1-ffeeddccbbaa99887766554433221100"
	ok := func(Relayed, store.DeviceKey) error { return nil }
	bound := func(p string) store.DeviceKey {
		return store.DeviceKey{Link: "lnk_1", HubUser: "hub-user-0a1b2c3d", HubPerson: p}
	}
	owner := func(p string) store.DeviceKey {
		return store.DeviceKey{Link: store.PairOwner, HubUser: store.PairOwner, HubPerson: p}
	}
	for _, tc := range []struct {
		name         string
		key          store.DeviceKey
		signed, stmp string
		pin          string
		want         error
	}{
		{"bound, all the same person", bound(a), a, a, "", nil},
		{"bound, key has none (legacy)", bound(""), a, a, "", ErrOutsidePair},
		{"bound, key is another person's", bound(b), a, a, "", ErrOutsidePair},
		{"bound, signed for another person than the stamp", bound(a), b, a, "", ErrOutsidePair},
		{"bound, no person signed", bound(a), "", a, "", ErrOutsidePair},
		{"owner, key, stamp and pin the same", owner(a), a, a, a, nil},
		{"owner, no pin", owner(a), a, a, "", ErrOutsidePair},
		{"owner, pin names another person", owner(a), a, a, b, ErrOutsidePair},
		{"owner, key has none, pin names the stamp's", owner(""), a, a, a, ErrOutsidePair},
	} {
		got := personAuthorizer(RelayedRequest{HubPerson: tc.stmp, PinPerson: tc.pin}, ok)(Relayed{Kind: PersonSelfNameID, HubPerson: tc.signed}, tc.key)
		assert.Equal(t, tc.want, got, tc.name)
	}
	// a kind that is not v4 is not asked
	assert.NoError(t, personAuthorizer(RelayedRequest{}, ok)(Relayed{Kind: HubWrite}, bound("")))
}
