package routes

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/updater/status"
)

// #395: what the updater has staged is offered only when it is newer than what runs. 2.0.1 staged on a Coral at 2.0.3 shows nothing.
func TestAStagedReleaseThatIsNotNewerThanTheInstalledOneIsNotOffered(t *testing.T) {
	for _, tc := range []struct {
		name, staged, installed string
		offered                 bool
	}{
		{"lower (the live case)", "2.0.1", "2.0.3", false},
		{"equal", "2.0.3", "2.0.3", false},
		{"higher", "2.0.4", "2.0.3", true},
		{"lower than a prerelease of a later version", "2.0.3", "2.0.4-rc1", false},
		{"a release over a prerelease of itself", "2.0.3", "2.0.3-rc1", true},
		{"an installed version that is not a version offers what is staged", "1.5.0", "dev", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := recordFrom(status.Out{Installed: tc.installed, Staged: &status.Stage{Version: tc.staged, StagedAt: "2026-10-28T10:00:00Z"}}, relaunchState{}, time.Now())
			if tc.offered {
				if assert.NotNil(t, rec.Staged) {
					assert.Equal(t, tc.staged, rec.Staged.Version)
				}
				assert.Equal(t, updStaged, rec.State)
				return
			}
			assert.Nil(t, rec.Staged, "no banner, no button")
			assert.Equal(t, updNone, rec.State)
			assert.Empty(t, rec.Latest)
		})
	}
}

// Task #24326: a failed try at a version this install already has or passed (v2.1.16 on a 2.1.29 build) is history, not a red banner on every screen. A failure of a newer version still is one.
func TestAFailedUpdateToAVersionNotNewerThanTheInstalledOneIsNotReported(t *testing.T) {
	for _, tc := range []struct {
		name, to, installed string
		reported            bool
	}{
		{"older (the live case)", "2.1.16", "2.1.29", false},
		{"equal", "2.1.29", "2.1.29", false},
		{"newer", "2.1.30", "2.1.29", true},
		{"an installed version that is not a version still reports", "2.1.16", "dev", true},
	} {
		for _, result := range []string{"failed", "failed_rolled_back"} {
			t.Run(tc.name+"/"+result, func(t *testing.T) {
				rec := recordFrom(status.Out{Installed: tc.installed, LastApply: &status.Apply{At: "2026-12-01T10:00:00Z", From: "2.1.15", To: tc.to, Result: result}}, relaunchState{}, time.Now())
				if tc.reported {
					assert.Equal(t, updFailed, rec.State)
					assert.NotNil(t, rec.LastResult)
					return
				}
				assert.Equal(t, updNone, rec.State, "no banner")
				assert.Nil(t, rec.LastResult)
			})
		}
	}
	t.Run("a relaunch that failed to a version not newer than the installed one", func(t *testing.T) {
		now := time.Now()
		rec := recordFrom(status.Out{Installed: "2.1.29"}, relaunchState{Failed: &relaunchFailure{At: now}, From: "2.1.29", To: "2.1.16"}, now)
		assert.Equal(t, updNone, rec.State)
		assert.Nil(t, rec.LastResult)
	})
}
