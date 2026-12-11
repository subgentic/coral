package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #25490: GET /api/analytics/outside-calls counts the outside services an agent's tool calls reached, from its transcript: by service, agent, team and day, and nothing the call carried.
func TestOutsideCallsAreCountedPerServiceAgentTeamAndDayAndKeepNoArguments(t *testing.T) {
	resetOwnerState(t)
	withLabel(t, ownerLabel, nil)
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "outside.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	ts := store.NewTokenUsageStore(db)
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	at := now.Add(-2 * time.Hour).Format("2006-01-02T15:04:05.000Z")
	rec := func(sid, name, agentType, board string) {
		b := board
		require.NoError(t, ts.RecordUsage(t.Context(), &store.TokenUsage{SessionID: sid, AgentName: name, AgentType: agentType, BoardName: &b, Model: "m", InputTokens: 10, TotalTokens: 10, RecordedAt: at, Source: "jsonl"}))
	}
	const lead, other, codex = "25490000-0000-4000-8000-0000000000a1", "25490000-0000-4000-8000-0000000000a2", "25490000-0000-4000-8000-0000000000a3"
	rec(lead, "Lead", "claude", "alpha")
	rec(other, "Other", "claude", "beta")
	rec(codex, "Codex One", "codex", "alpha") // no rollout on disk: unread, never a zero
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "proj"), 0o755))
	use := func(ts, name, input string) string {
		return `{"type":"assistant","timestamp":"` + ts + `","message":{"content":[{"type":"tool_use","name":"` + name + `","input":` + input + `}]}}`
	}
	tr := []string{
		use("2026-12-10T04:00:00.000Z", "Bash", `{"command":"gh pr list --repo secret-org/secret-repo"}`),
		use("2026-12-10T04:01:00.000Z", "Bash", `{"command":"git push origin main"}`),
		use("2026-12-10T04:02:00.000Z", "Bash", `{"command":"ls /tmp"}`),
		use("2026-12-10T04:03:00.000Z", "Bash", `{"command":"go test ./..."}`),
		use("2026-12-10T04:04:00.000Z", "Bash", `{"command":"frobnicate --now"}`),
		use("2026-12-09T04:00:00.000Z", "Bash", `{"command":"gh api /user"}`),
		use("2026-12-09T05:00:00.000Z", "WebFetch", `{"url":"https://Docs.Example.com/p?token=SECRET"}`),
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "proj", lead+".jsonl"), []byte(strings.Join(tr, "\n")+"\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "proj", other+".jsonl"), []byte(use("2026-12-10T05:00:00.000Z", "Bash", `{"command":"npm install"}`)+"\n"), 0o644))

	h := NewTokenUsageHandler(db)
	h.SetWasteTTL(0)
	h.SetClock(func() time.Time { return now })
	var raw string
	get := func(query string, mod func(*http.Request) *http.Request) (int, map[string]any) {
		req := httptest.NewRequest(http.MethodGet, "/api/analytics/outside-calls"+query, nil)
		if mod != nil {
			req = mod(req)
		}
		rec := httptest.NewRecorder()
		h.OutsideCalls(rec, req)
		raw = rec.Body.String()
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	service := func(out map[string]any, name string) float64 {
		for _, r := range out["by_service"].([]any) {
			if m := r.(map[string]any); m["service"] == name {
				return m["calls"].(float64)
			}
		}
		return 0
	}

	code, out := get("?days=7&team=alpha", person)
	require.Equal(t, http.StatusOK, code, "%v", out)
	tot := out["totals"].(map[string]any)
	assert.Equal(t, 4.0, tot["outside_calls"], "gh, git push, and two the day before: a fetch and a gh api")
	assert.Equal(t, 1.0, tot["unknown_calls"])
	assert.Equal(t, 1.0, tot["may_reach_out"], "go test may fetch modules: counted apart")
	assert.Equal(t, 1.0, tot["sessions_read"])
	assert.Equal(t, 1.0, tot["sessions_unread"], "a Codex agent with no rollout is unread, not zero")
	assert.Equal(t, 2.0, service(out, "github-api"))
	assert.Equal(t, 1.0, service(out, "git-host"))
	assert.Equal(t, 1.0, service(out, "web:docs.example.com"))
	assert.Equal(t, 0.0, service(out, "registry:npm"), "another team's call is not in this team's")
	agents := out["by_agent"].([]any)
	require.Len(t, agents, 1)
	assert.Equal(t, "Lead", agents[0].(map[string]any)["agent"])
	assert.Equal(t, "github-api", agents[0].(map[string]any)["top_service"])
	series := out["series"].([]any)
	require.Len(t, series, 2)
	assert.Equal(t, "2026-12-09", series[0].(map[string]any)["day"])
	assert.Equal(t, 2.0, series[0].(map[string]any)["calls"])
	assert.Equal(t, "2026-12-10", series[1].(map[string]any)["day"])
	for _, bad := range []string{"secret-org", "secret-repo", "SECRET", "origin", "token", "/tmp", "frobnicate", "main"} {
		assert.NotContains(t, raw, bad, "the answer carries no command, address or argument")
	}

	_, all := get("?days=7", person)
	assert.Len(t, all["by_agent"], 2)
	assert.Equal(t, 1.0, service(all, "registry:npm"))
	_, none := get("?days=7&team=nosuchteam", person)
	assert.Empty(t, none["by_agent"], "a team no row names is empty, never every team")
	assert.Equal(t, 0.0, none["totals"].(map[string]any)["outside_calls"])
	_, oneDay := get("?days=1&team=alpha", person)
	assert.Equal(t, 2.0, oneDay["totals"].(map[string]any)["outside_calls"], "the last day only")

	for _, bad := range []string{"?days=0", "?days=x", "?team=" + strings.Repeat("a", 300)} {
		code, _ := get(bad, person)
		assert.Equal(t, http.StatusBadRequest, code, bad)
	}
	asAgent := func(req *http.Request) *http.Request {
		const sid = "11111111-2222-4333-8444-555555555555"
		return person(req.WithContext(context.WithValue(req.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: sid, SessionName: "claude-" + sid})))
	}
	code, out = get("?days=7", asAgent)
	assert.Equal(t, http.StatusForbidden, code, "an agent's token is refused")
	assert.Nil(t, out["by_agent"])
	code, _ = get("?days=7", nil)
	assert.Equal(t, http.StatusForbidden, code)
}
