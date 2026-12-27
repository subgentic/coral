package hubproxy

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29713 (Hub #384014): BindServerTarget names the routed server on EVERY route of tunnel.HubTargetPatterns, on both the regular (owner) and the collaborator handler, for two computers that share names.

type twoRig struct {
	hub    *httptest.Server
	logs   map[string]*streamLog // by server id
	direct *directLog
}

// tunnelSession dials one connector and returns the hub's side of it plus what that connector received.
func tunnelSession(t *testing.T) (*tunnel.Session, *streamLog) {
	t.Helper()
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
	return sess, rec
}

type twoResolver struct {
	sess   map[string]*tunnel.Session
	direct string
}

func (r twoResolver) Resolve(_ context.Context, id string) (Target, error) {
	if s, ok := r.sess[id]; ok {
		return TunnelTarget{Session: s}, nil
	}
	if id == "direct" {
		return HTTPTarget{URL: r.direct, APIKey: "k", AllowPrivate: true}, nil
	}
	return nil, ErrUnknownServer
}

// newTwoRig serves two computers, srv-a and srv-b. shared puts a shared user's collaborator context on the request; whether the handler is the dedicated collaborator one is the caller's HideServerID in opts.
func newTwoRig(t *testing.T, opts Options, shared bool) *twoRig {
	t.Helper()
	dl := &directLog{}
	ds := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		dl.mu.Lock()
		dl.got = append(dl.got, r.Header.Clone())
		dl.mu.Unlock()
		_, _ = w.Write([]byte("ok"))
	}))
	t.Cleanup(ds.Close)
	g := &twoRig{logs: map[string]*streamLog{}, direct: dl}
	sess := map[string]*tunnel.Session{}
	for _, id := range []string{"srv-a", "srv-b"} {
		s, l := tunnelSession(t)
		sess[id], g.logs[id] = s, l
	}
	hub := httptest.NewUnstartedServer(nil)
	opts.AllowedOrigins = []string{hub.Listener.Addr().String()}
	res := twoResolver{sess: sess, direct: ds.URL}
	r := chi.NewRouter()
	r.Handle("/api/remote/{server}/*", http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		ctx := tunnel.WithHubUser(req.Context(), bindUser)
		if shared {
			ctx = tunnel.WithHubTier(ctx, "interact")
			ctx = tunnel.WithHubCollab(ctx, tunnel.HubCollab{ID: bindCollabID, Epoch: "3"})
		}
		NewWithOptions(res, opts).ServeHTTP(w, req.WithContext(ctx))
	}))
	hub.Config.Handler = r
	hub.Start()
	t.Cleanup(hub.Close)
	g.hub = hub
	return g
}

func (g *twoRig) do(t *testing.T, server, method, path string, hdr http.Header) int {
	t.Helper()
	req, err := http.NewRequest(method, g.hub.URL+"/api/remote/"+server+path, strings.NewReader("{}"))
	require.NoError(t, err)
	req.Header.Set("Content-Type", "application/json")
	for k, vs := range hdr {
		req.Header[k] = append(req.Header[k], vs...) // as written: a non-canonical key stays non-canonical
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	return resp.StatusCode
}

// last is the newest stream the connector of server got, failing when there is none beyond before.
func (g *twoRig) last(t *testing.T, server string, before int) tunnel.Header {
	t.Helper()
	all := g.logs[server].all()
	require.Greater(t, len(all), before, "the request reached %s", server)
	return all[len(all)-1]
}

func (g *twoRig) count() map[string]int {
	return map[string]int{"srv-a": len(g.logs["srv-a"].all()), "srv-b": len(g.logs["srv-b"].all())}
}

// concrete turns a pattern into a path, the same agent or team name on both computers.
func concrete(p string) string { return strings.ReplaceAll(p, "{name}", "worker") }

var browserHeaders = map[string]http.Header{
	"absent":     nil,
	"wrong":      {tunnel.HubServerHeader: {"srv-b"}},
	"mixed case": {"x-coral-hub-server": {"srv-b"}},
	"upper case": {"X-CORAL-HUB-SERVER": {"srv-b"}},
	"duplicate":  {tunnel.HubServerHeader: {"one", "two"}},
}

func handlers() map[string]struct {
	opts   Options
	shared bool
} {
	return map[string]struct {
		opts   Options
		shared bool
	}{
		"owner on the regular path":                   {Options{BindServerTarget: true}, false},
		"dedicated collaborator handler":              {Options{BindServerTarget: true, HideServerID: true}, true},
		"regular composer used by a shared user":      {Options{BindServerTarget: true}, true},
		"dedicated collaborator, both options on":     {Options{BindServerTarget: true, BindCollaboratorAgentTarget: true, HideServerID: true}, true},
		"regular composer, shared user, both options": {Options{BindServerTarget: true, BindCollaboratorAgentTarget: true}, true},
	}
}

func TestEveryHubTargetRouteIsBoundToTheRoutedComputerOnBothHandlers(t *testing.T) {
	require.Len(t, tunnel.HubTargetPatterns, 16, "this test is written for the 16 routes: a route added to the list is a decision, review it here")
	for hname, h := range handlers() {
		g := newTwoRig(t, h.opts, h.shared)
		for _, pattern := range tunnel.HubTargetPatterns {
			path := concrete(pattern)
			for _, server := range []string{"srv-a", "srv-b"} {
				other := map[string]string{"srv-a": "srv-b", "srv-b": "srv-a"}[server]
				for bname, bh := range browserHeaders {
					before := g.count()
					require.Equal(t, 200, g.do(t, server, http.MethodPost, path, bh), "%s %s %s %s", hname, server, path, bname)
					s := g.last(t, server, before[server])
					assert.Equal(t, []string{server}, serverValues(s.Headers), "%s: %s to %s with a %s browser header: exactly the routed id", hname, path, server, bname)
					assert.Equal(t, []string{server}, s.Headers.Values(tunnel.HubServerHeader), "%s %s %s: one canonical value", hname, path, bname)
					assert.Equal(t, before[other], g.count()[other], "%s: %s to %s reached the other computer", hname, path, server)
					assert.Equal(t, bindUser, s.HubUser)
				}
			}
		}
	}
}

func TestNoOtherMethodOrRouteOrTargetIsBoundAndTheBrowsersValueIsDroppedEverywhere(t *testing.T) {
	g := newTwoRig(t, Options{BindServerTarget: true}, false)
	browser := http.Header{tunnel.HubServerHeader: {"srv-b"}, "x-coral-hub-server": {"third"}}
	cases := []struct{ method, path string }{
		{http.MethodPost, "/api/sessions/live/worker/notes"},
		{http.MethodPost, "/api/sessions/live/worker/send/more"},
		{http.MethodPost, "/api/sessions/live/team/worker/send"},
		{http.MethodPost, "/api/sessions/live/team/worker/answer-prompt"},
		{http.MethodPost, "/api/sessions/live/team/worker/restart"},
		{http.MethodPost, "/api/board/team/messages"},
		{http.MethodPost, "/api/board/team/external-messages"},
		{http.MethodGet, "/api/sessions/live"},
	}
	for _, pattern := range tunnel.HubTargetPatterns {
		for _, m := range []string{http.MethodGet, http.MethodPut, http.MethodDelete, http.MethodPatch} {
			cases = append(cases, struct{ method, path string }{m, concrete(pattern)})
		}
	}
	for _, c := range cases {
		before := g.count()
		status := g.do(t, "srv-a", c.method, c.path, browser)
		if len(g.logs["srv-a"].all()) == before["srv-a"] {
			continue // refused before the connector: nothing was stamped either
		}
		s := g.last(t, "srv-a", before["srv-a"])
		assert.Empty(t, serverValues(s.Headers), "%s %s (status %d): no server header, the browser's included", c.method, c.path, status)
	}
}

func TestTheDefaultNeverStampsAndStillDropsTheBrowsersValue(t *testing.T) {
	for _, shared := range []bool{false, true} {
		g := newTwoRig(t, Options{HideServerID: shared}, shared)
		for _, pattern := range tunnel.HubTargetPatterns {
			before := g.count()
			require.Equal(t, 200, g.do(t, "srv-a", http.MethodPost, concrete(pattern), http.Header{tunnel.HubServerHeader: {"srv-b"}}))
			assert.Empty(t, serverValues(g.last(t, "srv-a", before["srv-a"]).Headers), "default options, shared=%v: %s", shared, pattern)
		}
	}
}

func TestTheOlderOptionStillStampsOnlySendAndKeysAndTheWiderOneIsOffByItself(t *testing.T) {
	g := newTwoRig(t, Options{BindCollaboratorAgentTarget: true, HideServerID: true}, true)
	for _, pattern := range tunnel.HubTargetPatterns {
		before := g.count()
		require.Equal(t, 200, g.do(t, "srv-b", http.MethodPost, concrete(pattern), http.Header{tunnel.HubServerHeader: {"srv-a"}}))
		got := serverValues(g.last(t, "srv-b", before["srv-b"]).Headers)
		if pattern == "/api/sessions/live/{name}/send" || pattern == "/api/sessions/live/{name}/keys" {
			assert.Equal(t, []string{"srv-b"}, got, pattern)
		} else {
			assert.Empty(t, got, "BindCollaboratorAgentTarget alone does not stamp %s", pattern)
		}
	}
}

func TestADirectRemoteIsNeverBoundOnAnyRoute(t *testing.T) {
	for hname, h := range handlers() {
		g := newTwoRig(t, h.opts, h.shared)
		for _, pattern := range tunnel.HubTargetPatterns {
			n := len(g.direct.all())
			require.Equal(t, 200, g.do(t, "direct", http.MethodPost, concrete(pattern), http.Header{tunnel.HubServerHeader: {"srv-b"}}), "%s %s", hname, pattern)
			all := g.direct.all()
			require.Greater(t, len(all), n)
			assert.Empty(t, serverValues(all[len(all)-1]), "%s: a direct target is never stamped: %s", hname, pattern)
		}
	}
}

// Path edge cases: the proxy stamps exactly where tunnel.ForwardsHubTarget says on the path as the handler decodes it, so the stamp and the connector's forwarding cannot disagree. Whatever the path, a stamp is
// the routed id or nothing, and never the browser's value.
func TestPathEdgeCasesAreStampedExactlyWhereTheConnectorForwardsTheHeader(t *testing.T) {
	g := newTwoRig(t, Options{BindServerTarget: true}, false)
	browser := http.Header{tunnel.HubServerHeader: {"srv-b"}}
	paths := []string{
		"/api/sessions/live/worker/send",
		"/api/sessions/live/worker/send/",  // trailing slash
		"/api/sessions/live//send",         // empty name
		"/api/sessions/live/a%2Fb/send",    // encoded slash in the name
		"/api/sessions/live/a%2fb/send",    // lower-case hex
		"/api/sessions/live/wor%6Ber/send", // an encoded letter
		"/api/sessions/live/worker/s%65nd", // an encoded letter in the verb
		"/api/sessions/live/worker/send/x", // an extra segment
		"/api/sessions/live/worker%2Fsend", // the verb folded into the name
		"/api/sessions/live/../live/worker/send",
		"/api/sessions/live/worker/./send",
		"/api/sessions/live/team/worker/sleep",
		"/api/sessions/live/team/worker/sleep/",
		"/api/sessions/live/team/a%2Fb/sleep",
		"/api/sessions/live/team/sleep",
		"/api/sessions/live/team//wake",
		"/api/sessions/live/worker/send%00",
		"/api/sessions/live/worker/send%3Fx",
		"/api/sessions/live/worker/send?x=1",
	}
	for _, p := range paths {
		raw := strings.SplitN(p, "?", 2)[0]
		dec, err := url.PathUnescape(raw)
		want := err == nil && tunnel.ForwardsHubTarget(http.MethodPost, dec)
		before := g.count()
		status := g.do(t, "srv-a", http.MethodPost, p, browser)
		if g.count()["srv-a"] == before["srv-a"] {
			assert.NotEqual(t, 200, status, "%q: a request the connector never saw was not answered", p)
			continue
		}
		got := serverValues(g.last(t, "srv-a", before["srv-a"]).Headers)
		if want {
			assert.Equal(t, []string{"srv-a"}, got, "%q (decoded %q): matches ForwardsHubTarget, so it is stamped with the routed id", p, dec)
		} else {
			assert.Empty(t, got, "%q (decoded %q): not a hub target route, so nothing is stamped and the browser's value is gone", p, dec)
		}
		assert.NotContains(t, got, "srv-b", "%q: the browser's value never gets through", p)
	}
}

// The connector's own forwarding list and the proxy's stamping list are one function: a route that the connector forwards the header on is one the proxy stamps (checked on the pattern list itself).
func TestTheStampedRoutesAreExactlyTheConnectorsForwardedRoutes(t *testing.T) {
	for _, p := range tunnel.HubTargetPatterns {
		assert.True(t, tunnel.ForwardsHubTarget(http.MethodPost, concrete(p)), p)
		assert.False(t, tunnel.ForwardsHubTarget(http.MethodGet, concrete(p)), p)
	}
}
