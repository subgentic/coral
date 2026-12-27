package cloud

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
)

// Task #29671 (rev 2 of #29665, Hub #383168): the real Manager, AllowPairBrowser and the poll, over the real SQLite store. The browser side is rebuilt here from the secret the link carried, never from what the answer says.

func readAs(t *testing.T, r *pairingRig, b browserAnswer, link string, stamp PairStamp) (PairAnswerResult, error) {
	t.Helper()
	return r.m.AnswerPairBrowserStamped(link, b.code, b.label, b.a, stamp)
}

// browserChecks is what a browser does with an ok answer: it recomputes every MAC from its own values and compares.
func browserChecks(t *testing.T, r *pairingRig, b browserAnswer, link string, res PairAnswerResult, expected string) (reply, bind, commit bool) {
	t.Helper()
	pub := r.key.Pub()
	reply = string(res.Reply) == string(devicekey.ReplyMAC(b.secret, b.code, b.pk, pub))
	require.NotNil(t, res.Bind)
	assert.Equal(t, link, res.Bind.Link)
	assert.Equal(t, r.key.Computer(), res.Computer, "the computer id is the hash of the computer key")
	in := devicekey.PairBindInput{UserCode: b.code, PK: b.pk, ComputerPub: pub, Computer: res.Computer, Link: res.Bind.Link, Person: expected}
	want, err := devicekey.PairBindMAC(b.secret, in, res.Bind.PersonBound, res.Bind.PersonCommit)
	require.NoError(t, err)
	bind = string(want) == string(res.Bind.BindMAC)
	if res.Bind.PersonBound {
		c, err := devicekey.PairPersonCommit(b.secret, in)
		require.NoError(t, err)
		commit = string(c) == string(res.Bind.PersonCommit)
	}
	return
}

func TestAnOwnersAllowedPairingIsPersonBoundAndTheBrowserCanCheckEveryMAC(t *testing.T) {
	r, _ := ownerRig(t)
	ctx := context.Background()
	b, link := answerStamped(t, r, PairStamp{Label: pairOwnerLabel, Person: pairPersonOne})
	require.NoError(t, r.m.AllowPairBrowser(ctx, "", false))
	res, err := readAs(t, r, b, link, PairStamp{Label: pairOwnerLabel, Person: pairPersonOne})
	require.NoError(t, err)
	require.Equal(t, "ok", res.State)
	require.True(t, res.Bind.PersonBound)
	require.Len(t, res.Bind.PersonCommit, 32)
	reply, bind, commit := browserChecks(t, r, b, link, res, pairPersonOne)
	assert.True(t, reply && bind && commit, "reply_mac, bind_mac and person_commit all verify against the expected person")
	// another expected person: the commitment does not verify
	_, _, commit = browserChecks(t, r, b, link, res, pairPersonTwo)
	assert.False(t, commit, "the commitment is to the exact stored person")
	p, ok := r.personOf(t, b.a.KID)
	require.True(t, ok)
	assert.Equal(t, pairPersonOne, p)
}

func TestEveryOtherPairingIsNotBoundAndCarriesNoCommitment(t *testing.T) {
	cases := map[string]PairStamp{
		"a guest (another label)":  {Label: "hub-user-bbbb2222", Person: pairPersonTwo}, // also what a label that is not the link's owner label is
		"unstamped":                {},
		"a label with no person":   {Label: pairOwnerLabel},
		"an id of another version": {Label: pairOwnerLabel, Person: "hub-person-v2-00112233445566778899aabbccddeeff"},
	}
	for name, stamp := range cases {
		r, _ := ownerRig(t)
		b, link := answerStamped(t, r, stamp)
		require.NoError(t, r.m.AllowPairBrowser(context.Background(), "", false), name)
		res, err := readAs(t, r, b, link, stamp)
		require.NoError(t, err, name)
		require.Equal(t, "ok", res.State, name)
		assert.False(t, res.Bind.PersonBound, name)
		assert.Nil(t, res.Bind.PersonCommit, name)
		reply, bind, _ := browserChecks(t, r, b, link, res, pairPersonOne)
		assert.True(t, reply && bind, name+": still authenticated, as not bound")
	}
}

func TestAKeyAlreadyListedBeforeIsNotBoundEvenThoughAPersonWasStamped(t *testing.T) {
	r, _ := ownerRig(t)
	ctx := context.Background()
	v, err := r.m.StartPairBrowser(ctx)
	require.NoError(t, err)
	link, _ := r.m.linkForTunnel(ctx)
	b := answerFor(t, v, "My Phone", nil)
	_, err = r.ss.AddDeviceKey(ctx, store.DeviceKey{KID: b.a.KID, PK: b.pk, Label: "My Phone", Mode: "view", Origin: store.DeviceOriginBootstrap, Kind: store.DeviceKindDevice, Link: store.PairOwner, HubUser: store.PairOwner}, r.m.o.Now())
	require.NoError(t, err)
	stamp := PairStamp{Label: pairOwnerLabel, Person: pairPersonOne}
	_, err = readAs(t, r, b, link.LinkID, stamp)
	require.NoError(t, err)
	require.NoError(t, r.m.AllowPairBrowser(ctx, "", false))
	res, err := readAs(t, r, b, link.LinkID, stamp)
	require.NoError(t, err)
	require.Equal(t, "ok", res.State)
	assert.False(t, res.Bind.PersonBound, "a person was resolved from the stamp, but the stored key holds none")
	assert.Nil(t, res.Bind.PersonCommit)
}

func TestAPollByAnotherAskerIsRefusedWithoutConsumingTheAnswerAndTheRightOneReadsItOnce(t *testing.T) {
	r, _ := ownerRig(t)
	owner := PairStamp{Label: pairOwnerLabel, Person: pairPersonOne}
	b, link := answerStamped(t, r, owner)
	require.NoError(t, r.m.AllowPairBrowser(context.Background(), "", false))
	for name, other := range map[string]PairStamp{"another person": {Label: pairOwnerLabel, Person: pairPersonTwo}, "another label": {Label: "hub-user-bbbb2222", Person: pairPersonOne}, "no stamp": {}, "a longer person": {Label: pairOwnerLabel, Person: pairPersonOne + "0"}} {
		_, err := readAs(t, r, b, link, other)
		assert.ErrorIs(t, err, devicekey.ErrPairingMAC, name)
	}
	res, err := readAs(t, r, b, link, owner)
	require.NoError(t, err)
	require.Equal(t, "ok", res.State)
	assert.True(t, res.Bind.PersonBound, "the refused polls did not use the answer up")
	_, err = readAs(t, r, b, link, owner)
	assert.ErrorIs(t, err, devicekey.ErrPairingMAC, "read once: the second read gets nothing")
}

func TestAnEmptyHeldPersonIsNeverBoundWhateverThePollCarries(t *testing.T) {
	r, _ := ownerRig(t)
	b, link := answerStamped(t, r, PairStamp{Label: pairOwnerLabel})
	require.NoError(t, r.m.AllowPairBrowser(context.Background(), "", false))
	res, err := readAs(t, r, b, link, PairStamp{Label: pairOwnerLabel, Person: pairPersonOne})
	require.NoError(t, err)
	require.Equal(t, "ok", res.State)
	assert.False(t, res.Bind.PersonBound)
	assert.Nil(t, res.Bind.PersonCommit)
}

func TestARestartBetweenAllowAndPollFailsClosed(t *testing.T) {
	r, _ := ownerRig(t)
	owner := PairStamp{Label: pairOwnerLabel, Person: pairPersonOne}
	b, link := answerStamped(t, r, owner)
	require.NoError(t, r.m.AllowPairBrowser(context.Background(), "", false))
	fresh := r.e.manager(r.e.hub.srv.URL) // a new process: the answer lived in memory only
	fresh.o.Devices, fresh.o.ComputerKey = r.ss, r.key
	res, err := fresh.AnswerPairBrowserStamped(link, b.code, b.label, b.a, owner)
	assert.ErrorIs(t, err, devicekey.ErrPairingMAC)
	assert.NotEqual(t, "ok", res.State)
}

// between is a key list that changes the row between the insert and the re-read.
type between struct {
	DeviceKeys
	do func(k store.DeviceKey) (store.DeviceKey, error)
	ss *store.SessionStore
}

func (b between) PinOwnerPerson(ctx context.Context, link, hubUser, person string, now time.Time) (bool, error) {
	return b.ss.PinOwnerPerson(ctx, link, hubUser, person, now)
}

func (b between) ActiveDeviceKey(ctx context.Context, kid string, now time.Time) (store.DeviceKey, error) {
	k, err := b.DeviceKeys.ActiveDeviceKey(ctx, kid, now)
	if err != nil {
		return k, err
	}
	return b.do(k)
}

func TestAKeyChangedBetweenInsertAndReReadIsNotBound(t *testing.T) {
	owner := PairStamp{Label: pairOwnerLabel, Person: pairPersonOne}
	for name, change := range map[string]func(*pairingRig) func(store.DeviceKey) (store.DeviceKey, error){
		"removed": func(r *pairingRig) func(store.DeviceKey) (store.DeviceKey, error) {
			return func(k store.DeviceKey) (store.DeviceKey, error) {
				require.NoError(t, r.ss.RemoveDeviceKey(context.Background(), k.KID, store.DeviceRemoved, r.m.o.Now()))
				return r.ss.ActiveDeviceKey(context.Background(), k.KID, r.m.o.Now())
			}
		},
		"removed_at set on the row": func(*pairingRig) func(store.DeviceKey) (store.DeviceKey, error) {
			return func(k store.DeviceKey) (store.DeviceKey, error) { k.RemovedAt = 1; return k, nil }
		},
		"not the owner pair": func(*pairingRig) func(store.DeviceKey) (store.DeviceKey, error) {
			return func(k store.DeviceKey) (store.DeviceKey, error) { k.Link = "lnk-aaaaaaaa"; return k, nil }
		},
		"person differs": func(*pairingRig) func(store.DeviceKey) (store.DeviceKey, error) {
			return func(k store.DeviceKey) (store.DeviceKey, error) { k.HubPerson = pairPersonTwo; return k, nil }
		},
		"no person": func(*pairingRig) func(store.DeviceKey) (store.DeviceKey, error) {
			return func(k store.DeviceKey) (store.DeviceKey, error) { k.HubPerson = ""; return k, nil }
		},
	} {
		r, _ := ownerRig(t)
		b, link := answerStamped(t, r, owner)
		r.m.o.Devices = between{DeviceKeys: r.ss, ss: r.ss, do: change(r)}
		require.NoError(t, r.m.AllowPairBrowser(context.Background(), "", false), name)
		res, err := readAs(t, r, b, link, owner)
		require.NoError(t, err, name)
		require.Equal(t, "ok", res.State, name)
		assert.False(t, res.Bind.PersonBound, name)
		assert.Nil(t, res.Bind.PersonCommit, name)
	}
}

func TestTheSignalLeavesNoPersonOrMACInTheLog(t *testing.T) {
	r, _ := ownerRig(t)
	b, link := answerStamped(t, r, PairStamp{Label: pairOwnerLabel, Person: pairPersonOne})
	require.NoError(t, r.m.AllowPairBrowser(context.Background(), "", false))
	res, err := readAs(t, r, b, link, PairStamp{Label: pairOwnerLabel, Person: pairPersonOne})
	require.NoError(t, err)
	require.True(t, res.Bind.PersonBound)
	assert.NotContains(t, r.e.logs.String(), pairPersonOne, "the raw person is never logged")
	assert.NotContains(t, r.e.logs.String(), b64u.EncodeToString(res.Bind.BindMAC))
	assert.NotContains(t, r.e.logs.String(), b64u.EncodeToString(res.Bind.PersonCommit))
}
