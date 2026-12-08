package startup

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/internal/tracking"
)

// Usage statistics are off until the person says yes (task #25263): startup sends only for a saved telemetry_consent of yes. The old telemetry_enabled
// default (and a saved on, which an older dashboard wrote with every Save) no longer turns sending on; a saved off becomes the answer no, saved once.
func TestApplyPrivacySettings_TelemetryConsent(t *testing.T) {
	t.Setenv("CORAL_TELEMETRY_DISABLED", "") // the setting alone decides here; the env opt-out has its own case
	cases := []struct {
		name      string
		saved     map[string]string
		wantOn    bool
		wantSaved string // telemetry_consent after startup ("" = not saved)
	}{
		{"unset sends nothing", nil, false, ""},
		{"an old saved on is not a yes", map[string]string{"telemetry_enabled": "True"}, false, ""},
		{"an old saved off is a no", map[string]string{"telemetry_enabled": "False"}, false, "no"},
		{"yes sends", map[string]string{"telemetry_consent": "yes"}, true, "yes"},
		{"no stays off", map[string]string{"telemetry_consent": "no"}, false, "no"},
		{"no wins over an old on", map[string]string{"telemetry_consent": "no", "telemetry_enabled": "True"}, false, "no"},
		{"yes wins over an old off", map[string]string{"telemetry_consent": "yes", "telemetry_enabled": "False"}, true, "yes"},
		{"another word is not a yes", map[string]string{"telemetry_consent": "sure"}, false, "sure"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
			require.NoError(t, err)
			defer db.Close()
			ctx := context.Background()
			ss := store.NewSessionStore(db)
			for k, v := range tc.saved {
				require.NoError(t, ss.SetSetting(ctx, k, v))
			}
			tracking.SetTelemetryEnabled(!tc.wantOn) // start from the other state, so the test sees startup set it
			defer tracking.SetTelemetryEnabled(false)
			applyPrivacySettings(ctx, db, &config.Config{Host: "127.0.0.1"}, false, nil)
			assert.Equal(t, tc.wantOn, tracking.TelemetryOn(), "sending")
			got, err := ss.GetSettings(ctx)
			require.NoError(t, err)
			assert.Equal(t, tc.wantSaved, got["telemetry_consent"], "the saved answer")
		})
	}
}

// CORAL_TELEMETRY_DISABLED wins over a yes (task #25263).
func TestApplyPrivacySettings_TelemetryConsentEnvOptOutWins(t *testing.T) {
	t.Setenv("CORAL_TELEMETRY_DISABLED", "1")
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	defer db.Close()
	ctx := context.Background()
	require.NoError(t, store.NewSessionStore(db).SetSetting(ctx, "telemetry_consent", "yes"))
	defer tracking.SetTelemetryEnabled(false)
	applyPrivacySettings(ctx, db, &config.Config{Host: "127.0.0.1"}, false, nil)
	assert.False(t, tracking.TelemetryOn(), "the environment's opt-out wins over a yes")
}

// Settings that cannot be read send nothing, even after a yes was set in this process (task #25263: fail closed).
func TestApplyPrivacySettings_TelemetryConsentUnreadableFailsClosed(t *testing.T) {
	t.Setenv("CORAL_TELEMETRY_DISABLED", "")
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	db.Close()
	tracking.SetTelemetryEnabled(true)
	defer tracking.SetTelemetryEnabled(false)
	applyPrivacySettings(context.Background(), db, &config.Config{Host: "127.0.0.1"}, false, nil)
	assert.False(t, tracking.TelemetryOn(), "unreadable settings send nothing")
}
