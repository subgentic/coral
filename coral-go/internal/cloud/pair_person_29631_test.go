package cloud

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #29631 (Hub #382644): a pairing's first key holds a person's 128-bit id only from the stamp held with the first answer, only when that stamp's label is the link's confirmed owner label, and the owner pin takes
// the person once. A body, a later answer or another label never changes it.
const (
	pairOwnerLabel = "hub-user-aaaa1111"
	pairPersonOne  = "hub-person-v1-00112233445566778899aabbccddeeff"
	pairPersonTwo  = "hub-person-v1-ffeeddccbbaa99887766554433221100"
)

func ownerRig(t *testing.T) (*pairingRig, string) {
	t.Helper()
	r := connectedRig(t)
	ctx := context.Background()
	sid, err := r.m.o.Store.ServerID(ctx)
	require.NoError(t, err)
	ok, err := r.m.o.Store.PinOwnerUser(ctx, sid, pairOwnerLabel)
	require.NoError(t, err)
	require.True(t, ok)
	_, link := startPair(t, r)
	_ = link
	return r, link
}

func (r *pairingRig) personOf(t *testing.T, kid string) (string, bool) {
	t.Helper()
	for _, k := range r.listed(t) {
		if k.KID == kid {
			return k.HubPerson, true
		}
	}
	return "", false
}

func answerStamped(t *testing.T, r *pairingRig, stamp PairStamp) (browserAnswer, string) {
	t.Helper()
	v, err := r.m.StartPairBrowser(context.Background())
	require.NoError(t, err)
	link, err := r.m.linkForTunnel(context.Background())
	require.NoError(t, err)
	b := answerFor(t, v, "My Phone", nil)
	res, err := r.m.AnswerPairBrowserStamped(link.LinkID, b.code, b.label, b.a, stamp)
	require.NoError(t, err)
	require.Equal(t, "pending", res.State)
	return b, link.LinkID
}

func TestTheOwnersFirstKeyHoldsThePersonOfTheHeldStampAndThePinTakesItOnce(t *testing.T) {
	r, _ := ownerRig(t)
	ctx := context.Background()
	b, link := answerStamped(t, r, PairStamp{Label: pairOwnerLabel, Person: pairPersonOne})
	// a later answer for the same hold with another stamp changes nothing that is held
	res, err := b.askStamped(r.m, link, PairStamp{Label: pairOwnerLabel, Person: pairPersonTwo})
	require.NoError(t, err)
	assert.Equal(t, "pending", res.State)
	require.NoError(t, r.m.AllowPairBrowser(ctx, "", false))
	p, ok := r.personOf(t, b.a.KID)
	require.True(t, ok)
	assert.Equal(t, pairPersonOne, p, "the stamp held with the first answer, not the later one")
	pinned, err := r.ss.OwnerPersonOf(ctx, link, pairOwnerLabel)
	require.NoError(t, err)
	assert.Equal(t, pairPersonOne, pinned)
	k := r.listed(t)[0]
	assert.Equal(t, store.PairOwner, k.Link, "still the owner's key")
	assert.Equal(t, store.PairOwner, k.HubUser)
}

func TestAnAnswerWithNoPersonStampPairsLabelOnlyAndPinsNothing(t *testing.T) {
	r, _ := ownerRig(t)
	ctx := context.Background()
	for name, stamp := range map[string]PairStamp{"no stamp": {}, "label only": {Label: pairOwnerLabel}, "an id of an unknown version": {Label: pairOwnerLabel, Person: "hub-person-v2-00112233445566778899aabbccddeeff"}} {
		b, link := answerStamped(t, r, stamp)
		require.NoError(t, r.m.AllowPairBrowser(ctx, "", false), name)
		p, ok := r.personOf(t, b.a.KID)
		require.True(t, ok, name)
		assert.Empty(t, p, name+": it pairs as before and cannot sign a person's name")
		pinned, _ := r.ss.OwnerPersonOf(ctx, link, pairOwnerLabel)
		assert.Empty(t, pinned, name)
		_, _ = b.ask(r.m, link) // read the reply, which ends the pairing
	}
}

func TestAnAnswerWhoseLabelIsNotTheOwnersGetsNoPersonAndNoPin(t *testing.T) {
	r, _ := ownerRig(t)
	ctx := context.Background()
	b, link := answerStamped(t, r, PairStamp{Label: "hub-user-bbbb2222", Person: pairPersonTwo})
	require.NoError(t, r.m.AllowPairBrowser(ctx, "", false))
	p, ok := r.personOf(t, b.a.KID)
	require.True(t, ok)
	assert.Empty(t, p)
	pinned, _ := r.ss.OwnerPersonOf(ctx, link, "hub-user-bbbb2222")
	assert.Empty(t, pinned)
	pinned, _ = r.ss.OwnerPersonOf(ctx, link, pairOwnerLabel)
	assert.Empty(t, pinned)
}

func TestAnotherPersonWithTheOwnersLabelCannotTakeThePinOnceItIsSet(t *testing.T) {
	r, _ := ownerRig(t)
	ctx := context.Background()
	b1, link := answerStamped(t, r, PairStamp{Label: pairOwnerLabel, Person: pairPersonOne})
	require.NoError(t, r.m.AllowPairBrowser(ctx, "", false))
	_, _ = b1.ask(r.m, link)
	b2, _ := answerStamped(t, r, PairStamp{Label: pairOwnerLabel, Person: pairPersonTwo}) // the same label, another account
	require.NoError(t, r.m.AllowPairBrowser(ctx, "", false))
	p1, _ := r.personOf(t, b1.a.KID)
	p2, ok := r.personOf(t, b2.a.KID)
	require.True(t, ok)
	assert.Equal(t, pairPersonOne, p1)
	assert.Empty(t, p2, "the second key is label-only: the pin was not replaced")
	pinned, _ := r.ss.OwnerPersonOf(ctx, link, pairOwnerLabel)
	assert.Equal(t, pairPersonOne, pinned)
}

func TestPairingAKeyThatIsAlreadyListedNeverPutsAPersonOnIt(t *testing.T) {
	r, _ := ownerRig(t)
	ctx := context.Background()
	v, err := r.m.StartPairBrowser(ctx)
	require.NoError(t, err)
	link, _ := r.m.linkForTunnel(ctx)
	b := answerFor(t, v, "My Phone", nil)
	// the same key was listed before (label-only)
	_, err = r.ss.AddDeviceKey(ctx, store.DeviceKey{KID: b.a.KID, PK: b.pk, Label: "My Phone", Mode: "view", Origin: store.DeviceOriginBootstrap, Kind: store.DeviceKindDevice, Link: store.PairOwner, HubUser: store.PairOwner}, r.m.o.Now())
	require.NoError(t, err)
	_, err = r.m.AnswerPairBrowserStamped(link.LinkID, b.code, b.label, b.a, PairStamp{Label: pairOwnerLabel, Person: pairPersonOne})
	require.NoError(t, err)
	require.NoError(t, r.m.AllowPairBrowser(ctx, "", false))
	p, ok := r.personOf(t, b.a.KID)
	require.True(t, ok)
	assert.Empty(t, p, "nothing converts a key that was already there")
}

func (b browserAnswer) askStamped(m *Manager, link string, s PairStamp) (PairAnswerResult, error) {
	return m.AnswerPairBrowserStamped(link, b.code, b.label, b.a, s)
}
