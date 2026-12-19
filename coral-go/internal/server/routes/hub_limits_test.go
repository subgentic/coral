package routes

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #3642: the Coral Hub pool sizes are whole numbers in range, or empty for the default.
func TestHubLimitSettingsAreValidated(t *testing.T) {
	for _, bad := range []map[string]any{
		{HubLimitGlobalSetting: 7.0}, {HubLimitGlobalSetting: 1025.0}, {HubLimitGlobalSetting: 32.5},
		{HubLimitLongSetting: 1.0}, {HubLimitLongSetting: "x"}, {HubLimitSearchSetting: 0.0},
		{HubLimitSearchSetting: 65.0}, {HubLimitSearchSetting: true},
	} {
		assert.Error(t, validateHubLimitSettings(bad), "%v", bad)
	}
	ok := map[string]any{HubLimitGlobalSetting: 128.0, HubLimitLongSetting: " 32 ", HubLimitSearchSetting: nil}
	require.NoError(t, validateHubLimitSettings(ok))
	assert.Equal(t, map[string]any{HubLimitGlobalSetting: "128", HubLimitLongSetting: "32", HubLimitSearchSetting: ""}, ok)
}

// The sizes are read from the settings for each request (at most a second old); anything
// missing or out of range is the default.
func TestHubLimitsFromSettings(t *testing.T) {
	t.Parallel() // no shared state: these ran one after another (#5622)
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "s.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	ss := store.NewSessionStore(db)
	ctx := context.Background()

	// A stepped clock: the cache's age is what the test says, never how long the writes took under load (task #27940).
	clock := time.Date(2026, 12, 19, 0, 0, 0, 0, time.UTC)
	get := hubLimitsFromSettings(ss, func() time.Time { return clock })
	assert.Equal(t, tunnel.HubLimits{}, get(), "nothing set: the defaults")

	require.NoError(t, ss.SetSetting(ctx, HubLimitGlobalSetting, "100"))
	require.NoError(t, ss.SetSetting(ctx, HubLimitLongSetting, "9999"))
	require.NoError(t, ss.SetSetting(ctx, HubLimitSearchSetting, "8"))
	clock = clock.Add(999 * time.Millisecond)
	assert.Equal(t, tunnel.HubLimits{}, get(), "cached for a second")
	clock = clock.Add(time.Millisecond)
	assert.Equal(t, tunnel.HubLimits{Global: 100, Search: 8}, get(), "a second on, the settings are read again; an out-of-range value is the default")
}

// The exported reader runs on the real clock: a change shows within a second.
func TestHubLimitsFromSettingsUsesTheRealClock(t *testing.T) {
	t.Parallel()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "s.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	ss := store.NewSessionStore(db)
	get := HubLimitsFromSettings(ss)
	assert.Equal(t, tunnel.HubLimits{}, get())
	require.NoError(t, ss.SetSetting(context.Background(), HubLimitGlobalSetting, "100"))
	assert.Eventually(t, func() bool { return get().Global == 100 }, 5*time.Second, 50*time.Millisecond, "a change applies within a second")
}
