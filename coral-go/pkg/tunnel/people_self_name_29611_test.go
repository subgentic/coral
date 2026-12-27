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

// Task #29611: the two capabilities add no route and no tier. A person's own name is an Interact write; a view-only person cannot write it; naming someone else by key has no row.
func TestTheSelfNameRoutesKeepTheirTiersAndNamingByKeyHasNoRow(t *testing.T) {
	assert.Equal(t, TierInteract, Classify(http.MethodPut, "/api/people/me/name", ""))
	assert.Equal(t, TierView, Classify(http.MethodGet, "/api/people/me", ""))
	assert.Equal(t, TierView, Classify(http.MethodGet, "/api/people", ""))
	assert.Equal(t, TierNever, Classify(http.MethodPut, "/api/people/p-0123456789abcdef/name", ""), "the dashboard's alone")
	assert.Equal(t, TierNever, Classify(http.MethodDelete, "/api/people/me/name", ""))
	assert.Equal(t, "people_self_name_id/1", CapPeopleSelfNameID)
	assert.Equal(t, "chat_person_names/1", CapChatPersonNames)
}

// The Hub's proxy and the connector carry the device-signing headers on PUT /api/people/me/name and on no other people route (task #29611, Hub #382429): without this the computer would never see the signature.
func TestTheDeviceHeadersTravelOnThePersonSelfNameWriteOnly(t *testing.T) {
	assert.True(t, IsRelayedRoute(http.MethodPut, "/api/people/me/name"))
	assert.True(t, ForwardsDeviceHeaders(http.MethodPut, "/api/people/me/name"))
	assert.True(t, DeviceHeaderMayStay(DeviceSigHeader, http.MethodPut, "/api/people/me/name"), "the hub side keeps them")
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/people/me"}, {http.MethodGet, "/api/people"}, {http.MethodPost, "/api/people/me/name"},
		{http.MethodPut, "/api/people/p-0123456789abcdef/name"}, {http.MethodPut, "/api/people/me"}, {http.MethodDelete, "/api/people/me/name"},
	} {
		assert.False(t, ForwardsDeviceHeaders(tc.method, tc.path), tc.method+" "+tc.path)
		assert.False(t, DeviceHeaderMayStay(DeviceSigHeader, tc.method, tc.path), tc.method+" "+tc.path)
	}
	// through the real connector: the five headers reach the computer on the write, and are removed on a read
	hub := newHub(t, fastCfg())
	seen := make(chan http.Header, 4)
	sess, _ := connect(t, hub, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen <- r.Header.Clone(); w.WriteHeader(200) }), func(l *LocalHandler) {
		l.AllowRequest = AllowRequest(func() Mode { return TierLaunch })
		l.MaxMode = func() Mode { return TierLaunch }
	})
	do := func(method, path string) http.Header {
		req := httptest.NewRequest(method, "http://ignored"+path, nil).WithContext(WithHubUser(WithHubTier(context.Background(), "interact"), "hub-user-0123abcd"))
		for _, h := range []string{DeviceKeyHeader, DeviceSigHeader, DeviceTsHeader, DeviceNonceHeader} {
			req.Header.Set(h, "x")
		}
		resp, err := sess.RoundTrip(req)
		require.NoError(t, err)
		resp.Body.Close()
		return <-seen
	}
	got := do(http.MethodPut, "/api/people/me/name")
	for _, h := range []string{DeviceKeyHeader, DeviceSigHeader, DeviceTsHeader, DeviceNonceHeader} {
		assert.Equal(t, "x", got.Get(h), h)
	}
}

// coral-hub #382436: the Hub's view of the two capabilities when the primary list is full at 16, and after reconnecting to an older Coral that does not say them.
func TestTheHubSeesTheSelfNameCapabilitiesInExtraAndNotFromAnOlderPeer(t *testing.T) {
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
	assert.LessOrEqual(t, len(seen.Capabilities), 16, "the primary list never grows past what a v2.2.0 Hub reads")
	for _, c := range []string{CapPeopleSelfNameID, CapChatPersonNames} {
		assert.NotContains(t, seen.Capabilities, c)
		assert.Contains(t, seen.ExtraCapabilities, c)
		assert.True(t, sess.HasPeerCapability(c), c)
		assert.Contains(t, sess.PeerCapabilities(), c)
	}
	assert.NotContains(t, seen.AllCapabilities(), "people_self_name_hub/1", "the unreleased capability is gone (task #29631)")
	assert.LessOrEqual(t, len(seen.Capabilities)+len(seen.ExtraCapabilities), maxCapabilities)
	raw, err := json.Marshal(seen)
	require.NoError(t, err)
	assert.Less(t, len(raw), 4096, "the Hello stays under 4 KiB")

	// the Hub's reader on the wire: the new Hello gives both; the Hello of a Coral from before this (the same, without the two) gives neither, and keeps the rest
	read := func(h Hello) []string {
		b, err := json.Marshal(h)
		require.NoError(t, err)
		var back Hello
		require.NoError(t, json.Unmarshal(b, &back))
		return wellFormedCapabilities(back.AllCapabilities())
	}
	assert.Subset(t, read(seen), []string{CapPeopleSelfNameID, CapChatPersonNames, CapTrustPreviewSigned})
	older := seen
	older.ExtraCapabilities = nil
	for _, c := range seen.ExtraCapabilities {
		if c != CapPeopleSelfNameID && c != CapChatPersonNames && c != CapPairingPersonBound {
			older.ExtraCapabilities = append(older.ExtraCapabilities, c)
		}
	}
	got := read(older)
	assert.NotContains(t, got, CapPeopleSelfNameID)
	assert.NotContains(t, got, CapChatPersonNames)
	assert.NotContains(t, got, CapPairingPersonBound)
	assert.Contains(t, got, CapTrustPreviewSigned, "the others stay")
	assert.Len(t, got, len(read(seen))-3)
}
