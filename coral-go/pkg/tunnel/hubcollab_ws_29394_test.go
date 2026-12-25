package tunnel

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29394 (Hub #29391): a server collaborator's terminal socket is stamped with who they are, and with nothing more.

func TestTheWSActorCapabilityIsAdvertisedByItsName(t *testing.T) {
	assert.Equal(t, "server_collab_ws_actor/1", CapServerCollabWSActor)
}

// The stamp is for /ws/terminal/{name} alone, from a complete collaborator stream, and it never makes the upgrade an owner route or raises a tier.
func TestStampCollabWSOnlyACompleteStampOnATerminalUpgrade(t *testing.T) {
	full := Header{Kind: KindWS, Method: http.MethodGet, HubUser: "hub-user-1234abcd", ServerCollabID: collabA, CollabEpoch: "4"}
	forged := http.Header{HubServerCollabHeader: {collabB}, "x-coral-hub-collab-epoch": {"99"}, HubUserHeader: {"hub-user-ffffffff"}}
	for _, tc := range []struct {
		name string
		mod  func(*Header)
		path string
		want bool
	}{
		{"a terminal stream", nil, "/ws/terminal/claude-00000000-0000-4000-8000-0000000000a1", true},
		{"the dashboard's socket", nil, "/ws/coral", false},
		{"no name", nil, "/ws/terminal/", false},
		{"a longer path", nil, "/ws/terminal/a/b", false},
		{"another route", nil, "/api/sessions/live/a/info", false},
		{"half a stamp", func(h *Header) { h.CollabEpoch = "" }, "/ws/terminal/a", false},
		{"beside an owner marker", func(h *Header) { h.HubRole = HubRoleOwner }, "/ws/terminal/a", false},
		{"beside an org", func(h *Header) { h.HubOrg = teamOrg }, "/ws/terminal/a", false},
		{"no label", func(h *Header) { h.HubUser = "" }, "/ws/terminal/a", false},
		{"no stamp, forged headers", func(h *Header) { h.ServerCollabID, h.CollabEpoch = "", "" }, "/ws/terminal/a", false},
	} {
		h := full
		if tc.mod != nil {
			tc.mod(&h)
		}
		out := forged.Clone()
		stampCollab(out, h, http.MethodGet, tc.path) // as serveWS runs them: stampCollab removes what the request carried
		stampCollabWS(out, h, tc.path)
		if tc.want {
			assert.Equal(t, []string{collabA}, out.Values(HubServerCollabHeader), tc.name)
			assert.Equal(t, []string{"4"}, out.Values(HubCollabEpochHeader), tc.name)
			assert.Equal(t, []string{"hub-user-1234abcd"}, out.Values(HubUserHeader), tc.name)
		} else {
			assert.Empty(t, out.Values(HubServerCollabHeader), tc.name)
			assert.Empty(t, out.Values(HubCollabEpochHeader), tc.name)
		}
		assert.Empty(t, out.Values(HubRoleHeader), tc.name+": never the owner marker")
	}
	// Stamp, never widen: the upgrade is still a View route and no owner route, and a frame's tier is what it was.
	assert.Equal(t, TierView, Classify(http.MethodGet, "/ws/terminal/a", ""))
	assert.False(t, IsOwnerRoute(http.MethodGet, "/ws/terminal/a"))
	assert.False(t, CollabStampRoute(http.MethodGet, "/ws/terminal/a"))
	assert.Equal(t, TierInteract, FrameTier("/ws/terminal/a", []byte(`{"type":"composer_send","data":"x","id":1}`)))
	assert.Equal(t, TierInteract, FrameTier("/ws/terminal/a", []byte(`{"type":"terminal_input","data":"x"}`)))
}

// Through the real connector: the collaborator's terminal upgrade reaches the computer with their stamp; the owner's, a plain Hub person's and the dashboard socket's carry none; a stale epoch
// is refused before the computer is reached; and a revoke closes the open socket.
func TestACollaboratorsTerminalSocketIsStampedCheckedAndRevoked(t *testing.T) {
	var mu sync.Mutex
	got := map[string][]http.Header{}
	local := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/ws/") {
			w.WriteHeader(200)
			return
		}
		mu.Lock()
		got[r.URL.Path] = append(got[r.URL.Path], r.Header.Clone())
		mu.Unlock()
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		_ = c.Write(r.Context(), websocket.MessageText, []byte("open"))
		for {
			if _, _, err := c.Read(r.Context()); err != nil {
				return
			}
		}
	})
	cfg := fastCfg()
	cfg.Capabilities = func(any) []string { return []string{CapServerCollab} }
	hub := newHub(t, cfg)
	launch := func() Mode { return TierLaunch }
	sess, _ := connect(t, hub, local, func(l *LocalHandler) {
		l.MaxMode = launch
		l.AllowPath = nil
		l.AllowRequest = AllowRequest(launch)
	})
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	person := WithHubUser(WithHubTier(ctx, "interact"), "hub-user-1234abcd")
	collab := func(epoch string) context.Context { return WithHubCollab(person, HubCollab{ID: collabA, Epoch: epoch}) }
	svc := WithHubService(ctx, HubAsker{Board: "hub-collab"})
	st, err := rt(svc, sess, http.MethodPost, CollabSyncPath, `{"floors":{"`+collabA+`":"3"}}`)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, st)
	seen := func(path string) []http.Header {
		mu.Lock()
		defer mu.Unlock()
		return append([]http.Header(nil), got[path]...)
	}
	open := func(c context.Context, path string) *WSConn {
		t.Helper()
		conn, err := sess.DialWS(c, path, "", nil)
		require.NoError(t, err, path)
		t.Cleanup(func() { conn.CloseNow() })
		_, b, err := conn.Read(ctx)
		require.NoError(t, err)
		require.Equal(t, "open", string(b))
		return conn
	}

	// a stale epoch never reaches the computer
	_, err = sess.DialWS(collab("2"), "/ws/terminal/a", "", nil)
	var se *StreamError
	require.ErrorAs(t, err, &se, "below the floor")
	assert.Empty(t, seen("/ws/terminal/a"))

	mine := open(collab("3"), "/ws/terminal/a")
	hs := seen("/ws/terminal/a")
	require.Len(t, hs, 1)
	assert.Equal(t, []string{collabA}, hs[0].Values(HubServerCollabHeader))
	assert.Equal(t, []string{"3"}, hs[0].Values(HubCollabEpochHeader))
	assert.Equal(t, []string{"hub-user-1234abcd"}, hs[0].Values(HubUserHeader))
	assert.Equal(t, []string{"hub-user-1234abcd"}, hs[0].Values(ActorHeader), "the pair is recorded as before")
	assert.Empty(t, hs[0].Values(HubRoleHeader), "a collaborator is never stamped as the owner")

	// a plain Hub person, and the owner: no collaborator stamp, as before
	plain := open(person, "/ws/terminal/b")
	owner := open(WithHubRole(person, HubRoleOwner), "/ws/terminal/c")
	for _, p := range []string{"/ws/terminal/b", "/ws/terminal/c"} {
		hs = seen(p)
		require.Len(t, hs, 1, p)
		assert.Empty(t, hs[0].Values(HubServerCollabHeader), p)
		assert.Empty(t, hs[0].Values(HubCollabEpochHeader), p)
		assert.Empty(t, hs[0].Values(HubRoleHeader), p+": an upgrade is no owner route")
	}
	// the dashboard's own socket is a collaborator stream too (the floor applies) and carries no stamp
	dash := open(collab("3"), "/ws/coral")
	hs = seen("/ws/coral")
	require.Len(t, hs, 1)
	assert.Empty(t, hs[0].Values(HubServerCollabHeader))

	// a revoke closes the collaborator's open sockets and nobody else's
	st, err = rt(svc, sess, http.MethodPost, CollabRevokePath, `{"hub_server_collab":"`+collabA+`","min_epoch":"4"}`)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, st)
	for name, c := range map[string]*WSConn{"terminal": mine, "dashboard": dash} {
		rctx, rcancel := context.WithTimeout(ctx, 10*time.Second)
		_, _, err = c.Read(rctx)
		rcancel()
		require.Error(t, err, "the revoked collaborator's "+name+" socket is ended")
		require.NoError(t, ctx.Err())
	}
	for name, c := range map[string]*WSConn{"a plain person's": plain, "the owner's": owner} {
		require.NoError(t, c.Write(ctx, websocket.MessageText, []byte(`{"type":"ping"}`)), name+" socket is still open")
	}
	_, err = sess.DialWS(collab("3"), "/ws/terminal/a", "", nil)
	require.ErrorAs(t, err, &se, "the revoked epoch opens no socket")
	_ = open(collab("4"), "/ws/terminal/a")
	hs = seen("/ws/terminal/a")
	require.Len(t, hs, 2)
	assert.Equal(t, []string{"4"}, hs[1].Values(HubCollabEpochHeader), "the re-invite is stamped with its new epoch")
}
