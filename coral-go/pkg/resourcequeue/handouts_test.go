package resourcequeue

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func testServers() Resource {
	return Resource{Key: "test-servers", Slots: 4, Handouts: []Handout{
		{Name: "port", Kind: HandoutRange, From: 8450, To: 8489, Each: 10},
		{Name: "folder", Kind: HandoutTemplate, Template: "/tmp/ts-{slot}"},
		{Name: "seat", Kind: HandoutList, List: []string{"a", "b", "c", "d"}},
	}}
}

func TestEachSlotIsHandedItsOwnPortsFolderAndName(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(testServers()))
	r1 := claim(t, q, "test-servers", "a1", 0)
	r2 := claim(t, q, "test-servers", "a2", 0)
	require.True(t, r1.Granted && r2.Granted)
	assert.Equal(t, []HandoutValue{{Name: "port", Kind: "range", From: 8450, To: 8459}, {Name: "folder", Kind: "template", Value: "/tmp/ts-1"}, {Name: "seat", Kind: "list", Value: "a"}}, r1.Entry.Handouts)
	assert.Equal(t, "port 8460-8469, folder /tmp/ts-2, seat b", HandoutWords(r2.Entry.Handouts))
	assert.Equal(t, map[string]string{"CORAL_HANDOUT_PORT_FROM": "8460", "CORAL_HANDOUT_PORT_TO": "8469", "CORAL_HANDOUT_FOLDER": "/tmp/ts-2", "CORAL_HANDOUT_SEAT": "b"}, HandoutEnv(r2.Entry.Handouts))
}

func TestAFreedSlotIsHandedToTheNextHolderWithItsOwnValues(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(testServers()))
	claim(t, q, "test-servers", "a1", 0)
	claim(t, q, "test-servers", "a2", 0)
	claim(t, q, "test-servers", "a3", 0)
	require.NoError(t, q.Release("test-servers", "a2"))
	r := claim(t, q, "test-servers", "a4", 0)
	assert.Equal(t, 2, r.Entry.Slot, "the lowest free slot")
	assert.Equal(t, "port 8460-8469, folder /tmp/ts-2, seat b", HandoutWords(r.Entry.Handouts))
	st, err := q.Status("test-servers")
	require.NoError(t, err)
	got := map[string]int{}
	for _, h := range st.Holders {
		got[h.Agent] = h.Slot
	}
	assert.Equal(t, map[string]int{"a1": 1, "a3": 3, "a4": 2}, got)
}

func TestAPoolHandsOutTheMembersHandouts(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "m1", Slots: 2, Handouts: []Handout{{Name: "folder", Kind: HandoutTemplate, Template: "/tmp/m1-{slot}"}}}))
	require.NoError(t, q.Define(Resource{Key: "pool", Members: []string{"m1"}}))
	r := claim(t, q, "pool", "a1", 0)
	require.True(t, r.Granted)
	assert.Equal(t, "m1", r.Entry.Member)
	assert.Equal(t, "folder /tmp/m1-1", HandoutWords(r.Entry.Handouts))
	assert.ErrorIs(t, q.Define(Resource{Key: "pool2", Members: []string{"m1"}, Handouts: []Handout{{Name: "x", Kind: HandoutTemplate, Template: "/x"}}}), ErrBadHandout, "a pool has none of its own")
}

func TestAHandoutThatDoesNotFitIsRefused(t *testing.T) {
	q, _ := fixture(t, Config{})
	bad := []Handout{
		{Name: "port", Kind: HandoutRange, From: 8450, To: 8459, Each: 10},      // 4 slots of 10 do not fit in 10 ports
		{Name: "Port", Kind: HandoutTemplate, Template: "/tmp/x"},               // not a lowercase name
		{Name: "f", Kind: HandoutTemplate, Template: "/tmp/$(rm -rf ~)-{slot}"}, // not plain text
		{Name: "f", Kind: HandoutTemplate, Template: ""},                        // empty
		{Name: "l", Kind: HandoutList, List: []string{"a", "b"}},                // 2 values for 4 slots
		{Name: "p", Kind: HandoutRange, From: 70000, To: 70100, Each: 1},        // not a port
		{Name: "k", Kind: "other"},                                              // unknown kind
	}
	for _, h := range bad {
		assert.ErrorIs(t, q.Define(Resource{Key: "x", Slots: 4, Handouts: []Handout{h}}), ErrBadHandout, "%+v", h)
	}
	assert.ErrorIs(t, q.Define(Resource{Key: "x", Slots: 4, Handouts: []Handout{{Name: "a", Kind: HandoutTemplate, Template: "/a"}, {Name: "a", Kind: HandoutTemplate, Template: "/b"}}}), ErrBadHandout, "a name twice")
}

func TestARedefineThatLeavesHandoutsOutKeepsThemAndStateFromBeforeStillLoads(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(testServers()))
	r := testServers()
	r.Handouts = nil
	require.NoError(t, q.Define(r))
	st, _ := q.Status("test-servers")
	assert.Len(t, st.Resource.Handouts, 3)
	// a hold granted before slots were numbered (Slot 0) is numbered at the next grant, and takes the lowest free number
	q2, _ := fixture(t, Config{})
	require.NoError(t, q2.Define(Resource{Key: "old", Slots: 3}))
	claim(t, q2, "old", "h1", 0)
	for _, e := range q2.entries {
		e.Slot = 0
	}
	claim(t, q2, "old", "h2", 0)
	got := map[string]int{}
	for _, e := range q2.entries {
		got[e.Agent] = e.Slot
	}
	assert.Equal(t, map[string]int{"h1": 1, "h2": 2}, got)
}

// Security's SHOULD on slice 3: Each is capped, so slots*Each cannot wrap into negative ports.
func TestARangesEachIsCappedAtTheTopPort(t *testing.T) {
	big := []Handout{{Name: "port", Kind: HandoutRange, From: 1, To: 65535, Each: 65536}}
	assert.ErrorIs(t, ValidHandouts(big, 1), ErrBadHandout)
	wrap := []Handout{{Name: "port", Kind: HandoutRange, From: 1, To: 65535, Each: 1 << 62}}
	assert.ErrorIs(t, ValidHandouts(wrap, 4), ErrBadHandout, "four slots of 2^62 would wrap")
	assert.NoError(t, ValidHandouts([]Handout{{Name: "port", Kind: HandoutRange, From: 1, To: 65535, Each: 65535}}, 1))
}
