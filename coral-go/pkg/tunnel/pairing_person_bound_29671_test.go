package tunnel

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29671 (Hub #383168): pairing_person_bound/1 is said in Hello.ExtraCapabilities only, apart from people_self_name_id/1, inside the Hello's bounds.
func TestThePairingPersonBoundCapabilityIsInExtraOnlyAndSeparate(t *testing.T) {
	require.Equal(t, "pairing_person_bound/1", CapPairingPersonBound)
	require.NotEqual(t, CapPeopleSelfNameID, CapPairingPersonBound)
	var seen Hello
	cfg := fastCfg()
	cfg.CheckHello = func(h Hello, _ any) error { seen = h; return nil }
	hub := newHub(t, cfg)
	ls := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
	t.Cleanup(ls.Close)
	cs, err := Dial(context.Background(), hub.URL(), testToken, ClientOptions{SessionConfig: hub.Cfg, Handler: &LocalHandler{BaseURL: ls.URL, AllowPath: allowAll}, CoralVersion: "test", AllowInsecure: true})
	require.NoError(t, err)
	t.Cleanup(func() { cs.Close() })
	sess := hub.next(t)
	assert.Contains(t, seen.ExtraCapabilities, CapPairingPersonBound)
	assert.NotContains(t, seen.Capabilities, CapPairingPersonBound, "never in the 16 a v2.2.0 Hub reads")
	assert.LessOrEqual(t, len(seen.Capabilities), maxLegacyCapabilities)
	assert.LessOrEqual(t, len(seen.Capabilities)+len(seen.ExtraCapabilities), maxCapabilities)
	assert.True(t, sess.HasPeerCapability(CapPairingPersonBound))
	assert.True(t, sess.HasPeerCapability(CapPeopleSelfNameID), "the two stay separate and both are said")
	raw, err := json.Marshal(seen)
	require.NoError(t, err)
	assert.Less(t, len(raw), 4096, "the Hello stays under 4 KiB")
}
