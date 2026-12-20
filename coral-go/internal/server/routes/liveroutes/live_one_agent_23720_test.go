package liveroutes

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/live"
)

// Task #23720: a Live link can be scoped to ONE agent, and that scope is the part of the gate that is open. Its frame is a roster of that agent alone: role, status and current task title; no board post,
// no chat, no other agent. The team link (every agent, the board's posts) stays shut.

// oneAgentHandler is the handler as shipped: the team gate (live.Open) shut and the one-agent scope open.
func oneAgentHandler(t *testing.T, h *liveBoard) *LiveHandler {
	t.Helper()
	require.False(t, live.Open, "the team gate is shut")
	require.True(t, live.OpenOneAgent, "the one-agent scope is open")
	lh := openLiveHandler(h)
	lh.open = false
	lh.oneAgent = true
	return lh
}

func oneAgentRoute(t *testing.T, method, tail string) liveCall {
	t.Helper()
	for _, r := range liveRoutes() {
		if r.method == method && strings.HasSuffix(r.path, tail) {
			return r
		}
	}
	t.Fatalf("no route %s %s", method, tail)
	return liveCall{}
}

func TestAOneAgentLinkShowsThatAgentAloneAndNoPosts(t *testing.T) {
	h := newLiveBoard(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	_, err = h.bs.Subscribe(ctx, "team", "QA Engineer", "qa-role", "sess-qa", nil, "all")
	require.NoError(t, err)
	_, err = h.bs.PostMessage(ctx, "team", "QA Engineer", "a public board post about the release", nil)
	require.NoError(t, err)
	lh := oneAgentHandler(t, h)
	lh.SetViewerHub(newFakeHub())

	code, out := oneAgentRoute(t, "POST", "/api/live/links").do(lh, `{"hub_link":"`+liveHub+`","team":"team","agent_key":"Backend Dev"}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	id := out["id"].(string)
	assert.Equal(t, "draft", out["state"])
	assert.Equal(t, "Backend Dev", out["draft"].(map[string]any)["agent_key"])

	pre := oneAgentRoute(t, "GET", "/preview")
	pre.id = id
	code, out = pre.do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	frame := out["frame"].(map[string]any)
	agents := frame["agents"].([]any)
	require.Len(t, agents, 1, "a roster of one")
	one := agents[0].(map[string]any)
	keys := []string{}
	for k := range one {
		keys = append(keys, k)
	}
	assert.ElementsMatch(t, []string{"role", "name", "status", "task"}, keys, "exactly these fields (the display name since task #28207): no chat, nothing else")
	assert.Equal(t, "backend", one["role"])
	assert.Equal(t, "Backend Dev", one["name"], "the agent's own display name, which the Hub owner's choice decides whether to show")
	assert.Empty(t, frame["posts"], "no board posts, though the board has one")
	raw, _ := json.Marshal(out)
	assert.NotContains(t, string(raw), "qa-role", "no other agent")
	assert.NotContains(t, string(raw), "a public board post", "no post text")

	// the draft taken live, then what would be pushed
	goLive := oneAgentRoute(t, "POST", "/go-live")
	goLive.id = id
	code, out2 := goLive.do(lh, `{"hash":"`+out["hash"].(string)+`","read":true}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out2)
	assert.Equal(t, "live", out2["state"])
	m, err := lh.manager()
	require.NoError(t, err)
	f, err := m.Frame(ctx, id, 1)
	require.NoError(t, err)
	require.Len(t, f.Agents, 1)
	assert.Empty(t, f.Posts)
	assert.Empty(t, f.Agents[0].Chat)
}

func TestTheTeamLinkStaysShutWhileOnlyTheOneAgentScopeIsOpen(t *testing.T) {
	h := newLiveBoard(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	lh := oneAgentHandler(t, h)
	create := oneAgentRoute(t, "POST", "/api/live/links")
	code, out := create.do(lh, `{"hub_link":"`+liveHub+`","team":"team"}`, livePerson)
	assert.Equal(t, http.StatusForbidden, code, "a link for the whole team is not made")
	assert.Equal(t, "team_link_closed", out["error"])
	m, err := lh.manager()
	require.NoError(t, err)
	assert.Empty(t, m.List(), "nothing was stored")

	// a one-agent draft cannot be widened to the team, nor given chat
	code, out = create.do(lh, `{"hub_link":"`+liveHub+`","team":"team","agent_key":"Backend Dev"}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	put := oneAgentRoute(t, "PUT", "/views")
	put.id = out["id"].(string)
	code, out = put.do(lh, `{"agent_key":""}`, livePerson)
	assert.Equal(t, http.StatusForbidden, code, "widening to the team")
	assert.Equal(t, "team_link_closed", out["error"])
	code, out = put.do(lh, `{"agent_key":"Backend Dev","chat_key":"Backend Dev"}`, livePerson)
	assert.Equal(t, http.StatusBadRequest, code, "a one-agent link has no chat")
	assert.Equal(t, "bad_views", out["error"])
}

func TestAWrongOrUnknownAgentKeyIsRefused(t *testing.T) {
	h := newLiveBoard(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	lh := oneAgentHandler(t, h)
	create := oneAgentRoute(t, "POST", "/api/live/links")
	for _, key := range []string{"Nobody", "backend dev", " "} { // an unknown name, another case, a blank
		code, out := create.do(lh, `{"hub_link":"`+liveHub+`","team":"team","agent_key":"`+key+`"}`, livePerson)
		if strings.TrimSpace(key) == "" {
			assert.Equal(t, http.StatusForbidden, code, "a blank key is no scope: the team link is shut")
			continue
		}
		assert.Equal(t, http.StatusBadRequest, code, key)
		assert.Equal(t, "bad_agent", out["error"], key)
	}
	// an agent of another team is not this team's
	_, err = h.bs.Subscribe(ctx, "other", "Elsewhere", "e", "sess-e", nil, "all")
	require.NoError(t, err)
	code, out := create.do(lh, `{"hub_link":"`+liveHub+`","team":"team","agent_key":"Elsewhere"}`, livePerson)
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Equal(t, "bad_agent", out["error"])
	m, err := lh.manager()
	require.NoError(t, err)
	assert.Empty(t, m.List())
}

// With the gate as shipped the ticker works for a one-agent link: it tells the Hub the link is live (the confirm), through the Hub link the link names; and a team link made some other way sends nothing.
func TestTheTickerPushesAOneAgentLinkUnderTheShippedGate(t *testing.T) {
	h := newLiveBoard(t)
	h.coralDir = t.TempDir()
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	calls := make(chan string, 16)
	send := func(_ context.Context, via, path string, _ []byte) ([]byte, error) {
		calls <- via + " " + path
		return []byte(`{"ok":true}`), nil
	}
	lh := oneAgentHandler(t, h)
	m, err := lh.manager()
	require.NoError(t, err)
	l, err := m.CreateScoped(ctx, liveHub, "team", "Operator", "lnk-11111111", "Backend Dev")
	require.NoError(t, err)
	p, err := m.Preview(ctx, l.ID)
	require.NoError(t, err)
	_, err = m.GoLive(ctx, l.ID, p.Hash, true)
	require.NoError(t, err)
	rctx, cancel := context.WithCancel(ctx)
	runDone := make(chan struct{})
	go func() { lh.Run(rctx, send, time.Millisecond); close(runDone) }()
	defer func() { cancel(); <-runDone }() // the ticker has returned before t.TempDir is removed: a pass still saving the link file would leave the folder not empty (task #24888)
	select {
	case c := <-calls:
		assert.Equal(t, "lnk-11111111 /live/v1/confirm", c)
	case <-time.After(5 * time.Second):
		t.Fatal("the ticker sent nothing for a one-agent link under the shipped gate")
	}
}

// v2.1.25 red (settings suites): the list tells the dashboard whether a team link can be made, so the team's Settings shows no Coral Live section while only the one-agent scope is open (it has no screen for it yet).
func TestTheLinkListSaysWhetherATeamLinkCanBeMade(t *testing.T) {
	h := newLiveBoard(t)
	list := oneAgentRoute(t, "GET", "/api/live/links")
	_, oneOnly := list.do(oneAgentHandler(t, h), "", livePerson)
	assert.Equal(t, false, oneOnly["team_open"], "only the one-agent scope is open")
	_, both := list.do(openLiveHandler(h), "", livePerson)
	assert.Equal(t, true, both["team_open"], "a team link can be made")
}
