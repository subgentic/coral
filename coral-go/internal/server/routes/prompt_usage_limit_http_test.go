package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// The usage-limit menu reaches the chat and is answered through the same routes as every card (task #26131): its screen is read while the agent is at its limit (no hook tells of this menu), a choice sends its
// digit only for the label the screen shows, Esc is sent only while it is still that menu, and a late click on another screen sends nothing.
func TestUsageLimitMenuIsOfferedAndAnswered(t *testing.T) {
	server, h, terminal, ss := setupSessionsTestServer(t)
	const sid = "00000000-0000-0000-0000-00000000f131"
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "claude-limit", WorkingDir: "/tmp/test"}))
	terminal.addSession("claude-limit", "/tmp/test")
	fastPromptChecks(t)
	base := server.URL + "/api/sessions/live/claude-limit"
	menu, err := os.ReadFile("testdata/claude_limit_menu/weekly.txt")
	require.NoError(t, err)
	setScreen := func(s string) {
		terminal.mu.Lock()
		terminal.outputs["claude-limit"] = s
		terminal.mu.Unlock()
		h.hints.forget(sid)
		h.forgetPromptReads(sid, "claude-limit", "claude")
	}
	keys := func() []string {
		terminal.mu.Lock()
		defer terminal.mu.Unlock()
		return append([]string(nil), terminal.raw["claude-limit"]...)
	}
	post := func(body map[string]any) (int, map[string]any) {
		body["session_id"], body["agent_type"] = sid, "claude"
		b, _ := json.Marshal(body)
		resp, err := postAsDashboard(base+"/answer-prompt", "application/json", bytes.NewReader(b))
		require.NoError(t, err)
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}
	h.hints.note(sid, "stop") // the agent has stopped: no hook says a prompt is open
	setScreen(string(menu))

	// Not at its limit (no limit notice on the chat reply): the idle agent's screen is not read, as before.
	reply := map[string]any{}
	h.addNeedsInput(httptest.NewRequest(http.MethodGet, "/api/sessions/live/claude-limit/chat", nil), reply, "claude-limit", "claude", sid)
	assert.NotContains(t, reply, "prompt_options")
	// At its limit: the screen is read and the menu is the card.
	reply = map[string]any{"limit_notice": "Usage limit reached."}
	h.addNeedsInput(httptest.NewRequest(http.MethodGet, "/api/sessions/live/claude-limit/chat", nil), reply, "claude-limit", "claude", sid)
	po, ok := reply["prompt_options"].(promptScreen)
	require.True(t, ok, "the menu is offered")
	require.NotNil(t, po.UsageLimit)
	assert.Equal(t, "weekly", po.UsageLimit.Kind)
	assert.Len(t, po.Options, 3)

	// A choice sends its digit, for the label the screen shows.
	code, out := post(map[string]any{"n": 2, "label": "Wait here, then continue automatically at Dec 16, 6:00pm"})
	assert.Equal(t, http.StatusConflict, code, "with no hook saying a prompt is open and the screen unchanged, the limit menu is answered: %v", out) // the agent does not take the answer here, so the read after it still shows the menu
	assert.Equal(t, []string{"2"}, keys(), "the digit went")
	code, _ = post(map[string]any{"n": 3, "label": "Stop and wait for limit to reset"})
	assert.Equal(t, http.StatusConflict, code, "a label that is not that number's is refused")
	assert.Equal(t, []string{"2"}, keys(), "and nothing is sent for it")

	// Esc only while it is the menu.
	before := len(keys())
	code, out = post(map[string]any{"cancel": true})
	assert.Equal(t, http.StatusOK, code, "%v", out)
	require.Len(t, keys(), before+1)
	assert.Equal(t, "Escape", keys()[before])
	setScreen(screenIdleList)
	n := len(keys())
	code, _ = post(map[string]any{"cancel": true})
	assert.Equal(t, http.StatusConflict, code, "the menu is gone: a late Esc sends nothing")
	assert.Len(t, keys(), n)
	code, _ = post(map[string]any{"n": 1, "label": "Stop and wait for limit to reset"})
	assert.Equal(t, http.StatusConflict, code, "an answer to a menu that is gone sends nothing")
	assert.Len(t, keys(), n)
}
