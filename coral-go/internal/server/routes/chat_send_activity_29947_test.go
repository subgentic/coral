package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29947 (Goal #521, Team tab Operator Activity): a message sent to an agent leaves a chat_send row with the agent's team, a bounded line of the words and who sent it, over the HTTP send and over the
// terminal socket, for the person at this computer, the Hub owner and a server collaborator; and GET /api/activity answers it.

const csTeam = "teamsend"

// agentOnTeam is agent() with the agent on a team (a standalone one when team is "").
func (e *wsCollabEnv) agentOnTeam(t *testing.T, name, sid, team string) string {
	t.Helper()
	ls := &store.LiveSession{SessionID: sid, AgentType: wsCollabType, AgentName: name, WorkingDir: "/tmp/test"}
	if team != "" {
		ls.BoardName = &team
	}
	require.NoError(t, e.ss.RegisterLiveSession(context.Background(), ls))
	require.NoError(t, e.tmux.Spawn(name, wsCollabType, t.TempDir(), sid, "", 80, 24))
	t.Cleanup(func() { e.tmux.Kill(name) })
	return naming.SessionName(wsCollabType, sid)
}

// httpSend serves POST /api/sessions/live/{name}/send behind the Activity recorder, as the router does, for a person at this computer or (hub) a request the connector stamped.
func (e *wsCollabEnv) httpSend(t *testing.T, hub bool, user, name, sid, command string) int {
	t.Helper()
	r := chi.NewRouter()
	r.Use(ActivityRecorder(e.bs, nil))
	r.Post("/api/sessions/live/{name}/send", e.h.Send)
	req := httptest.NewRequest("POST", "/api/sessions/live/"+name+"/send", bytes.NewReader(csJSON(map[string]any{"command": command, "agent_type": wsCollabType, "session_id": sid})))
	req = asPerson(req)
	if hub {
		req.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
		req.Header.Set(tunnel.HubUserHeader, user)
		req = req.WithContext(cloud.WithVia(req.Context(), cloud.Via{LinkID: wsCollabLink, HubUser: user}))
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w.Code
}

func (e *wsCollabEnv) activityRows(t *testing.T, query string) []map[string]any {
	t.Helper()
	h := NewBoardHandler(e.bs)
	t.Cleanup(h.WaitBackground)
	r := chi.NewRouter()
	r.Get("/api/activity", func(w http.ResponseWriter, req *http.Request) { h.ListActivity(w, asPerson(req)) })
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/api/activity"+query, nil))
	require.Equal(t, 200, w.Code, w.Body.String())
	var out struct {
		Actions []map[string]any `json:"actions"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out))
	return out.Actions
}

func TestAnHTTPSendLeavesARowWithTheTeamTheWordsAndThePerson(t *testing.T) {
	e := newWSCollabEnv(t)
	const sid = "00000000-0000-4000-8000-0000002947a1"
	name := e.agentOnTeam(t, "cs-http", sid, csTeam)
	long := "please run " + strings.Repeat("the tests and report ", 30) + "\n\nthen   stop"
	require.Equal(t, 200, e.httpSend(t, false, "", name, sid, long))
	require.Equal(t, 200, e.httpSend(t, true, "hub-user-0a0e0000", name, sid, "from the hub"))

	rows := e.activityRows(t, "?team="+csTeam)
	require.Len(t, rows, 2, "one row per send, on the agent's team")
	byNote := map[string]map[string]any{}
	for _, r := range rows {
		byNote[fmt.Sprint(r["note"])] = r
		assert.Equal(t, "chat_send", r["action"])
		assert.Equal(t, "agent", r["item_kind"])
		assert.Equal(t, name, r["item_id"])
		assert.Equal(t, csTeam, r["team"])
		assert.NotEmpty(t, r["at"])
	}
	local := byNote["from the hub"]
	require.NotNil(t, local)
	want, err := e.bs.PersonKey(context.Background(), wsCollabLink, "hub-user-0a0e0000")
	require.NoError(t, err)
	assert.Equal(t, want, local["person"], "a Hub send is that Hub person")
	assert.Equal(t, "hub", local["source"])

	var plain map[string]any
	for n, r := range byNote {
		if n != "from the hub" {
			plain = r
			assert.NotContains(t, n, "\n", "one line")
			assert.NotContains(t, n, "  ", "whitespace is one space")
			assert.LessOrEqual(t, len([]rune(n)), board.ActivityNoteCap, "bounded")
			assert.True(t, strings.HasPrefix(n, "please run the tests and report"))
		}
	}
	require.NotNil(t, plain)
	assert.Equal(t, board.PersonLocal, plain["person"], "a send at this computer is the local person")
	assert.Equal(t, "local", plain["source"])
}

func TestAStandaloneAgentsSendHasNoTeamAndAnAutomatedOneLeavesNoRow(t *testing.T) {
	e := newWSCollabEnv(t)
	const sid = "00000000-0000-4000-8000-0000002947a2"
	name := e.agentOnTeam(t, "cs-solo", sid, "")
	require.Equal(t, 200, e.httpSend(t, false, "", name, sid, "to a loner"))
	rows, err := e.bs.ListActivity(context.Background(), board.ActivityFilter{Action: board.ActChatSend, Limit: 10})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Empty(t, rows[0].Team)
	assert.Equal(t, "to a loner", rows[0].Note)

	// an agent's own call (no person) records nothing
	r := chi.NewRouter()
	r.Use(ActivityRecorder(e.bs, nil))
	r.Post("/api/sessions/live/{name}/send", e.h.Send)
	req := httptest.NewRequest("POST", "/api/sessions/live/"+name+"/send", bytes.NewReader(csJSON(map[string]any{"command": "automated", "agent_type": wsCollabType, "session_id": sid})))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	rows, err = e.bs.ListActivity(context.Background(), board.ActivityFilter{Action: board.ActChatSend, Limit: 10})
	require.NoError(t, err)
	assert.Len(t, rows, 1, "no new row for a caller that is not a person (status %d)", w.Code)
}

func TestASecretInTheWordsIsRedactedInTheRowsNote(t *testing.T) {
	e := newWSCollabEnv(t)
	const sid = "00000000-0000-4000-8000-0000002947a3"
	name := e.agentOnTeam(t, "cs-secret", sid, csTeam)
	require.Equal(t, 200, e.httpSend(t, false, "", name, sid, "use token ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD for the push"))
	rows := e.activityRows(t, "?team="+csTeam)
	require.Len(t, rows, 1)
	note := fmt.Sprint(rows[0]["note"])
	assert.NotContains(t, note, "ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD", "the redactor that cleans every Activity note cleans this one")
}

func TestTheTerminalSocketLeavesTheSameRowForTheOwnerAndForACollaborator(t *testing.T) {
	e := newWSCollabEnv(t)
	cases := []struct{ who, sid, text, actor, source string }{
		{"local", "00000000-0000-4000-8000-0000002947b1", "echo LOCAL_$((6*7))", "local", "local"},
		{"owner", "00000000-0000-4000-8000-0000002947b2", "echo OWNER_$((6*7))", "", "hub"},
		{"collab", "00000000-0000-4000-8000-0000002947b3", "echo COLLAB_$((6*7))", "collab:" + collabOne, "hub"},
	}
	for i, c := range cases {
		name := e.agentOnTeam(t, fmt.Sprintf("cs-ws-%d", i), c.sid, csTeam)
		conn, ctx := e.dial(t, c.who, name, exactQuery(c.sid))
		sendTerminalJSON(t, ctx, conn, map[string]any{"type": "composer_send", "data": c.text, "id": 9})
		require.NotNil(t, readWSFrame(t, ctx, conn, 15*time.Second, func(m map[string]any) bool { return m["type"] == "terminal_input_ack" && m["id"] == float64(9) }), c.who)
		conn.Close(websocket.StatusNormalClosure, "")
	}
	require.Eventually(t, func() bool { return len(e.chatSends(t)) == 3 }, 15*time.Second, 20*time.Millisecond, "one row per socket send")
	rows := e.activityRows(t, "?team="+csTeam)
	require.Len(t, rows, 3, "one row each: a send is on one path only")
	for _, c := range cases {
		var got map[string]any
		for _, r := range rows {
			if r["note"] == c.text {
				got = r
			}
		}
		require.NotNil(t, got, c.who)
		assert.Equal(t, csTeam, got["team"], c.who)
		assert.Equal(t, c.source, got["source"], c.who)
		if c.actor != "" {
			assert.Equal(t, c.actor, got["actor"], c.who)
		}
		var want string
		switch c.who {
		case "local":
			want = board.PersonLocal
		case "owner":
			k, err := e.bs.PersonKey(context.Background(), wsCollabLink, "hub-user-0a0e0000")
			require.NoError(t, err)
			want = k
		case "collab":
			k, err := e.bs.PersonKey(context.Background(), wsCollabLink, "hub-user-c011ab00")
			require.NoError(t, err)
			want = k
		}
		assert.Equal(t, want, got["person"], c.who)
	}
}

func TestInboxActivityCountsAndCalendarStillLeaveChatSendOutAndAViewerCannotRead(t *testing.T) {
	e := newWSCollabEnv(t)
	const sid = "00000000-0000-4000-8000-0000002947c1"
	name := e.agentOnTeam(t, "cs-inbox", sid, csTeam)
	require.Equal(t, 200, e.httpSend(t, false, "", name, sid, "hello agent"))
	require.NoError(t, e.bs.RecordActivity(context.Background(), board.ActivityMeta{Actor: "local", Source: "local"}, board.ActInboxHide, "goal", "1", "", csTeam))

	h := NewBoardHandler(e.bs)
	t.Cleanup(h.WaitBackground)
	r := chi.NewRouter()
	r.Get("/api/activity", func(w http.ResponseWriter, req *http.Request) { h.ListActivity(w, asPerson(req)) })
	get := func(q string) map[string]any {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/activity"+q, nil))
		require.Equal(t, 200, w.Code, w.Body.String())
		var out map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}
	assert.Equal(t, float64(2), get("?team=" + csTeam + "&count=1")["count"], "unfiltered: both rows")
	assert.Equal(t, float64(1), get("?team=" + csTeam + "&shown=1&count=1")["count"], "Inbox Activity (shown=1) leaves chat_send out")
	month := get("?team=" + csTeam + "&shown=1&calendar=" + time.Now().UTC().Format("2006-01"))
	total := 0.0
	for _, n := range month["days"].(map[string]any) {
		total += n.(float64)
	}
	assert.Equal(t, float64(1), total, "the Calendar's dots leave chat_send out too")

	// a Hub viewer or guest (not the owner) is refused the whole read
	vr := httptest.NewRequest("GET", "/api/activity?team="+csTeam, nil)
	vr.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
	vr.Header.Set(tunnel.HubUserHeader, "hub-user-90e57000")
	vr.Header.Set(tunnel.HubRoleHeader, "viewer")
	w := httptest.NewRecorder()
	h.ListActivity(w, vr.WithContext(context.WithValue(vr.Context(), callerKindKey{}, callerHub)))
	assert.Equal(t, 403, w.Code, w.Body.String())
	assert.NotContains(t, w.Body.String(), "hello agent")
}

func csJSON(v any) []byte { b, _ := json.Marshal(v); return b }

// A message on a team's board and a reply on a task carry the person too, through the same read.
func TestAMessageAndATaskReplyRowCarryThePerson(t *testing.T) {
	e := newWSCollabEnv(t)
	h := NewBoardHandler(e.bs)
	t.Cleanup(h.WaitBackground)
	local := asPerson(httptest.NewRequest("POST", "/api/board/"+csTeam+"/messages", nil))
	h.recordWords(local, board.ActMessage, "message", "7", csTeam, "", "a note to the team")
	hubReq := asPerson(httptest.NewRequest("POST", "/api/board/"+csTeam+"/tasks/3/reply", nil))
	hubReq.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
	hubReq.Header.Set(tunnel.HubUserHeader, "hub-user-0a0e0000")
	hubReq = hubReq.WithContext(cloud.WithVia(hubReq.Context(), cloud.Via{LinkID: wsCollabLink, HubUser: "hub-user-0a0e0000"}))
	h.recordWords(hubReq, board.ActTaskReply, "task", "3", csTeam, "A task", "my reply")
	// a row of another action keeps no person
	require.NoError(t, e.bs.RecordActivity(context.Background(), board.ActivityMeta{Actor: "local", Source: "local"}, board.ActInboxHide, "goal", "1", "", csTeam))

	byAction := map[string]map[string]any{}
	for _, r := range e.activityRows(t, "?team="+csTeam) {
		byAction[fmt.Sprint(r["action"])] = r
	}
	assert.Equal(t, board.PersonLocal, byAction[board.ActMessage]["person"])
	assert.Equal(t, "a note to the team", byAction[board.ActMessage]["note"])
	want, err := e.bs.PersonKey(context.Background(), wsCollabLink, "hub-user-0a0e0000")
	require.NoError(t, err)
	assert.Equal(t, want, byAction[board.ActTaskReply]["person"])
	assert.Nil(t, byAction[board.ActInboxHide]["person"], "no person on a row that never kept one")
}
