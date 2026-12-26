package store_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #29631 (Hub #382644): the owner pin's person is written once for a link and never replaced; a key's person id is stored with the key and never changed by adding the key again.
const (
	pinPersonA = "hub-person-v1-00112233445566778899aabbccddeeff"
	pinPersonB = "hub-person-v1-ffeeddccbbaa99887766554433221100"
)

func TestTheOwnerPinsOnePersonOnceAndNothingReplacesIt(t *testing.T) {
	ss := dkStore(t)
	ctx := context.Background()
	now := time.Now()
	got, err := ss.OwnerPersonOf(ctx, "lnk-0000000a", "hub-user-aaaa1111")
	require.NoError(t, err)
	assert.Empty(t, got)
	pinned, err := ss.PinOwnerPerson(ctx, "lnk-0000000a", "hub-user-aaaa1111", pinPersonA, now)
	require.NoError(t, err)
	assert.True(t, pinned)
	pinned, err = ss.PinOwnerPerson(ctx, "lnk-0000000a", "hub-user-aaaa1111", pinPersonA, now) // the same again: a success, no write
	require.NoError(t, err)
	assert.False(t, pinned)
	_, err = ss.PinOwnerPerson(ctx, "lnk-0000000a", "hub-user-aaaa1111", pinPersonB, now) // another person with the owner's own label: refused, never overwritten
	assert.ErrorIs(t, err, store.ErrOwnerPersonPinned)
	_, err = ss.PinOwnerPerson(ctx, "lnk-0000000a", "hub-user-bbbb2222", pinPersonA, now) // another label
	assert.ErrorIs(t, err, store.ErrOwnerPersonPinned)
	got, _ = ss.OwnerPersonOf(ctx, "lnk-0000000a", "hub-user-aaaa1111")
	assert.Equal(t, pinPersonA, got)
	got, _ = ss.OwnerPersonOf(ctx, "lnk-0000000a", "hub-user-bbbb2222")
	assert.Empty(t, got, "a pin made for another label is no pin for this one")
	got, _ = ss.OwnerPersonOf(ctx, "lnk-0000000b", "hub-user-aaaa1111")
	assert.Empty(t, got, "one row per link")
	for _, bad := range [][3]string{{"", "hub-user-aaaa1111", pinPersonA}, {"lnk-0000000c", "", pinPersonA}, {"lnk-0000000c", "hub-user-aaaa1111", ""}} {
		_, err := ss.PinOwnerPerson(ctx, bad[0], bad[1], bad[2], now)
		assert.Error(t, err)
	}
}

func TestTwoAnswersAtOncePinOneOwnerPerson(t *testing.T) {
	ss := dkStore(t)
	ctx := context.Background()
	var wg sync.WaitGroup
	results := make([]error, 2)
	pinnedN := make([]bool, 2)
	for i, p := range []string{pinPersonA, pinPersonB} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			pinnedN[i], results[i] = ss.PinOwnerPerson(ctx, "lnk-0000000a", "hub-user-aaaa1111", p, time.Now())
		}()
	}
	wg.Wait()
	wins := 0
	for i := range results {
		if results[i] == nil && pinnedN[i] {
			wins++
		}
	}
	assert.Equal(t, 1, wins, "exactly one answer pins the person")
	got, _ := ss.OwnerPersonOf(ctx, "lnk-0000000a", "hub-user-aaaa1111")
	assert.Contains(t, []string{pinPersonA, pinPersonB}, got)
}

func TestAKeysPersonIsStoredWithItAndAddingTheKeyAgainNeverChangesIt(t *testing.T) {
	ss := dkStore(t)
	ctx := context.Background()
	k := dkKey(1, store.DeviceKindDevice, store.DeviceOriginPairing)
	k.Link, k.HubUser, k.HubPerson = "lnk_1", "hub-user-0a1b2c3d", pinPersonA
	added, err := ss.AddDeviceKey(ctx, k, time.Now())
	require.NoError(t, err)
	require.True(t, added)
	k.HubPerson = pinPersonB // another person's id for the same key
	added, err = ss.AddDeviceKey(ctx, k, time.Now())
	require.NoError(t, err)
	assert.False(t, added)
	got, err := ss.ActiveDeviceKey(ctx, k.KID, time.Now())
	require.NoError(t, err)
	assert.Equal(t, pinPersonA, got.HubPerson)
	legacy := dkKey(2, store.DeviceKindDevice, store.DeviceOriginPairing)
	legacy.Link, legacy.HubUser = "lnk_1", "hub-user-0a1b2c3d"
	_, err = ss.AddDeviceKey(ctx, legacy, time.Now())
	require.NoError(t, err)
	got, _ = ss.ActiveDeviceKey(ctx, legacy.KID, time.Now())
	assert.Empty(t, got.HubPerson, "a key made without a person has none, and nothing backfills it")
}
