package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
)

// #25710 (the Operator): a plain terminal has no conversation to resume, so it is never put to sleep. Sleep of one is refused with a clear 400, Sleep all and a
// team's Sleep leave it as it is, and "Sleep all terminal-gone" leaves a gone terminal a gone terminal (Restart and Remove), not a plain sleeper.
func TestAPlainTerminalIsNeverPutToSleep(t *testing.T) {
	srv, handler, _, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	board := "team-x"
	add := func(id, agentType string) {
		require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: id, AgentType: agentType, AgentName: "n-" + id[len(id)-2:], WorkingDir: t.TempDir(), BoardName: &board}))
	}
	const term, gone, agent = "00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2", "00000000-0000-4000-8000-0000000000a3"
	add(term, "terminal")
	add(gone, "terminal")
	add(agent, "claude")
	require.NoError(t, ss.SetSessionSleepingFor(ctx, gone, store.SleepReasonTerminalGone))

	state := func(id string) (bool, string) {
		ls, err := ss.GetLiveSession(ctx, id)
		require.NoError(t, err)
		require.NotNil(t, ls)
		return ls.IsSleeping == 1, ptr.Value(ls.SleepReason)
	}
	post := func(path, body string) (int, map[string]any) {
		resp, err := http.Post(srv.URL+path, "application/json", strings.NewReader(body))
		require.NoError(t, err)
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	for _, id := range []string{term, gone} {
		code, out := post("/api/sessions/live/"+id+"/sleep", "")
		require.Equal(t, http.StatusBadRequest, code, "%v", out)
		assert.Equal(t, "terminal_no_sleep", out["code"])
		assert.Equal(t, terminalNoSleepWords, out["error"])
	}
	sl, _ := state(term)
	assert.False(t, sl, "the running terminal stays awake")
	_, reason := state(gone)
	assert.Equal(t, store.SleepReasonTerminalGone, reason, "the gone terminal stays a gone terminal")

	code, out := post("/api/sessions/live/sleep-gone", "")
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.EqualValues(t, 0, out["sessions_affected"], "a gone terminal is not filed under sleeping")
	_, reason = state(gone)
	assert.Equal(t, store.SleepReasonTerminalGone, reason)

	n, err := ss.SetBoardSleeping(ctx, board, true)
	require.NoError(t, err)
	assert.Equal(t, 1, n, "a team's Sleep moves only its agent, not its two terminals")
	sl, _ = state(term)
	assert.False(t, sl, "a team's Sleep leaves its terminal awake")
	require.NoError(t, ss.SetSessionSleeping(ctx, agent, false))

	rec := httptest.NewRecorder() // the test server does not mount sleep-all: call its handler
	handler.SleepAll(rec, httptest.NewRequest(http.MethodPost, "/api/sessions/live/sleep-all", nil))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	out = map[string]any{}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	assert.EqualValues(t, 1, out["sessions_affected"], "only the agent")
	sl, _ = state(term)
	assert.False(t, sl, "Sleep all leaves the terminal awake")
	sl, _ = state(agent)
	assert.True(t, sl)
}
