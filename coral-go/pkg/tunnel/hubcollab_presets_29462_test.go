package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29462 (Hub #29389 Slice D): the three preset writes are Launch routes the handler decides, a collaborator on a live stream is stamped on them, and a revoked or forged stream is not.
func TestAPresetWriteIsLaunchAndStampedOnlyForALiveCollaborator(t *testing.T) {
	assert.Equal(t, "server_collab_presets/1", CapServerCollabPresets)
	collab := Header{ServerCollabID: "hub-uid-0123456789abcdef0123456789abcdef", CollabEpoch: "3", HubUser: "hub-user-1234abcd"}
	for _, c := range []struct{ method, pattern string }{
		{"POST", "/api/board/{project}/working-mode/presets"},
		{"PUT", "/api/board/{project}/working-mode/presets/{presetID}"},
		{"POST", "/api/board/{project}/working-mode/presets/{presetID}/reset"},
	} {
		key, path := c.method+" "+c.pattern, samplePath(c.pattern)
		_, tier, ok := RuleFor(c.method, path)
		require.True(t, ok, key)
		assert.Equal(t, TierLaunch, tier, key+": below Launch is refused by the tier")
		_, mode := OwnerRoute(c.method, path)
		assert.Equal(t, OwnerSees, mode, key)
		out := http.Header{}
		stampCollab(out, collab, c.method, path)
		assert.Equal(t, collab.ServerCollabID, out.Get(HubServerCollabHeader), key)
		for name, h := range map[string]Header{
			"a revoked stream (no epoch)": {ServerCollabID: collab.ServerCollabID, HubUser: "hub-user-1234abcd"},
			"an ordinary guest":           {HubUser: "hub-user-9999ffff"},
		} {
			out = http.Header{}
			stampCollab(out, h, c.method, path)
			assert.Empty(t, out.Get(HubServerCollabHeader), key+": "+name+" is not stamped")
		}
	}
	// the list of presets is still a read for everyone
	_, tier, ok := RuleFor("GET", samplePath("/api/board/{project}/working-mode/presets"))
	require.True(t, ok)
	assert.Equal(t, TierView, tier)
}
