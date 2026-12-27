package hubproxy

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29688 (Hub #383339): BindCollaboratorAgentTarget names the routed server on the two agent-typing routes, over a tunnel only.

const (
	bindCollabID = "hub-uid-0123456789abcdef0123456789abcdef"
	bindUser     = "hub-user-0123abcd"
)

// streamLog notes the request headers of every stream the connector side receives, as the hub sent them, and answers 200 itself: the connector's own collaborator gate and role checks are not under test here
// (they are the tunnel package's), only what the hub puts on the stream.
type streamLog struct {
	mu  sync.Mutex
	got []tunnel.Header
}

func (l *streamLog) ServeStream(ctx context.Context, s *tunnel.Stream) {
	l.mu.Lock()
	l.got = append(l.got, s.Header)
	l.mu.Unlock()
	_ = s.RespondWhole(tunnel.ResponseHeader{Status: http.StatusOK}, []byte("ok"))
}

func (l *streamLog) all() []tunnel.Header {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]tunnel.Header(nil), l.got...)
}

type bindResolver struct {
	sess   *tunnel.Session
	direct string
}

func (r bindResolver) Resolve(_ context.Context, id string) (Target, error) {
	switch id {
	case "srv":
		return TunnelTarget{Session: r.sess}, nil
	case "direct":
		return HTTPTarget{URL: r.direct, APIKey: "k", AllowPrivate: true}, nil
	}
	return nil, ErrUnknownServer
}

type bindRig struct {
	hub    *httptest.Server
	log    *streamLog
	direct *directLog
}

type directLog struct {
	mu  sync.Mutex
	got []http.Header
}

func (d *directLog) all() []http.Header {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]http.Header(nil), d.got...)
}

func newBindRig(t *testing.T, bind bool, tier string) *bindRig {
	t.Helper()
	dl := &directLog{}
	ds := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		dl.mu.Lock()
		dl.got = append(dl.got, r.Header.Clone())
		dl.mu.Unlock()
		_, _ = w.Write([]byte("ok"))
	}))
	t.Cleanup(ds.Close)

	sessions := make(chan *tunnel.Session, 1)
	ths := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, err := tunnel.AcceptHTTP(w, r, func(context.Context, string) (any, error) { return "x", nil }, tunnel.SessionConfig{})
		if err == nil {
			sessions <- s
		}
	}))
	t.Cleanup(ths.Close)
	rec := &streamLog{}
	cs, err := tunnel.Dial(context.Background(), "ws"+strings.TrimPrefix(ths.URL, "http"), "tok", tunnel.ClientOptions{Handler: rec, AllowInsecure: true})
	require.NoError(t, err)
	t.Cleanup(func() { cs.Close() })
	sess := <-sessions
	t.Cleanup(func() { sess.Close() })

	hub := httptest.NewUnstartedServer(nil)
	opts := Options{AllowedOrigins: []string{hub.Listener.Addr().String()}, HideServerID: true, BindCollaboratorAgentTarget: bind}
	r := chi.NewRouter()
	r.Handle("/api/remote/{server}/*", http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		ctx := tunnel.WithHubUser(req.Context(), bindUser)
		ctx = tunnel.WithHubTier(ctx, tier)
		ctx = tunnel.WithHubCollab(ctx, tunnel.HubCollab{ID: bindCollabID, Epoch: "3"})
		NewWithOptions(bindResolver{sess: sess, direct: ds.URL}, opts).ServeHTTP(w, req.WithContext(ctx))
	}))
	hub.Config.Handler = r
	hub.Start()
	t.Cleanup(hub.Close)
	return &bindRig{hub: hub, log: rec, direct: dl}
}

func (g *bindRig) do(t *testing.T, server, method, path string, hdr http.Header) int {
	t.Helper()
	req, err := http.NewRequest(method, g.hub.URL+"/api/remote/"+server+path, strings.NewReader("{}"))
	require.NoError(t, err)
	req.Header.Set("Content-Type", "application/json")
	for k, vs := range hdr {
		for _, v := range vs {
			req.Header[k] = append(req.Header[k], v) // as written: a non-canonical key stays non-canonical
		}
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	return resp.StatusCode
}

// lastStream is the stream the last request made, failing when it made none.
func (g *bindRig) lastStream(t *testing.T, before int) tunnel.Header {
	t.Helper()
	all := g.log.all()
	require.Greater(t, len(all), before, "the request reached the connector")
	return all[len(all)-1]
}

func serverValues(h http.Header) []string {
	var out []string
	for k, vs := range h {
		if strings.EqualFold(k, tunnel.HubServerHeader) {
			out = append(out, vs...)
		}
	}
	return out
}

func TestACollaboratorsSendAndKeysAreBoundToTheRoutedServerWhateverTheBrowserSent(t *testing.T) {
	g := newBindRig(t, true, "interact")
	browsers := map[string]http.Header{
		"absent":     nil,
		"wrong":      {tunnel.HubServerHeader: {"other-computer"}},
		"mixed case": {"x-coral-hub-server": {"other-computer"}},
		"upper case": {"X-CORAL-HUB-SERVER": {"other-computer"}},
		"duplicate":  {tunnel.HubServerHeader: {"one", "two"}},
		"the same":   {tunnel.HubServerHeader: {"srv"}},
	}
	for _, path := range []string{"/api/sessions/live/worker/send", "/api/sessions/live/worker/keys"} {
		for name, hdr := range browsers {
			before := len(g.log.all())
			require.Equal(t, 200, g.do(t, "srv", http.MethodPost, path, hdr), "%s %s", path, name)
			s := g.lastStream(t, before)
			assert.Equal(t, []string{"srv"}, serverValues(s.Headers), "%s with a %s browser header: exactly the routed id", path, name)
			assert.Equal(t, []string{"srv"}, s.Headers.Values(tunnel.HubServerHeader), "%s %s: one canonical value", path, name)
			// the identity fields of the stream are untouched
			assert.Equal(t, bindUser, s.HubUser)
			assert.Equal(t, "interact", s.HubTier)
			assert.Equal(t, bindCollabID, s.ServerCollabID)
			assert.Equal(t, "3", s.CollabEpoch)
		}
	}
}

func TestNothingElseIsBoundToTheServer(t *testing.T) {
	g := newBindRig(t, true, "interact")
	browser := http.Header{tunnel.HubServerHeader: {"other-computer"}, "x-coral-hub-server": {"third"}}
	for _, c := range []struct{ method, path string }{
		{http.MethodPost, "/api/sessions/live/worker/notes"},
		{http.MethodPost, "/api/sessions/live/worker/answer-prompt"},
		{http.MethodPost, "/api/sessions/live/worker/goal"},
		{http.MethodPost, "/api/sessions/live/worker/send/more"},
		{http.MethodPost, "/api/board/team/messages"},
		{http.MethodPost, "/api/board/team/external-messages"},
		{http.MethodGet, "/api/sessions/live/worker/send"},
		{http.MethodGet, "/api/sessions/live/worker/keys"},
		{http.MethodPut, "/api/sessions/live/worker/send"},
		{http.MethodPut, "/api/sessions/live/worker/keys"},
		{http.MethodDelete, "/api/sessions/live/worker/send"},
		{http.MethodDelete, "/api/sessions/live/worker/keys"},
		{http.MethodGet, "/api/sessions/live"},
	} {
		before := len(g.log.all())
		status := g.do(t, "srv", c.method, c.path, browser)
		if len(g.log.all()) == before {
			continue // refused before the connector: nothing was stamped either
		}
		s := g.lastStream(t, before)
		assert.Empty(t, serverValues(s.Headers), "%s %s (status %d): no server header, the browser's included", c.method, c.path, status)
	}
}

func TestTheBindingIsOffByDefaultAndOffForADirectRemote(t *testing.T) {
	off := newBindRig(t, false, "interact")
	for _, path := range []string{"/api/sessions/live/worker/send", "/api/sessions/live/worker/keys"} {
		before := len(off.log.all())
		require.Equal(t, 200, off.do(t, "srv", http.MethodPost, path, http.Header{tunnel.HubServerHeader: {"other-computer"}}))
		assert.Empty(t, serverValues(off.lastStream(t, before).Headers), "default options: %s is not stamped and the browser's value is gone", path)
	}

	on := newBindRig(t, true, "interact")
	for _, path := range []string{"/api/sessions/live/worker/send", "/api/sessions/live/worker/keys"} {
		n := len(on.direct.all())
		require.Equal(t, 200, on.do(t, "direct", http.MethodPost, path, http.Header{tunnel.HubServerHeader: {"other-computer"}}))
		all := on.direct.all()
		require.Greater(t, len(all), n)
		assert.Empty(t, serverValues(all[len(all)-1]), "a direct (non-tunnel) target is never stamped: %s", path)
	}
}

func TestAMissingServerIsNotForwardedAndTheBindingAddsNoRefusal(t *testing.T) {
	g := newBindRig(t, true, "interact")
	before := len(g.log.all())
	status := g.do(t, "nope", http.MethodPost, "/api/sessions/live/worker/send", nil)
	assert.Equal(t, http.StatusNotFound, status, "an unknown server is refused as before")
	assert.Len(t, g.log.all(), before, "and nothing is forwarded")
	assert.Empty(t, g.direct.all())

	// The viewer's tier travels as the hub's context set it: the binding does not read it, compare it or refuse on it (the connector decides what a View tier may do).
	view := newBindRig(t, true, "view")
	require.Equal(t, 200, view.do(t, "srv", http.MethodPost, "/api/sessions/live/worker/keys", nil))
	s := view.lastStream(t, 0)
	assert.Equal(t, "view", s.HubTier)
	assert.Equal(t, []string{"srv"}, serverValues(s.Headers))
	assert.Equal(t, bindCollabID, s.ServerCollabID)
}
