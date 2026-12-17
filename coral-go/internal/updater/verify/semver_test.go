package verify

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// An installed -rc build is a version too: a release is above its own prerelease, and a staged version is always a release.
func TestACompareToInstalledOrdersAReleaseAboveItsOwnPrerelease(t *testing.T) {
	for _, tc := range []struct {
		staged, installed string
		want              int
	}{
		{"0.0.1", "0.0.1-rc1", 1}, // the release is offered to its own rc
		{"0.0.2", "0.0.1-rc1", 1},
		{"0.0.1", "0.0.2-rc1", -1}, // an rc of a later release is not downgraded to an earlier one
		{"2.0.5", "2.0.5", 0},
		{"2.0.6", "2.0.5", 1},
		{"2.0.1", "2.0.3", -1},
	} {
		got, err := CompareToInstalled(tc.staged, tc.installed)
		require.NoError(t, err, tc.staged+" vs "+tc.installed)
		assert.Equal(t, tc.want, got, tc.staged+" vs "+tc.installed)
	}
	for _, bad := range [][2]string{
		{"0.0.1-rc1", "0.0.1"}, // a staged version is never a prerelease
		{"v0.0.2", "0.0.1"},    // no leading v on either side
		{"0.0.2", "v0.0.1"},
		{"0.0.2", "dev"},
		{"0.0.2", ""},
		{"0.0.2", "0.0.1+build5"}, // no build metadata
		{"", "0.0.1"},
	} {
		_, err := CompareToInstalled(bad[0], bad[1])
		assert.Error(t, err, bad[0]+" vs "+bad[1])
	}
	assert.True(t, ParseInstalled("2.0.5-rc1"))
	assert.False(t, ParseInstalled("v2.0.5"))
	assert.False(t, ParseInstalled("dev"))
}
