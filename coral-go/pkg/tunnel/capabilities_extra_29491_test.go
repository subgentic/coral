package tunnel

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func capList(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("cap_%d/1", i)
	}
	return out
}

// Task #29491 (Hub #380098): the reader takes Capabilities and ExtraCapabilities as one list, all or nothing, up to 32 in all.
func TestTheReaderTakesBothListsAsOneAllOrNothing(t *testing.T) {
	for _, c := range []struct {
		name         string
		caps, extras int
		ok           bool
	}{
		{"16", 16, 0, true}, {"17", 17, 0, true}, {"32 in one list", 32, 0, true}, {"33 in one list", 33, 0, false},
		{"16 and 16", 16, 16, true}, {"16 and 17", 16, 17, false}, {"0 and 32", 0, 32, true}, {"0 and 33", 0, 33, false},
	} {
		all := capList(c.caps + c.extras)
		h := Hello{Capabilities: all[:c.caps], ExtraCapabilities: all[c.caps:]}
		got := wellFormedCapabilities(h.AllCapabilities())
		if c.ok {
			assert.Equal(t, all, got, c.name)
			assert.True(t, HasCapability(h.AllCapabilities(), "cap_0/1"), c.name)
		} else {
			assert.Nil(t, got, c.name+": nothing, never a partial read")
			assert.False(t, HasCapability(h.AllCapabilities(), "cap_0/1"), c.name)
		}
	}
	for name, h := range map[string]Hello{
		"a bad entry in Capabilities":      {Capabilities: []string{CapGoals, "Bad Cap"}, ExtraCapabilities: []string{CapServerCollab}},
		"a bad entry in ExtraCapabilities": {Capabilities: []string{CapGoals}, ExtraCapabilities: []string{CapServerCollab, "no-version"}},
	} {
		assert.Nil(t, wellFormedCapabilities(h.AllCapabilities()), name+": the whole merged list is refused")
		assert.False(t, HasCapability(h.AllCapabilities(), CapGoals), name)
	}
	// the caller's slices are not shared with the merge
	h := Hello{Capabilities: make([]string, 1, 4), ExtraCapabilities: []string{"x/1"}}
	h.Capabilities[0] = "a/1"
	_ = h.AllCapabilities()
	assert.Len(t, h.Capabilities[:2], 2)
	assert.Equal(t, "", h.Capabilities[:2][1], "the merge never writes into Capabilities' spare room")
}

// Through the real handshake the hub sees both lists as one, and one bad entry in the extras reads as none.
func TestTheHubReadsExtraCapabilitiesFromTheWire(t *testing.T) {
	for name, tc := range map[string]struct {
		hello Hello
		want  []string
	}{
		"both lists":  {Hello{Capabilities: []string{CapGoals}, ExtraCapabilities: []string{CapServerCollab}}, []string{CapGoals, CapServerCollab}},
		"a bad extra": {Hello{Capabilities: []string{CapGoals}, ExtraCapabilities: []string{"Bad Cap"}}, nil},
		"33 in all":   {Hello{Capabilities: capList(16), ExtraCapabilities: capList(17)}, nil},
	} {
		raw, err := json.Marshal(tc.hello)
		require.NoError(t, err)
		var back Hello
		require.NoError(t, json.Unmarshal(raw, &back), name)
		assert.Equal(t, tc.want, wellFormedCapabilities(back.AllCapabilities()), name)
	}
}

// The sender, through the real Dial: len(Hello.Capabilities) <= 16 and the total <= 32 in every combination, every capability is in exactly one list, and a reader that caps Capabilities at 16
// (a Hub of v2.2.0 and older, which ignores the field it does not know) keeps every identity, authentication and collaborator capability but the ones past the sixteenth.
func TestTheSenderKeepsCapabilitiesWithinSixteenInEveryCombination(t *testing.T) {
	yes := func() bool { return true }
	for _, c := range []struct {
		name            string
		deviceKey, cert func() bool
		wantCaps        int
	}{
		{"neither", nil, nil, 14},
		{"device key only", yes, nil, 15},
		{"device key and owner cert", yes, yes, 16},
		{"owner cert without a device key is never said", nil, yes, 14},
	} {
		var seen Hello
		cfg := fastCfg()
		cfg.CheckHello = func(h Hello, _ any) error { seen = h; return nil }
		hub := newHub(t, cfg)
		ls := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
		t.Cleanup(ls.Close)
		cs, err := Dial(context.Background(), hub.URL(), testToken, ClientOptions{
			SessionConfig: hub.Cfg, Handler: &LocalHandler{BaseURL: ls.URL, AllowPath: allowAll}, CoralVersion: "test", AllowInsecure: true, DeviceKey: c.deviceKey, OwnerCert: c.cert,
		})
		require.NoError(t, err, c.name)
		t.Cleanup(func() { cs.Close() })
		sess := hub.next(t)

		assert.Len(t, seen.Capabilities, c.wantCaps, c.name)
		assert.LessOrEqual(t, len(seen.Capabilities), maxLegacyCapabilities, c.name)
		assert.LessOrEqual(t, len(seen.Capabilities)+len(seen.ExtraCapabilities), maxCapabilities, c.name)
		all := seen.AllCapabilities()
		uniq := map[string]bool{}
		for _, x := range all {
			uniq[x] = true
		}
		assert.Len(t, uniq, len(all), c.name+": no capability is said twice")
		assert.ElementsMatch(t, all, sess.PeerCapabilities(), c.name+": the new reader sees them all")
		assert.True(t, sess.HasPeerCapability(CapServerCollabWorkspace), c.name)
		assert.Contains(t, seen.ExtraCapabilities, CapServerCollabWorkspace, c.name)
		assert.Contains(t, seen.ExtraCapabilities, CapServerCollabControlsActor, c.name+": said in extra_capabilities (task #29516)")
		assert.NotContains(t, seen.Capabilities, CapServerCollabControlsActor, c.name+": never in the 16 a legacy Hub reads")
		assert.True(t, sess.HasPeerCapability(CapServerCollabControlsActor), c.name)
		assert.Contains(t, seen.ExtraCapabilities, CapTrustPreviewSigned, c.name+": said in extra_capabilities (task #29582)")
		assert.NotContains(t, seen.Capabilities, CapTrustPreviewSigned, c.name+": never in the 16 a legacy Hub reads")
		assert.True(t, sess.HasPeerCapability(CapTrustPreviewSigned), c.name)
		for _, nc := range []string{CapPeopleSelfNameID, CapChatPersonNames, CapPairingPersonBound} {
			assert.Contains(t, seen.ExtraCapabilities, nc, c.name+": said in extra_capabilities (task #29611)")
			assert.NotContains(t, seen.Capabilities, nc, c.name+": never in the 16 a legacy Hub reads")
			assert.True(t, sess.HasPeerCapability(nc), c.name)
		}
		assert.Equal(t, c.deviceKey != nil, sess.HasPeerCapability(CapDeviceKey), c.name)

		// a legacy reader: a struct without the new field, and the old bound of 16 on Capabilities
		raw, err := json.Marshal(seen)
		require.NoError(t, err)
		var legacy struct {
			Capabilities []string `json:"capabilities"`
		}
		require.NoError(t, json.Unmarshal(raw, &legacy), c.name)
		old := legacy.Capabilities
		if len(old) > 16 {
			old = nil
		}
		for _, want := range []string{CapCrossTeamAllowlist, CapCrossTeamLinks, CapabilityLocalMode, CapGoals, CapGoalLinks, CapTeamOwner, CapGuideRole, CapServerCollab,
			CapServerCollabControls, CapServerCollabAreas, CapServerCollabWSActor, CapServerCollabUpdate, CapServerCollabGovernance, CapServerCollabPeople} {
			assert.Contains(t, old, want, c.name+": a Hub that reads 16 keeps it")
		}
		assert.NotContains(t, old, CapServerCollabWorkspace, c.name)
		assert.NotContains(t, old, CapServerCollabControlsActor, c.name)
		assert.NotContains(t, old, CapTrustPreviewSigned, c.name)
		assert.NotContains(t, old, CapPeopleSelfNameID, c.name)
		assert.NotContains(t, old, CapChatPersonNames, c.name)
		assert.NotContains(t, old, CapPairingPersonBound, c.name)
		if c.deviceKey != nil {
			assert.Contains(t, old, CapDeviceKey, c.name)
		}
		if c.cert != nil && c.deviceKey != nil {
			assert.Contains(t, old, CapOwnerCert, c.name)
		}
	}
}

// Drift guard: the longest Hello this build can say (a device key and an owner cert) stays within both bounds, and the hello stays inside the handshake's byte limit.
func TestTheLongestHelloStaysWithinBothBoundsAndTheByteLimit(t *testing.T) {
	var seen Hello
	cfg := fastCfg()
	cfg.CheckHello = func(h Hello, _ any) error { seen = h; return nil }
	hub := newHub(t, cfg)
	ls := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
	t.Cleanup(ls.Close)
	yes := func() bool { return true }
	cs, err := Dial(context.Background(), hub.URL(), testToken, ClientOptions{
		SessionConfig: hub.Cfg, Handler: &LocalHandler{BaseURL: ls.URL, AllowPath: allowAll}, CoralVersion: "test", AllowInsecure: true, DeviceKey: yes, OwnerCert: yes,
	})
	require.NoError(t, err)
	t.Cleanup(func() { cs.Close() })
	hub.next(t)
	assert.LessOrEqual(t, len(seen.Capabilities), 16, "a Hub of v2.2.0 and older reads more than 16 as none: add the next capability to the extras in client.go")
	assert.LessOrEqual(t, len(seen.Capabilities)+len(seen.ExtraCapabilities), 32)
	assert.Equal(t, 23, len(seen.Capabilities)+len(seen.ExtraCapabilities), "16 in Capabilities and 7 in extra_capabilities: a new capability is a decision, update this with it (task #29516)")
	assert.Contains(t, seen.ExtraCapabilities, CapServerCollabControlsActor)
	raw, err := json.Marshal(seen)
	require.NoError(t, err)
	assert.Less(t, len(raw), maxHandshakeBytes)
}

// legacyReadCapabilities is what a Hub of v2.2.0 (8136b792) and older does with a Hello: json.Unmarshal without DisallowUnknownFields, then all or nothing on at most 16 well-formed entries.
func legacyReadCapabilities(raw []byte) []string {
	var h struct {
		Capabilities []string `json:"capabilities"`
	}
	if json.Unmarshal(raw, &h) != nil || len(h.Capabilities) > 16 {
		return nil
	}
	for _, c := range h.Capabilities {
		if !capabilityShape.MatchString(c) {
			return nil
		}
	}
	return h.Capabilities
}

// The serialized Hello against both readers. The v2.2.8 sender (17 entries in Capabilities with a device key and an owner cert) reads as NONE on a legacy Hub; the split sender keeps all 16 there and every
// capability on a new Hub; a malformed or oversized list in either field is refused whole by the new reader; the longest Hello fits the 4 KiB handshake limit.
func TestTheSerializedHelloAgainstTheLegacyAndTheNewReader(t *testing.T) {
	v228 := []string{CapCrossTeamAllowlist, CapCrossTeamLinks, CapabilityLocalMode, CapGoals, CapGoalLinks, CapTeamOwner, CapGuideRole, CapServerCollab, CapServerCollabControls, CapServerCollabAreas,
		CapServerCollabWSActor, CapServerCollabUpdate, CapServerCollabGovernance, CapServerCollabPeople, CapServerCollabWorkspace, CapDeviceKey, CapOwnerCert}
	require.Len(t, v228, 17)
	raw, err := json.Marshal(Hello{ProtocolVersion: ProtocolVersion, Capabilities: v228})
	require.NoError(t, err)
	assert.Nil(t, legacyReadCapabilities(raw), "the unsplit v2.2.8 sender: a Hub that reads 16 loses every capability (goal links, link snapshots, device-key routes included)")

	split := Hello{ProtocolVersion: ProtocolVersion, Capabilities: v228[:14:14], ExtraCapabilities: []string{CapServerCollabWorkspace}}
	split.Capabilities = append(split.Capabilities, CapDeviceKey, CapOwnerCert)
	raw, err = json.Marshal(split)
	require.NoError(t, err)
	legacy := legacyReadCapabilities(raw)
	require.Len(t, legacy, 16)
	assert.Contains(t, legacy, CapDeviceKey)
	assert.Contains(t, legacy, CapOwnerCert)
	assert.Contains(t, legacy, CapGoalLinks)
	assert.Contains(t, legacy, CapCrossTeamLinks)
	var back Hello
	require.NoError(t, json.Unmarshal(raw, &back))
	assert.ElementsMatch(t, v228, wellFormedCapabilities(back.AllCapabilities()), "the new reader sees all 17")

	// the longest list the new reader takes: 32 names of the longest shape, and the Hello holding them is inside the handshake limit
	long := make([]string, 32)
	for i := range long {
		long[i] = fmt.Sprintf("a%0*d/9999", 62, i) // 1 + 62 digits/chars = 63 name characters at most 64
	}
	raw, err = json.Marshal(Hello{ProtocolVersion: ProtocolVersion, ServerToken: "tok", CoralVersion: "2.2.9", Capabilities: long[:16], ExtraCapabilities: long[16:]})
	require.NoError(t, err)
	assert.Less(t, len(raw), maxHandshakeBytes, "32 longest names still fit 4 KiB")
	require.NoError(t, json.Unmarshal(raw, &back))
	assert.Len(t, wellFormedCapabilities(back.AllCapabilities()), 32)
}

// A name in both lists, or twice in one, counts once at its first place; the bound is on what was sent, so duplicates do not hide an oversized list.
func TestADuplicateAcrossTheTwoListsCountsOnce(t *testing.T) {
	h := Hello{Capabilities: []string{CapGoals, CapServerCollab}, ExtraCapabilities: []string{CapServerCollab, CapGoals, CapServerCollabWorkspace}}
	assert.Equal(t, []string{CapGoals, CapServerCollab, CapServerCollabWorkspace}, wellFormedCapabilities(h.AllCapabilities()))
	assert.True(t, HasCapability(h.AllCapabilities(), CapServerCollab))
	dup := make([]string, 33)
	for i := range dup {
		dup[i] = CapGoals
	}
	assert.Nil(t, wellFormedCapabilities(Hello{Capabilities: dup[:16], ExtraCapabilities: dup[16:]}.AllCapabilities()), "33 sent is over the bound even though one name remains")
	assert.Equal(t, []string{CapGoals}, wellFormedCapabilities(dup[:32]), "32 of one name read as that one name")
}

// A malformed extra_capabilities: the old 16-cap reader ignores the unknown field and keeps the valid Capabilities; the new reader refuses the combined list whole.
func TestAMalformedExtraListOldReaderKeepsCapabilitiesAndNewReaderReadsNone(t *testing.T) {
	raw := []byte(`{"protocol_version":2,"capabilities":["goals/1","guide_role/1"],"extra_capabilities":["Bad Cap"]}`)
	assert.Equal(t, []string{"goals/1", "guide_role/1"}, legacyReadCapabilities(raw), "v2.2.0 never reads the field")
	var h Hello
	require.NoError(t, json.Unmarshal(raw, &h))
	assert.Nil(t, wellFormedCapabilities(h.AllCapabilities()), "the new reader: all or nothing")
	var wrongType Hello
	assert.Error(t, json.Unmarshal([]byte(`{"extra_capabilities":"goals/1"}`), &wrongType), "a non-list is a bad Hello, as a bad capabilities field is")
}

// Reconnects: the same Coral connecting again reads the same; a Hello from a sender that has no extra_capabilities (v2.2.0 and the v2.2.8 shapes) reads as before on the new reader.
func TestReconnectsAndALegacySenderReadTheSameOnTheNewReader(t *testing.T) {
	hub := newHub(t, fastCfg())
	ls := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
	t.Cleanup(ls.Close)
	var first []string
	for i := 0; i < 2; i++ {
		cs, err := Dial(context.Background(), hub.URL(), testToken, ClientOptions{SessionConfig: hub.Cfg, Handler: &LocalHandler{BaseURL: ls.URL, AllowPath: allowAll}, CoralVersion: "test", AllowInsecure: true})
		require.NoError(t, err)
		sess := hub.next(t)
		if i == 0 {
			first = sess.PeerCapabilities()
		}
		assert.Equal(t, first, sess.PeerCapabilities(), "connect %d", i)
		assert.True(t, sess.HasPeerCapability(CapServerCollabWorkspace))
		cs.Close()
	}
	for _, raw := range []string{
		`{"protocol_version":2,"capabilities":["goals/1","guide_role/1","team_owner/1"]}`,
		`{"protocol_version":2}`,
	} {
		var h Hello
		require.NoError(t, json.Unmarshal([]byte(raw), &h))
		assert.ElementsMatch(t, h.Capabilities, wellFormedCapabilities(h.AllCapabilities()), raw)
	}
}
