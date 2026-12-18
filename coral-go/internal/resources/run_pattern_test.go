package resources

import (
	"encoding/json"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"testing"
	"time"
)

func TestClaimRunRecordsOnlyConfiguredPattern(t *testing.T) {
	m := openWithHistory(t, t.TempDir())
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "mac", Slots: 1, Match: []string{"go test ./..."}}))
	result, err := m.ClaimRun(t.Context(), "mac", "agent", "", "run-1", 0, "go test ./...")
	require.NoError(t, err)
	assert.True(t, result.Granted)
	assert.Equal(t, "go test ./...", result.Entry.Pattern)
	m.History().Flush()
	events, err := m.History().Events(time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
	require.NoError(t, err)
	report := BuildSpread(events, m.Queue().All(), time.Now().Add(-time.Hour), time.Now())
	assert.Equal(t, 1, report.BoxesUsed)
}
func TestClaimRunDoesNotStoreUnconfiguredText(t *testing.T) {
	m := openWithHistory(t, t.TempDir())
	result, err := m.ClaimRun(t.Context(), "mac", "agent", "", "run-2", 0, "go test --token SECRET")
	require.NoError(t, err)
	assert.Empty(t, result.Entry.Pattern)
	m.History().Flush()
	events, err := m.History().Events(time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
	require.NoError(t, err)
	encoded, err := json.Marshal(events)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), "SECRET")
}

func TestRunPatternsComeFromOwnPoolAndOverflowDefinitions(t *testing.T) {
	all := []resourcequeue.Status{
		{Resource: resourcequeue.Resource{Key: "box", Match: []string{"go test"}, OverflowFor: []string{"cloud"}}},
		{Resource: resourcequeue.Resource{Key: "pool", Members: []string{"box"}, Match: []string{"node run_cdp_suites.mjs", "go test"}}},
		{Resource: resourcequeue.Resource{Key: "cloud", Match: []string{"npm run test:cloud"}}},
		{Resource: resourcequeue.Resource{Key: "unrelated", Match: []string{"curl SECRET"}}},
	}
	assert.Equal(t, []string{"go test", "node run_cdp_suites.mjs", "npm run test:cloud"}, RunPatterns("box", all))
}
