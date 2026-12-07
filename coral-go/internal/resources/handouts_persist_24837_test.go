package resources

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #24837: handouts and the slot a hold has survive a restart, and a state file from before them still loads (the spec's upgrade rule: no handouts means today's behaviour).
func TestHandoutsAndSlotNumbersSurviveARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	m, err := Open(Options{Path: path, AgeStep: -1})
	require.NoError(t, err)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "test-servers", Slots: 2, Handouts: []resourcequeue.Handout{{Name: "folder", Kind: resourcequeue.HandoutTemplate, Template: "/tmp/ts-{slot}"}}}))
	_, err = m.Claim(t.Context(), "test-servers", "a1", "")
	require.NoError(t, err)
	r, err := m.Claim(t.Context(), "test-servers", "a2", "")
	require.NoError(t, err)
	assert.Equal(t, "folder /tmp/ts-2", resourcequeue.HandoutWords(r.Entry.Handouts))

	again, err := Open(Options{Path: path, AgeStep: -1})
	require.NoError(t, err)
	st, err := again.Queue().Status("test-servers")
	require.NoError(t, err)
	require.Len(t, st.Resource.Handouts, 1)
	slots := map[string]int{}
	for _, h := range st.Holders {
		slots[h.Agent] = h.Slot
		assert.NotEmpty(t, h.Handouts, "a held slot is still handed its values after the restart")
	}
	assert.Equal(t, map[string]int{"a1": 1, "a2": 2}, slots)
}

func TestAStateFileFromBeforeHandoutsLoadsUnchanged(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	old := `{"resources":[{"Key":"mac-heavy","Slots":2,"Machine":"mac","MaxLease":0}],"entries":[{"ID":1,"Resource":"mac-heavy","Agent":"a1","Enqueued":"2026-12-01T00:00:00Z","Granted":"2026-12-01T00:00:01Z","Lease":"2999-01-01T00:00:00Z"}],"next_id":2}`
	require.NoError(t, os.WriteFile(path, []byte(old), 0o600))
	m, err := Open(Options{Path: path, AgeStep: -1})
	require.NoError(t, err)
	st, err := m.Queue().Status("mac-heavy")
	require.NoError(t, err)
	require.Len(t, st.Holders, 1, "the hold from before is still held")
	assert.Empty(t, st.Resource.Handouts)
	assert.Empty(t, st.Holders[0].Handouts)
}
