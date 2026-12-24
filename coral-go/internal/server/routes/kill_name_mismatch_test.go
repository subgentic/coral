package routes

import (
	"bytes"
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #28939 item 5.1: a kill whose route name is not the session it names used to remove that session's row and end the OTHER agent's terminal. It is now a 409 and nothing changes; the way out of a broken session (a matching pair, a sleeping row, a row already gone) still works.
func TestKillRefusesANameThatIsNotTheSessionsAndChangesNothing(t *testing.T) {
	server, h, terminal, ss := setupSessionsTestServer(t)
	const sidA = "00000000-0000-0000-0000-00000028939a"
	const sidB = "00000000-0000-0000-0000-00000028939b"
	ctx := context.Background()
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sidA, AgentType: "claude", AgentName: "alpha", WorkingDir: "/tmp/test"}))
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sidB, AgentType: "claude", AgentName: "bravo", WorkingDir: "/tmp/test"}))
	terminal.addSession("claude-"+sidA, "/tmp/test")
	terminal.addSession("claude-"+sidB, "/tmp/test")
	kill := func(name, sid string) (int, string) {
		resp, err := http.Post(server.URL+"/api/sessions/live/"+name+"/kill", "application/json", bytes.NewBufferString(`{"agent_type":"claude","session_id":"`+sid+`"}`))
		require.NoError(t, err)
		defer resp.Body.Close()
		buf := new(bytes.Buffer)
		_, _ = buf.ReadFrom(resp.Body)
		return resp.StatusCode, buf.String()
	}
	live := func(sid string) bool { // the row's status, as the exact-target check reads it: a kill makes it inactive
		var status string
		return h.db.Reader().GetContext(ctx, &status, "SELECT status FROM live_sessions WHERE session_id = ?", sid) == nil && status == "active"
	}

	// B's terminal name with A's session id, and A's agent name with B's session id: both refused, both agents intact
	for _, c := range []struct{ name, sid string }{{"claude-" + sidB, sidA}, {"alpha", sidB}, {"nobody", sidA}} {
		code, out := kill(c.name, c.sid)
		assert.Equal(t, http.StatusConflict, code, c.name+" with "+c.sid+": "+out)
		assert.Contains(t, out, "session_target_mismatch")
	}
	assert.True(t, live(sidA), "a refused kill removed A's row")
	assert.True(t, live(sidB), "a refused kill removed B's row")
	assert.True(t, terminal.HasSession(ctx, "claude-"+sidA), "a refused kill ended A's terminal")
	assert.True(t, terminal.HasSession(ctx, "claude-"+sidB), "a refused kill ended B's terminal")
	terminal.mu.Lock()
	assert.Empty(t, terminal.killSessionCalls, "a refused kill reached a terminal")
	terminal.mu.Unlock()

	// the matching pair, by the stored name or by the terminal name
	code, out := kill("alpha", sidA)
	assert.Equal(t, http.StatusOK, code, out)
	assert.False(t, live(sidA))
	terminal.mu.Lock()
	assert.Equal(t, []string{"alpha"}, terminal.killSessionCalls, "the matching kill reached A's terminal, and only A's")
	terminal.mu.Unlock()
	assert.True(t, live(sidB))
	code, out = kill("claude-"+sidB, sidB)
	assert.Equal(t, http.StatusOK, code, out)
	assert.False(t, live(sidB))
}

// Task #28939 item 5.1: the escapes stay. A sleeping agent is killed by its own name; a row that is already gone with its terminal still running is ended by the name and the id it was sent.
func TestKillStillEndsASleepingAgentAndAnOrphanedTerminal(t *testing.T) {
	server, _, terminal, ss := setupSessionsTestServer(t)
	const sidS = "00000000-0000-0000-0000-00000028939c"
	const sidG = "00000000-0000-0000-0000-00000028939d"
	ctx := context.Background()
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sidS, AgentType: "claude", AgentName: "sleeper", WorkingDir: "/tmp/test", IsSleeping: 1}))
	terminal.addSession("claude-"+sidG, "/tmp/test") // no row for sidG: the row is gone, the terminal is still there
	post := func(name, sid string) int {
		resp, err := http.Post(server.URL+"/api/sessions/live/"+name+"/kill", "application/json", bytes.NewBufferString(`{"agent_type":"claude","session_id":"`+sid+`"}`))
		require.NoError(t, err)
		resp.Body.Close()
		return resp.StatusCode
	}
	assert.Equal(t, http.StatusConflict, post("wrongname", sidS), "a sleeping agent's mismatched name is refused too")
	assert.Equal(t, http.StatusOK, post("sleeper", sidS))
	assert.Equal(t, http.StatusOK, post("claude-"+sidG, sidG), "a row that is gone: the terminal is still ended")
	assert.False(t, terminal.HasSession(ctx, "claude-"+sidG))
}
