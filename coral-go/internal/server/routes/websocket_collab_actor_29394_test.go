package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29394 (Hub #29391): what a server collaborator sends through the terminal socket is recorded as theirs, as POST /api/sessions/live/{name}/send records it; the owner's and a guest's socket
// are as they were; and a collaborator's input names its exact live target.

const wsCollabLink = "link-29394"

type wsCollabEnv struct {
	h      *SessionsHandler
	bs     *board.Store
	ss     *store.SessionStore
	server *httptest.Server
	tmux   *ptymanager.TmuxBackend
}

// newWSCollabEnv serves the terminal socket behind the two things the real server puts before it for a request through a Hub: the link stamp's pair in the context and the pair recorder's rows.
// A request is "through a Hub" here exactly when it carries the connector's own secret, as on the real server.
func newWSCollabEnv(t *testing.T) *wsCollabEnv {
	t.Helper()
	withLabel(t, "hub-user-0a0e0000", nil)
	backend, client := newTerminalTestTmuxBackend(t)
	bs, err := boardtest.Open(t.TempDir() + "/board.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	db, err := storetest.Open(t, t.TempDir()+"/test.db")
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	e := &wsCollabEnv{bs: bs, ss: store.NewSessionStore(db), tmux: backend}
	e.h = NewSessionsHandler(db, &config.Config{WSPollIntervalS: 1, LogDir: t.TempDir()}, backend, ptymanager.NewTmuxSessionTerminal(client), bs)
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			kind := callerDashNoCookie // a request at this computer is a person's, as the identity layer says it
			if cloud.TunneledAuthentic(req) {
				req = req.WithContext(cloud.WithVia(req.Context(), cloud.Via{LinkID: wsCollabLink, HubUser: req.Header.Get(tunnel.HubUserHeader)}))
				kind = callerHub
			}
			req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, kind))
			next.ServeHTTP(w, req)
		})
	})
	r.Use(RecordPairWrites(bs, PairRecorded{}, PairRecorded{"GET /ws/terminal/{name}": true}, r))
	r.Get("/ws/terminal/{name}", e.h.WSTerminal)
	e.server = httptest.NewServer(r)
	t.Cleanup(e.server.Close)
	return e
}

// wsCollabType is the test agents' type: one with no input box Coral knows, so a composer message is typed into the shell at once (Claude's would wait for Claude's input box, which a shell never shows).
const wsCollabType = "shelltest"

// agent starts a shell in a terminal and registers it as a live agent, and returns the terminal's name.
func (e *wsCollabEnv) agent(t *testing.T, name, sid string) string {
	t.Helper()
	require.NoError(t, e.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: wsCollabType, AgentName: name, WorkingDir: "/tmp/test"}))
	require.NoError(t, e.tmux.Spawn(name, wsCollabType, t.TempDir(), sid, "", 80, 24))
	t.Cleanup(func() { e.tmux.Kill(name) })
	return naming.SessionName(wsCollabType, sid)
}

// The headers the connector leaves on a terminal upgrade: a collaborator's (stampCollabWS), the owner's and a guest's (no owner marker: an upgrade is no owner route), and none at this computer.
func wsCollabHeaders(who string) http.Header {
	h := http.Header{}
	switch who {
	case "collab":
		h.Set(tunnel.ViaHeader, cloud.ViaSecret())
		h.Set(tunnel.HubUserHeader, "hub-user-c011ab00")
		h.Set(tunnel.HubServerCollabHeader, collabOne)
		h.Set(tunnel.HubCollabEpochHeader, "3")
	case "owner":
		h.Set(tunnel.ViaHeader, cloud.ViaSecret())
		h.Set(tunnel.HubUserHeader, "hub-user-0a0e0000")
	case "guest":
		h.Set(tunnel.ViaHeader, cloud.ViaSecret())
		h.Set(tunnel.HubUserHeader, "hub-user-90e57000")
	case "forged": // a local program that sends the collaborator headers without the connector's secret
		h.Set(tunnel.HubUserHeader, "hub-user-c011ab00")
		h.Set(tunnel.HubServerCollabHeader, collabOne)
		h.Set(tunnel.HubCollabEpochHeader, "3")
	}
	return h
}

func (e *wsCollabEnv) dial(t *testing.T, who, tmuxName, query string) (*websocket.Conn, context.Context) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	u := "ws" + e.server.URL[4:] + "/ws/terminal/" + tmuxName
	if query != "" {
		u += "?" + query
	}
	conn, _, err := websocket.Dial(ctx, u, &websocket.DialOptions{HTTPHeader: wsCollabHeaders(who)})
	require.NoError(t, err)
	t.Cleanup(func() { conn.CloseNow() })
	return conn, ctx
}

func (e *wsCollabEnv) chatSends(t *testing.T) []board.OperatorAction {
	t.Helper()
	rows, err := e.bs.ListActivity(context.Background(), board.ActivityFilter{Action: board.ActChatSend, Limit: 50})
	require.NoError(t, err)
	return rows
}

func exactQuery(sid string) string { return "agent_type=" + wsCollabType + "&session_id=" + sid }

func TestWSTerminal_TheInputActorOfACollaboratorIsTheirOwnID(t *testing.T) {
	assert.Equal(t, "collab:"+collabOne, (&terminalStream{viaHub: true, collab: collabOne}).inputActor(), "never an unnamed Hub person, never the Operator")
	assert.Equal(t, "Hub person", (&terminalStream{viaHub: true}).inputActor(), "the owner's and a guest's socket through a Hub: as before")
	assert.Equal(t, "Operator", (&terminalStream{}).inputActor(), "at this computer: as before")

	withLabel(t, "hub-user-0a0e0000", nil)
	req := func(who string) *http.Request {
		r := httptest.NewRequest(http.MethodGet, "/ws/terminal/a", nil)
		r.Header = wsCollabHeaders(who)
		return r
	}
	assert.Equal(t, collabOne, collabOf(req("collab")))
	for _, who := range []string{"owner", "guest", "forged", "local"} {
		assert.Empty(t, collabOf(req(who)), who)
	}
	half := req("collab")
	half.Header.Del(tunnel.HubCollabEpochHeader)
	assert.Empty(t, collabOf(half), "half a stamp is nobody")
	both := req("collab")
	both.Header.Set(tunnel.HubRoleHeader, tunnel.HubRoleOwner)
	assert.Empty(t, collabOf(both), "a collaborator stamp beside the owner marker is nobody")
}

// The composer's message and an Enter in the terminal, through a collaborator's socket: the socket's two rows, the Activity row and the input's maker all name the collaborator.
func TestWSTerminal_ACollaboratorsInputIsRecordedAsTheirs(t *testing.T) {
	e := newWSCollabEnv(t)
	const sid = "00000000-0000-4000-8000-0000002939a1"
	name := e.agent(t, "collab-agent", sid)
	conn, ctx := e.dial(t, "collab", name, exactQuery(sid))

	sendTerminalJSON(t, ctx, conn, map[string]any{"type": "composer_send", "data": "echo COLLAB_$((6*7))", "id": 41})
	frame := readWSFrame(t, ctx, conn, 15*time.Second, frameType("human_input"))
	require.NotNil(t, frame, "a human_input frame")
	want, err := e.bs.PersonKey(ctx, wsCollabLink, "hub-user-c011ab00")
	require.NoError(t, err)
	assert.Equal(t, want, frame["person"], "the collaborator's own (link, Hub person) pair")
	assert.NotEqual(t, board.PersonLocal, frame["person"], "never the Operator at this computer")
	require.Eventually(t, func() bool { return len(e.chatSends(t)) == 1 }, 15*time.Second, 20*time.Millisecond, "the message's Activity row")
	row := e.chatSends(t)[0]
	assert.Equal(t, "collab:"+collabOne, row.Actor)
	assert.Equal(t, "hub", row.Source)
	assert.Equal(t, "agent", row.ItemKind)
	assert.Equal(t, name, row.ItemID)

	sendTerminalJSON(t, ctx, conn, map[string]any{"type": "terminal_input", "data": "\r", "id": 42})
	require.NotNil(t, readWSFrame(t, ctx, conn, 10*time.Second, func(m map[string]any) bool { return m["type"] == "terminal_input_ack" && m["id"] == float64(42) }))
	people, err := e.bs.InputPeople(context.Background(), sid)
	require.NoError(t, err)
	assert.Equal(t, []string{want}, people, "every kept input of the socket is the collaborator's")
	assert.Len(t, e.chatSends(t), 1, "keystrokes leave no chat row, as POST .../keys leaves none")

	conn.Close(websocket.StatusNormalClosure, "")
	var streams []board.HubOperatorAction
	require.Eventually(t, func() bool {
		all, err := e.bs.RecentHubOperatorActions(context.Background(), 20)
		require.NoError(t, err)
		streams = streams[:0]
		for _, a := range all {
			if a.Kind == board.HubActionKindStream {
				streams = append(streams, a)
			}
		}
		return len(streams) == 2
	}, 10*time.Second, 20*time.Millisecond, "the socket's open and close rows")
	for _, a := range streams {
		assert.Equal(t, "collab:"+collabOne, a.HubUserID, a.Method)
		assert.Equal(t, "hub-user-c011ab00", a.HubUser, a.Method)
	}
}

// The owner's socket, a guest's at Interact and the one at this computer: no collaborator id anywhere, no new Activity row, and no new target rule (a terminal's own name still opens it).
func TestWSTerminal_TheOwnersAndAGuestsSocketAreAsBefore(t *testing.T) {
	e := newWSCollabEnv(t)
	for i, who := range []string{"owner", "guest", "local", "forged"} {
		sid := "00000000-0000-4000-8000-0000002939b" + string(rune('1'+i))
		name := e.agent(t, "plain-"+who, sid)
		conn, ctx := e.dial(t, who, name, "") // no session_id and no agent_type: as the tests of this socket have always opened it
		sendTerminalJSON(t, ctx, conn, map[string]any{"type": "composer_send", "data": "echo PLAIN_$((6*7))", "id": 7})
		frame := readWSFrame(t, ctx, conn, 15*time.Second, frameType("human_input"))
		require.NotNil(t, frame, who)
		switch who {
		case "local", "forged":
			assert.Equal(t, board.PersonLocal, frame["person"], who)
		default:
			want, err := e.bs.PersonKey(ctx, wsCollabLink, wsCollabHeaders(who).Get(tunnel.HubUserHeader))
			require.NoError(t, err)
			assert.Equal(t, want, frame["person"], who)
		}
		require.NotNil(t, readWSFrame(t, ctx, conn, 15*time.Second, func(m map[string]any) bool { return m["type"] == "terminal_input_ack" && m["id"] == float64(7) }), who)
		conn.Close(websocket.StatusNormalClosure, "")
	}
	// since task #29947 the person's own socket leaves the row POST .../send leaves (a person: here, the owner, a guest at Interact, and the local program), with no team for these standalone agents
	rows := e.chatSends(t)
	assert.Len(t, rows, 4, "one row per message, whoever sent it")
	for _, r := range rows {
		assert.Empty(t, r.Team)
		assert.NotContains(t, r.Actor, "collab:", "none of these is the collaborator")
	}
	all, err := e.bs.RecentHubOperatorActions(context.Background(), 50)
	require.NoError(t, err)
	for _, a := range all {
		assert.Empty(t, a.HubUserID, "%s %s by %s", a.Method, a.Path, a.HubUser)
	}
}

// The contract of TestSessionsSendKeys_RequireExactLiveTarget, on a collaborator's socket: no bare name, no other agent's id, no sleeping or archived agent, at the open and again at each input.
func TestWSTerminal_ACollaboratorsInputNeedsItsExactLiveTarget(t *testing.T) {
	e := newWSCollabEnv(t)
	const awake, other, sleeping, archived = "00000000-0000-4000-8000-0000002939c1", "00000000-0000-4000-8000-0000002939c2", "00000000-0000-4000-8000-0000002939c3", "00000000-0000-4000-8000-0000002939c4"
	names := map[string]string{}
	for sid, n := range map[string]string{awake: "exact-awake", other: "exact-other", sleeping: "exact-sleeping", archived: "exact-archived"} {
		names[sid] = e.agent(t, n, sid)
	}
	ctx := context.Background()
	require.NoError(t, e.ss.SetSessionSleeping(ctx, sleeping, true))
	require.NoError(t, e.ss.SetSessionArchived(ctx, archived, true))

	refusedAtOpen := func(name, query, why string) {
		t.Helper()
		conn, cctx := e.dial(t, "collab", name, query)
		_, _, err := conn.Read(cctx)
		require.Error(t, err, why)
		assert.Equal(t, websocket.StatusPolicyViolation, websocket.CloseStatus(err), why)
	}
	refusedAtOpen(names[awake], "", "a terminal name alone")
	refusedAtOpen(names[awake], "agent_type="+wsCollabType, "no session_id")
	refusedAtOpen(names[awake], "session_id="+awake, "no agent_type")
	refusedAtOpen(names[awake], exactQuery(other), "another agent's id")
	refusedAtOpen(names[awake], "agent_type=codex&session_id="+awake, "another agent type")
	refusedAtOpen(names[sleeping], exactQuery(sleeping), "a sleeping agent")
	refusedAtOpen(names[archived], exactQuery(archived), "an archived agent")
	assert.Empty(t, e.chatSends(t))

	// open on the exact, awake target; the agent is then put to sleep: the next input is refused and nothing is typed or recorded
	conn, cctx := e.dial(t, "collab", names[awake], exactQuery(awake))
	sendTerminalJSON(t, cctx, conn, map[string]any{"type": "composer_send", "data": "echo FIRST_$((6*7))", "id": 1})
	require.NotNil(t, readWSFrame(t, cctx, conn, 15*time.Second, func(m map[string]any) bool { return m["type"] == "terminal_input_ack" && m["id"] == float64(1) }))
	require.Eventually(t, func() bool { return len(e.chatSends(t)) == 1 }, 10*time.Second, 20*time.Millisecond)
	before, err := e.bs.ActorsOf(ctx, "", board.ActorTerminalInput, awake)
	require.NoError(t, err)

	require.NoError(t, e.ss.SetSessionSleeping(ctx, awake, true))
	for id, msg := range map[int]map[string]any{
		2: {"type": "composer_send", "data": "echo NEVER_$((6*7))"},
		3: {"type": "terminal_input", "data": "echo NEVER_$((7*7))\r"},
	} {
		msg["id"] = id
		sendTerminalJSON(t, cctx, conn, msg)
		frame := readWSFrame(t, cctx, conn, 10*time.Second, func(m map[string]any) bool { return m["type"] == "terminal_input_failed" && m["id"] == float64(id) })
		require.NotNil(t, frame, msg["type"])
		assert.Equal(t, true, frame["not_sent"], msg["type"])
		assert.Equal(t, "session_not_live", frame["code"], msg["type"])
		assert.Contains(t, frame["error"], "session is sleeping", msg["type"])
	}
	after, err := e.bs.ActorsOf(ctx, "", board.ActorTerminalInput, awake)
	require.NoError(t, err)
	assert.Len(t, after, len(before), "a refused input has no maker")
	assert.Len(t, e.chatSends(t), 1, "and no Activity row")
	out, err := e.tmux.Snapshot(names[awake], 200)
	require.NoError(t, err)
	assert.Contains(t, string(out), "FIRST_42", "the first message was typed")
	assert.NotContains(t, string(out), "NEVER_42")
	assert.NotContains(t, string(out), "NEVER_49")
}
