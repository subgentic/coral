package routes

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// The url check (Queues slice 13, task #24843): Production is read from the service itself. Coral reads an https address the Operator approved, at most every 5 minutes with a 10 s limit, and the answer
// names the commit or the version the service runs; every change at or before it is reached.

func TestURLAnswerNamesACommitOrAVersion(t *testing.T) {
	sha := "4be19c07aa1b2c3d4e5f60718293a4b5c6d7e8f9"
	cases := []struct{ body, commit, version string }{
		{sha + "\n", sha, ""},
		{"  4BE19C07AA  ", "4be19c07aa", ""},
		{"v1.4.2\n", "", "v1.4.2"},
		{"1.4.2-rc.1", "", "1.4.2-rc.1"},
		{`{"commit":"` + sha + `","version":"v1.4.2","built":"20261207"}`, sha, "v1.4.2"},
		{`{"git":{"sha":"4be19c07aa"},"app":{"tag":"v2.0.0"}}`, "4be19c07aa", "v2.0.0"},
		{`{"revision":"4be19c07aa","status":"ok"}`, "4be19c07aa", ""},
		{`{"status":"ok","uptime":20261207}`, "", ""},
		{"<html>ok 20261207</html>", "", ""},
		{"", "", ""},
	}
	for _, c := range cases {
		commit, version := urlAnswer([]byte(c.body))
		assert.Equal(t, c.commit, commit, c.body)
		assert.Equal(t, c.version, version, c.body)
	}
}

// probeServer answers what body says and counts its calls.
func probeServer(t *testing.T, body *atomic.Value, hits *atomic.Int32) *httptest.Server {
	t.Helper()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case "/moved":
			http.Redirect(w, r, "/version", http.StatusFound)
		case "/broken":
			http.Error(w, "down", http.StatusServiceUnavailable)
		case "/big":
			_, _ = w.Write([]byte(body.Load().(string) + strings.Repeat(" ", 200<<10)))
		default:
			_, _ = w.Write([]byte(body.Load().(string)))
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestURLProbeReadsAtMostEveryFiveMinutesAndNeverFollowsARedirect(t *testing.T) {
	var body atomic.Value
	body.Store("v1.0.0")
	var hits atomic.Int32
	srv := probeServer(t, &body, &hits)
	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	p := newURLProbe(loopbackDial(srv))
	p.now = func() time.Time { return now }
	ctx := context.Background()

	a := p.read(ctx, srv.URL+"/version")
	require.NoError(t, a.err)
	assert.Equal(t, "v1.0.0", a.version)
	body.Store("v1.1.0")
	a = p.read(ctx, srv.URL+"/version")
	assert.Equal(t, "v1.0.0", a.version, "within 5 minutes the last answer is used")
	assert.EqualValues(t, 1, hits.Load(), "and the service is not called again")
	now = now.Add(5*time.Minute + time.Second)
	a = p.read(ctx, srv.URL+"/version")
	assert.Equal(t, "v1.1.0", a.version)
	assert.EqualValues(t, 2, hits.Load())

	a = p.read(ctx, srv.URL+"/moved")
	require.Error(t, a.err)
	assert.Contains(t, a.err.Error(), "redirect", "Coral reads only the address the Operator approved")
	assert.EqualValues(t, 3, hits.Load(), "the redirect's target was not called")
	a = p.read(ctx, srv.URL+"/broken")
	require.Error(t, a.err)
	assert.Contains(t, a.err.Error(), "503")
	a = p.read(ctx, srv.URL+"/big")
	require.NoError(t, a.err, "a long answer is read up to the limit")
	assert.Equal(t, "v1.1.0", a.version)
	a = p.read(ctx, "http://"+strings.TrimPrefix(srv.URL, "https://")+"/version")
	require.Error(t, a.err, "never plain http, even if a stored address somehow says so")
}

// urlEnv is a repository main a -> b -> c, and a service that runs b.
type urlEnv struct {
	*mergesEnv
	a, b, c string
	body    atomic.Value
	hits    atomic.Int32
	srv     *httptest.Server
	id      int64
}

func newURLEnv(t *testing.T, holds string) *urlEnv {
	e := &urlEnv{mergesEnv: newMergesEnv(t, true)}
	e.a = mergesCommit(t, e.repo, "a.txt")
	e.b = mergesCommit(t, e.repo, "b.txt")
	mergesGit(t, e.repo, "tag", "v1.2.0")
	e.c = mergesCommit(t, e.repo, "c.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side")
	side := mergesCommit(t, e.repo, "d.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.approve(t, "a work", e.a)
	e.approve(t, "b work", e.b)
	e.approve(t, "c work", e.c)
	e.approve(t, "side work", side)
	e.srv = probeServer(t, &e.body, &e.hits)
	e.h.urls = newURLProbe(loopbackDial(e.srv))
	e.id = e.queue(t, "Shop", e.repo, "mt")
	list := []board.MergeStage{{Key: "approved"},
		{Key: "merged", Word: "Merged", Reached: &board.MergeStageReached{OnBranch: "main"}},
		{Key: "production", Word: "Production", Reached: &board.MergeStageReached{URL: e.srv.URL + "/version", Holds: holds}}}
	_, err := e.bs.UpdateMergeQueue(t.Context(), e.id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	return e
}

func (e *urlEnv) rows(t *testing.T) (map[string]mergesRow, mergesReply) {
	_, got := e.read(t, "")
	by := map[string]mergesRow{}
	for _, r := range got.Rows {
		by[r.Title] = r
	}
	return by, got
}

func TestURLCheckPlacesEveryChangeAtOrBeforeTheCommitTheServiceNames(t *testing.T) {
	e := newURLEnv(t, board.URLHoldsCommit)
	e.body.Store(`{"commit":"` + e.b + `"}`)
	_, err := e.bs.DecideMergeQueueURL(t.Context(), e.id, e.srv.URL+"/version", board.URLApproved, "Operator")
	require.NoError(t, err)
	by, got := e.rows(t)
	assert.Equal(t, "production", by["a work"].Stage, "an ancestor of the commit the service runs is in production")
	assert.Equal(t, "production", by["b work"].Stage)
	assert.Equal(t, e.b[:10], by["b work"].StageValue)
	assert.Equal(t, "merged", by["c work"].Stage, "on main, not yet in production")
	assert.Equal(t, "approved", by["side work"].Stage)
	require.Len(t, got.Queue.URLChecks, 1)
	uc := got.Queue.URLChecks[0]
	assert.Equal(t, "production", uc.Stage)
	assert.Equal(t, board.URLApproved, uc.State)
	assert.Equal(t, e.b[:10], uc.Value)
	assert.NotEmpty(t, uc.ReadAt)
	assert.EqualValues(t, 1, e.hits.Load(), "one read for every row")
}

func TestURLCheckReadsAVersionAsItsTag(t *testing.T) {
	e := newURLEnv(t, board.URLHoldsVersion)
	e.body.Store("1.2.0\n")
	_, err := e.bs.DecideMergeQueueURL(t.Context(), e.id, e.srv.URL+"/version", board.URLApproved, "Operator")
	require.NoError(t, err)
	by, _ := e.rows(t)
	assert.Equal(t, "production", by["b work"].Stage, "version 1.2.0 is the tag v1.2.0")
	assert.Equal(t, "1.2.0", by["b work"].StageValue)
	assert.Equal(t, "merged", by["c work"].Stage)
}

func TestURLCheckNeverCallsAnAddressTheOperatorHasNotApproved(t *testing.T) {
	e := newURLEnv(t, board.URLHoldsCommit)
	e.body.Store(e.b)
	by, got := e.rows(t)
	assert.EqualValues(t, 0, e.hits.Load(), "a pending address is never called")
	assert.Equal(t, "unknown", by["c work"].Stage, "a change on main might be in production: the check cannot say")
	assert.Contains(t, by["c work"].StageError, "approval")
	assert.Equal(t, "approved", by["side work"].Stage, "a change not on main stays where it is")
	require.Len(t, got.Queue.URLChecks, 1)
	assert.Equal(t, board.URLPending, got.Queue.URLChecks[0].State)

	_, err := e.bs.DecideMergeQueueURL(t.Context(), e.id, e.srv.URL+"/version", board.URLDenied, "Operator")
	require.NoError(t, err)
	by, _ = e.rows(t)
	assert.EqualValues(t, 0, e.hits.Load(), "nor a denied one")
	assert.Contains(t, by["c work"].StageError, "denied")
}

func TestURLCheckThatCannotBeReadIsUnknownWithWhy(t *testing.T) {
	e := newURLEnv(t, board.URLHoldsCommit)
	e.body.Store(`{"status":"ok"}`)
	_, err := e.bs.DecideMergeQueueURL(t.Context(), e.id, e.srv.URL+"/version", board.URLApproved, "Operator")
	require.NoError(t, err)
	by, got := e.rows(t)
	assert.Equal(t, "unknown", by["c work"].Stage)
	assert.Contains(t, by["c work"].StageError, "names no commit")
	assert.NotEmpty(t, got.Queue.URLChecks[0].Error)

	e2 := newURLEnv(t, board.URLHoldsCommit)
	e2.body.Store("0123456789abcdef0123456789abcdef01234567")
	_, err = e2.bs.DecideMergeQueueURL(t.Context(), e2.id, e2.srv.URL+"/version", board.URLApproved, "Operator")
	require.NoError(t, err)
	by, _ = e2.rows(t)
	assert.Equal(t, "unknown", by["c work"].Stage)
	assert.Contains(t, by["c work"].StageError, "not in this repository", "a commit git does not have (not fetched yet)")
}

// The Operator's own edit approves the address they wrote; an Orchestrator's files one question in Needs you, on its team, with Approve and Deny.
func TestURLCheckAddressIsApprovedByTheOperatorOrAskedInNeedsYou(t *testing.T) {
	g := newQueueDefRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	repo := g.repoOf("alpha")
	stages := func(u string) []map[string]any {
		return []map[string]any{{"key": "approved"}, {"key": "production", "reached": map[string]any{"url": u, "holds": "commit"}}}
	}
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Op", "repo": repo, "teams": []string{"alpha"}, "stage_list": stages("https://shop.example/version")})
	require.Equal(t, 201, code, "%v", out)
	q, err := g.bs.GetMergeQueue(t.Context(), int64(out["id"].(float64)))
	require.NoError(t, err)
	assert.Equal(t, board.URLApproved, q.URLState("https://shop.example/version"), "the Operator wrote it: approved")

	code, out = g.do("token:The Orchestrator", "POST", "/api/merges/queues", map[string]any{"name": "Orch", "repo": repo, "teams": []string{"alpha"}, "stage_list": stages("https://shop.example/health")})
	require.Equal(t, 201, code, "%v", out)
	id := int64(out["id"].(float64))
	q, _ = g.bs.GetMergeQueue(t.Context(), id)
	assert.Equal(t, board.URLPending, q.URLState("https://shop.example/health"))
	asks, err := g.bs.OpenQueueURLAsks(t.Context(), "alpha", id)
	require.NoError(t, err)
	require.Len(t, asks, 1, "one question in Needs you")
	btns, err := g.bs.AskButtonsOf(t.Context(), "alpha", asks)
	require.NoError(t, err)
	var actions []string
	for _, b := range btns[asks[0]] {
		actions = append(actions, b.Label+"="+b.Action)
		assert.Equal(t, board.QueueURLButtonArg(id, "https://shop.example/health"), b.Arg)
	}
	assert.ElementsMatch(t, []string{"Approve=" + board.ActionApproveQueueURL, "Deny=" + board.ActionDenyQueueURL}, actions)
	msgs, _ := g.bs.ListMessages(t.Context(), "alpha", 50, 0, 0)
	var text string
	for _, m := range msgs {
		if m.ID == asks[0] {
			text = m.Content
		}
	}
	assert.True(t, strings.HasPrefix(text, "@Operator"), text)
	assert.Contains(t, text, "https://shop.example/health", "the exact address is in the question")

	code, out = g.do("token:The Orchestrator", "PATCH", "/api/merges/queues/"+queueID(id), map[string]any{"stage_list": stages("https://shop.example/health2")})
	require.Equal(t, 200, code, "%v", out)
	again, _ := g.bs.OpenQueueURLAsks(t.Context(), "alpha", id)
	require.Len(t, again, 1, "a changed address: a new question replaces the old")
	assert.NotEqual(t, asks[0], again[0])

	code, out = g.do("token:The Orchestrator", "PATCH", "/api/merges/queues/"+queueID(id), map[string]any{"stage_list": stages("https://shop.example/health2"), "url_decisions": []map[string]any{{"url": "https://shop.example/health2", "state": "approved"}}})
	require.Equal(t, 200, code, "%v", out)
	q, _ = g.bs.GetMergeQueue(t.Context(), id)
	assert.Equal(t, board.URLPending, q.URLState("https://shop.example/health2"), "a caller cannot write its own approval")
}

// The click runs on the server against the address the question was filed for: an old question never approves a changed address, and nobody but the person at this computer can click.
func TestURLCheckApproveClickApprovesTheExactAddress(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "claude-orch", nil, "all")
	require.NoError(t, err)
	list := []board.MergeStage{{Key: "approved"}, {Key: "production", Reached: &board.MergeStageReached{URL: "https://shop.example/version", Holds: "commit"}}}
	q, err := h.bs.CreateMergeQueue(ctx, board.MergeQueue{Name: "Shop", Repo: t.TempDir(), Teams: []string{"team"}, CreatedBy: "Orchestrator", Definition: board.MergeQueueDefinition{StageList: list}})
	require.NoError(t, err)
	m := &MergesHandler{bs: h.bs}
	m.askURLApprovals(ctx, "team", q)
	rg := &checksRig{h: h}
	ids, err := h.bs.OpenQueueURLAsks(ctx, "team", q.ID)
	require.NoError(t, err)
	require.Len(t, ids, 1)
	got, _ := h.bs.AskButtonsOf(ctx, "team", ids)
	var ap, deny board.AskButton
	for _, b := range got[ids[0]] {
		if b.Action == board.ActionApproveQueueURL {
			ap = b
		} else {
			deny = b
		}
	}
	code, _ := rg.click(t, ids[0], ap.ID, false, false)
	assert.Equal(t, http.StatusForbidden, code, "an agent cannot click")
	code, _ = rg.click(t, ids[0], ap.ID, true, true)
	assert.Equal(t, http.StatusForbidden, code, "nor through Coral Hub")
	code, out := rg.click(t, ids[0], ap.ID, true, false)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "approved", out["result"])
	q, _ = h.bs.GetMergeQueue(ctx, q.ID)
	assert.Equal(t, board.URLApproved, q.URLState("https://shop.example/version"))
	closed, _ := h.bs.AskIsClosed(ctx, "team", ids[0])
	assert.True(t, closed)
	_ = deny

	// an old question about an address since changed approves nothing
	list[1].Reached.URL = "https://shop.example/v2"
	q, err = h.bs.UpdateMergeQueue(ctx, q.ID, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	m.askURLApprovals(ctx, "team", q)
	ids, _ = h.bs.OpenQueueURLAsks(ctx, "team", q.ID)
	require.Len(t, ids, 1)
	got, _ = h.bs.AskButtonsOf(ctx, "team", ids)
	list[1].Reached.URL = "https://shop.example/v3"
	_, err = h.bs.UpdateMergeQueue(ctx, q.ID, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	for _, b := range got[ids[0]] {
		if b.Action == board.ActionApproveQueueURL {
			code, out = rg.click(t, ids[0], b.ID, true, false)
		}
	}
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "address_changed", out["code"])
	q, _ = h.bs.GetMergeQueue(ctx, q.ID)
	assert.Equal(t, board.URLPending, q.URLState("https://shop.example/v3"))
}

func TestURLCheckDenyClickDeniesTheAddress(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	list := []board.MergeStage{{Key: "approved"}, {Key: "production", Reached: &board.MergeStageReached{URL: "https://shop.example/version", Holds: "commit"}}}
	q, err := h.bs.CreateMergeQueue(ctx, board.MergeQueue{Name: "Shop", Repo: t.TempDir(), Teams: []string{"team"}, CreatedBy: "Orchestrator", Definition: board.MergeQueueDefinition{StageList: list}})
	require.NoError(t, err)
	(&MergesHandler{bs: h.bs}).askURLApprovals(ctx, "team", q)
	ids, _ := h.bs.OpenQueueURLAsks(ctx, "team", q.ID)
	require.Len(t, ids, 1)
	got, _ := h.bs.AskButtonsOf(ctx, "team", ids)
	for _, b := range got[ids[0]] {
		if b.Action == board.ActionDenyQueueURL {
			code, out := (&checksRig{h: h}).click(t, ids[0], b.ID, true, false)
			require.Equal(t, http.StatusOK, code, "%v", out)
			assert.Equal(t, "denied", out["result"])
		}
	}
	q, _ = h.bs.GetMergeQueue(ctx, q.ID)
	assert.Equal(t, board.URLDenied, q.URLState("https://shop.example/version"))
}

func TestAnAgentCannotOfferAQueueAddressButton(t *testing.T) {
	for _, spec := range []string{board.ActionApproveQueueURL, board.ActionDenyQueueURL, board.ActionApproveQueueURL + ":1:abc"} {
		_, err := board.ParseAskButton(1, "Approve="+spec, nil)
		assert.Error(t, err, spec)
	}
}

// loopbackDial reaches a test server on loopback: its TLS roots, and nothing blocked (the guard's own tests below keep it on).
func loopbackDial(srv *httptest.Server) urlDial {
	return urlDial{tls: srv.Client().Transport.(*http.Transport).TLSClientConfig, blocked: func(net.IP) bool { return false }}
}

// Security's MUST (#24843): the probe refuses the address it really connects to, after DNS, when it is inside; a name that resolves inside after the
// Operator approved it (DNS rebinding) is refused at connect time and the service is never called.
func TestURLProbeRefusesInsideAddressesAtConnectTime(t *testing.T) {
	var body atomic.Value
	body.Store("v1.0.0")
	var hits atomic.Int32
	srv := probeServer(t, &body, &hits)
	_, port, err := net.SplitHostPort(strings.TrimPrefix(srv.URL, "https://"))
	require.NoError(t, err)
	roots := srv.Client().Transport.(*http.Transport).TLSClientConfig
	ctx := context.Background()
	to := func(ip string) func(context.Context, string) ([]net.IPAddr, error) {
		return func(context.Context, string) ([]net.IPAddr, error) { return []net.IPAddr{{IP: net.ParseIP(ip)}}, nil }
	}

	// The guard really lets a public answer through: the same fake resolver, nothing blocked, reads the service (example.com is on httptest's certificate).
	open := newURLProbe(urlDial{tls: roots, lookup: to("127.0.0.1"), blocked: func(net.IP) bool { return false }})
	a := open.read(ctx, "https://example.com:"+port+"/version")
	require.NoError(t, a.err)
	assert.Equal(t, "v1.0.0", a.version)
	require.EqualValues(t, 1, hits.Load())

	for _, c := range []struct{ name, url, ip string }{
		{"a name that resolves to loopback", "https://example.com:" + port + "/version", "127.0.0.1"},
		{"a literal loopback address", "https://127.0.0.1:" + port + "/version", ""},
		{"the cloud metadata address", "https://example.com:" + port + "/version", "169.254.169.254"},
		{"IPv6 link-local", "https://example.com:" + port + "/version", "fe80::1"},
		{"a private address", "https://example.com:" + port + "/version", "10.0.0.5"},
		{"the unspecified address", "https://example.com:" + port + "/version", "0.0.0.0"},
		{"IPv6 loopback", "https://example.com:" + port + "/version", "::1"},
	} {
		d := urlDial{tls: roots}
		if c.ip != "" {
			d.lookup = to(c.ip)
		}
		a := newURLProbe(d).read(ctx, c.url)
		require.Error(t, a.err, c.name)
		assert.Contains(t, a.err.Error(), "inside this computer or its network", c.name)
		assert.EqualValues(t, 1, hits.Load(), c.name+": the service was not called")
	}

	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")
	p := newURLProbe(urlDial{})
	assert.Nil(t, p.client.Transport.(*http.Transport).Proxy, "no proxy from the environment: the guard checks the address Coral itself dials")
	assert.NotSame(t, http.DefaultTransport, p.client.Transport, "the probe has its own transport")
}

// panicTransport panics on its first call and answers like a service afterwards.
type panicTransport struct {
	calls atomic.Int32
	next  http.RoundTripper
}

func (p *panicTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if p.calls.Add(1) == 1 {
		panic("probe blew up")
	}
	return p.next.RoundTrip(r)
}

// Task #24983: a read that panics (recovered by safego) must not leave the address "still being read" until restart: the next ask reads it again.
func TestURLProbeReadsAgainAfterARecoveredPanic(t *testing.T) {
	var body atomic.Value
	body.Store("v1.0.0")
	var hits atomic.Int32
	srv := probeServer(t, &body, &hits)
	p := newURLProbe(loopbackDial(srv))
	pt := &panicTransport{next: p.client.Transport}
	p.client.Transport = pt
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	first := p.read(ctx, srv.URL+"/version")
	require.Error(t, first.err, "the read that panicked has no answer")
	a := p.read(ctx, srv.URL+"/version")
	require.NoError(t, a.err, "the address is read again, not stuck at 'still being read'")
	assert.Equal(t, "v1.0.0", a.version)
}
