package hubproxy

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/pkg/redact"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Revoking access ends the machine side at once even when the browser never answers the close (task #28585, coral-hub #368638): the browser's close handshake is not waited for, and the owner's and
// another collaborator's streams on the same machine are not touched.
func TestRevocationEndsTheMachineStreamWithoutWaitingForTheBrowsersClose(t *testing.T) {
	first := make(chan struct{})
	gone := map[string]chan struct{}{"revoked": make(chan struct{}), "other": make(chan struct{})}
	local := http.NewServeMux()
	local.HandleFunc("/ws/terminal/x", func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		name := r.URL.Query().Get("s")
		if name == "revoked" { // the machine keeps sending until its stream is ended: none of it may reach the revoked browser once access is withdrawn
			go func() {
				for i := 0; c.Write(r.Context(), websocket.MessageText, []byte("tick")) == nil; i++ {
					if i == 1 {
						close(first) // the stream carries data before the revocation
					}
				}
			}()
		}
		for {
			_, b, err := c.Read(r.Context())
			if err != nil {
				close(gone[name])
				return
			}
			c.Write(r.Context(), websocket.MessageText, append([]byte("echo:"), b...))
		}
	})
	ls := httptest.NewServer(local)
	defer ls.Close()
	sessions := make(chan *tunnel.Session, 1)
	ths := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, err := tunnel.AcceptHTTP(w, r, func(context.Context, string) (any, error) { return "x", nil }, tunnel.SessionConfig{})
		if err == nil {
			sessions <- s
		}
	}))
	defer ths.Close()
	cs, err := tunnel.Dial(context.Background(), "ws"+strings.TrimPrefix(ths.URL, "http"), "tok", tunnel.ClientOptions{
		Handler:       &tunnel.LocalHandler{Redactor: redact.Rules, BaseURL: ls.URL, AllowPath: func(string, string) bool { return true }, MaxMode: func() tunnel.Mode { return tunnel.TierInteract }},
		AllowInsecure: true,
	})
	require.NoError(t, err)
	defer cs.Close()
	sess := <-sessions
	defer sess.Close()

	closed := make(chan struct{})
	h := NewWithOptions(tunnelResolver{sess}, Options{AllowedOrigins: []string{"hub.test"}})
	r := chi.NewRouter()
	r.Handle("/api/remote/{server}/*", http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		pol := StreamPolicy{AllowClientFrame: func() bool { return true }}
		if req.URL.Query().Get("s") == "revoked" {
			pol.Closed = closed
		}
		h.ServeHTTP(w, req.WithContext(WithStreamPolicy(req.Context(), pol)))
	}))
	hub := httptest.NewServer(r)
	defer hub.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	dial := func(name string) *websocket.Conn {
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(hub.URL, "http")+"/api/remote/srv/ws/terminal/x?s="+name, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"http://hub.test"}}})
		require.NoError(t, err)
		return c
	}
	revoked, other := dial("revoked"), dial("other")
	// The revoked browser does not read from here until the checks, so it never answers the close frame it is sent.
	require.NoError(t, other.Write(ctx, websocket.MessageText, []byte("hi")))
	_, b, err := other.Read(ctx) // the other bridge carries a frame (read until the echo, no sleep)
	require.NoError(t, err)
	require.Equal(t, "echo:hi", string(b))

	<-first
	start := time.Now()
	close(closed)
	select {
	case <-gone["revoked"]:
		assert.Less(t, time.Since(start), 2*time.Second, "the machine stream ended well inside the revocation deadline")
	case <-time.After(4 * time.Second):
		t.Fatal("the machine stream stayed open waiting for the browser's close handshake")
	}
	select {
	case <-gone["other"]:
		t.Fatal("another stream on the same machine was ended")
	default:
	}
	// The revoked browser, reading at last, gets no endless data: its stream ends, with the access-changed code when the close frame got through, or with a dropped connection when the browser's own
	// unread backlog (the machine kept sending) kept the frame from being written before the library's bound; never with anything else.
	for {
		_, _, rerr := revoked.Read(ctx)
		if rerr != nil {
			code := websocket.CloseStatus(rerr)
			assert.True(t, code == StatusAccessChanged || code == -1, "the revoked browser's stream ended with %v", rerr)
			break
		}
	}
	require.NoError(t, other.Write(ctx, websocket.MessageText, []byte("again")))
	_, b, err = other.Read(ctx)
	require.NoError(t, err)
	assert.Equal(t, "echo:again", string(b), "the other stream still carries data")
}
