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

// Task #29726 (Hub #384185): board_ask_submission/1 is said in extra_capabilities only, so a Hub of v2.2.0 and older (which reads the first 16 and nothing past them) and an older Coral (which does not say it) are unaffected.
func TestTheBoardAskSubmissionCapabilityIsSaidInExtraOnlyAndSeenByTheHub(t *testing.T) {
	assert.Equal(t, "board_ask_submission/1", CapBoardAskSubmission)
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

	assert.NotContains(t, seen.Capabilities, CapBoardAskSubmission, "never in the 16 a legacy Hub reads")
	assert.Contains(t, seen.ExtraCapabilities, CapBoardAskSubmission)
	assert.True(t, sess.HasPeerCapability(CapBoardAskSubmission))
	assert.LessOrEqual(t, len(seen.Capabilities), 16)
	assert.LessOrEqual(t, len(seen.Capabilities)+len(seen.ExtraCapabilities), maxCapabilities)
	raw, err := json.Marshal(seen)
	require.NoError(t, err)
	assert.Less(t, len(raw), 4096, "the Hello stays under 4 KiB")

	// a legacy reader of the same Hello: the first 16 only, and the new one is not among them
	var legacy struct {
		Capabilities []string `json:"capabilities"`
	}
	require.NoError(t, json.Unmarshal(raw, &legacy))
	assert.NotContains(t, legacy.Capabilities, CapBoardAskSubmission)

	// the Hello of a Coral from before this, the same without it: the Hub sees none of it and keeps the rest
	older := seen
	older.ExtraCapabilities = nil
	for _, c := range seen.ExtraCapabilities {
		if c != CapBoardAskSubmission {
			older.ExtraCapabilities = append(older.ExtraCapabilities, c)
		}
	}
	got := wellFormedCapabilities(older.AllCapabilities())
	assert.NotContains(t, got, CapBoardAskSubmission)
	assert.Contains(t, got, CapChatPersonNames, "the others stay")
	assert.Len(t, got, len(wellFormedCapabilities(seen.AllCapabilities()))-1)
}
