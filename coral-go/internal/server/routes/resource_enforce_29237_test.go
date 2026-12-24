package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Design-14170 Area 8: which agent types the shell hook holds is a setting. The names below are nobody's own: a resource called box9 that claims "cargo test".
func TestTheEnforceSettingDecidesWhichAgentTypesTheHookHolds(t *testing.T) {
	server, h, _, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	mgr, err := resources.Open(resources.Options{AgeStep: -1})
	require.NoError(t, err)
	require.NoError(t, mgr.Queue().Define(resourcequeue.Resource{Key: "box9", Slots: 1, Match: []string{"cargo test"}}))
	members := map[string]string{}
	toks := map[string]string{}
	sids := map[string]string{"claude": "eeeeeeee-29237-a000-0000-000000000001", "codex": "eeeeeeee-29237-b000-0000-000000000002", "pi": "eeeeeeee-29237-c000-0000-000000000003"}
	for typ, sid := range sids {
		require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: typ, AgentName: typ, WorkingDir: "/w"}))
		members[typ+"-"+sid] = "Agent " + typ
		toks[typ] = agentToken(t, h, sid, typ+"-"+sid)
	}
	h.SetResourceHook(resources.NewHook(mgr, resources.HookOptions{Agent: func(_ context.Context, name string) (string, bool) { m, ok := members[name]; return m, ok }}))
	policy, err := resources.OpenPolicy("")
	require.NoError(t, err)
	h.SetResourcePolicy(policy)

	n := 0
	post := func(typ string) string {
		n++
		tool := "Bash"
		if typ == "pi" {
			tool = "bash"
		}
		body, _ := json.Marshal(map[string]any{"session_id": sids[typ], "tool_use_id": "t" + string(rune('a'+n)), "tool_name": tool, "tool_input": map[string]any{"command": "cargo test --all"}})
		req, _ := http.NewRequest("POST", server.URL+"/api/sessions/live/x/pending-tool", strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(store.SessionTokenHeader, toks[typ])
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, http.StatusOK, resp.StatusCode)
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		refuse, _ := out["refuse"].(string)
		return refuse
	}
	holder := func() int { st, _ := mgr.Queue().Status("box9"); return len(st.Holders) + len(st.Queue) }

	// the default holds Claude, Codex and Pi: another agent holds the slot, so each is refused and joins the line
	_, err = mgr.Claim(ctx, "box9", "someone else", "by hand")
	require.NoError(t, err)
	for _, typ := range []string{"claude", "codex", "pi"} {
		assert.Contains(t, post(typ), "in line", "%s is held by default", typ)
	}
	before := holder()

	// the Operator leaves Codex and Pi out of the list: their commands run as they always did, and take no place
	_, err = policy.Set(resources.Policy{Enforce: []string{"claude"}})
	require.NoError(t, err)
	assert.Empty(t, post("codex"), "a type that is not listed is never held")
	assert.Empty(t, post("pi"))
	assert.Equal(t, before, holder(), "and joins no line")
	assert.Contains(t, post("claude"), "in line", "a listed type is still held")

	// an empty list holds nobody
	_, err = policy.Set(resources.Policy{Enforce: []string{}})
	require.NoError(t, err)
	assert.Empty(t, post("claude"))
}
