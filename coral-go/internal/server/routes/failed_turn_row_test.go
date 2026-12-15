package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #26727: the live row and the resolver say that an agent's last turn failed, with the class and the stop's time, and say false once the next prompt clears it (false, not left out: the popout merges
// the resolver over the row, and a page merging rows must not keep an old true).
func TestTheLiveRowSaysTheLastTurnFailedUntilTheNextPrompt(t *testing.T) {
	server, handler, terminal, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	sid := "00000000-0000-4000-8000-0000000267a1"
	terminal.addSession("claude-"+sid, "/tmp/test")
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "agent", WorkingDir: "/tmp/test"}))
	event := func(kind, detail string) {
		id := sid
		ev := &store.AgentEvent{AgentName: "agent", SessionID: &id, EventType: kind, Summary: kind}
		if detail != "" {
			ev.DetailJSON = &detail
		}
		_, err := handler.ts.InsertAgentEvent(ctx, ev)
		require.NoError(t, err)
	}
	row := func() map[string]any {
		resp, err := http.Get(server.URL + "/api/sessions/live")
		require.NoError(t, err)
		defer resp.Body.Close()
		var rows []map[string]any
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&rows))
		for _, r := range rows {
			if r["session_id"] == sid {
				return r
			}
		}
		t.Fatalf("no row for %s", sid)
		return nil
	}
	resolved := func() map[string]any {
		resp, err := http.Get(server.URL + "/api/sessions/" + sid + "/resolve")
		require.NoError(t, err)
		defer resp.Body.Close()
		var got map[string]any
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&got))
		return got
	}

	event("prompt_submit", "")
	event("stop", `{"failed":true,"error_class":"rate"}`)
	for name, got := range map[string]map[string]any{"row": row(), "resolve": resolved()} {
		assert.Equalf(t, true, got["last_turn_failed"], "%s: the turn failed", name)
		assert.Equalf(t, "rate limit", got["last_error_words"], "%s: which error, in words", name)
		assert.NotEmptyf(t, got["last_turn_failed_at"], "%s: when", name)
	}

	event("prompt_submit", "")
	for name, got := range map[string]map[string]any{"row": row(), "resolve": resolved()} {
		require.Containsf(t, got, "last_turn_failed", "%s: false is said, not left out", name)
		assert.Equalf(t, false, got["last_turn_failed"], "%s: the next prompt cleared it", name)
		assert.Nilf(t, got["last_error_words"], "%s", name)
		assert.Nilf(t, got["last_turn_failed_at"], "%s", name)
	}

	event("stop", `{"failed":true,"error_class":"<script>"}`)
	got := row()
	assert.Equal(t, true, got["last_turn_failed"])
	assert.Nil(t, got["last_error_words"], "a class Coral does not know is never passed on")
}
