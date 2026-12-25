package tunnel

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	collabA   = "hub-uid-0123456789abcdef0123456789abcdef"
	collabB   = "hub-uid-fedcba9876543210fedcba9876543210"
	bareHex40 = "0123456789abcdef0123456789abcdef01234567"
)

// #28585: the collaborator id is exactly a ValidHubUserID (never bare 40 hex) and the epoch a canonical decimal above zero.
func TestCollabValuesAreExactlyTheirShapes(t *testing.T) {
	assert.True(t, ValidHubUserID(collabA))
	assert.False(t, ValidHubUserID(bareHex40), "bare 40 lowercase hex is not an id")
	for _, ok := range []string{"1", "9", "10", "18446744073709551615"} {
		assert.True(t, ValidCollabEpoch(ok), ok)
	}
	for _, bad := range []string{"", "0", "00", "01", "+1", "-1", " 1", "1 ", "1\n", "1.0", "0x1", "１", "18446744073709551616", "99999999999999999999"} {
		assert.False(t, ValidCollabEpoch(bad), "%q", bad)
	}
}

// Every pair: a collaborator stamp beside any other identity is a bad header; so is half a stamp.
func TestCollabStampNeverRidesBesideAnotherIdentity(t *testing.T) {
	l := Limits{}.withDefaults()
	ok := Header{Kind: KindHTTP, Method: "GET", Path: "/api/artifacts", ServerCollabID: collabA, CollabEpoch: "3", HubUser: "hub-user-1234abcd"}
	require.NoError(t, ok.validate(l))
	for name, mod := range map[string]func(*Header){
		"owner role":     func(h *Header) { h.HubRole = HubRoleOwner },
		"guide role":     func(h *Header) { h.HubRole = HubRoleGuide },
		"org":            func(h *Header) { h.HubOrg = teamOrg },
		"team role":      func(h *Header) { h.HubTeamRole = "admin" },
		"user id":        func(h *Header) { h.HubUserID = teamUID },
		"guide board":    func(h *Header) { h.GuideBoard = "b" },
		"guide label":    func(h *Header) { h.GuideLabel = "hub-user-1234abcd" },
		"guide since":    func(h *Header) { h.GuideSince = "2026-01-01T00:00:00Z" },
		"service":        func(h *Header) { h.HubService, h.AskBoard = true, "b" },
		"ask server":     func(h *Header) { h.AskServer = "s" },
		"ask board":      func(h *Header) { h.AskBoard = "b" },
		"no epoch":       func(h *Header) { h.CollabEpoch = "" },
		"no id":          func(h *Header) { h.ServerCollabID = "" },
		"bare 40 hex id": func(h *Header) { h.ServerCollabID = bareHex40 },
		"leading zero":   func(h *Header) { h.CollabEpoch = "03" },
		"zero epoch":     func(h *Header) { h.CollabEpoch = "0" },
		"upper case id":  func(h *Header) { h.ServerCollabID = strings.ToUpper(collabA) },
		"signed epoch":   func(h *Header) { h.CollabEpoch = "+3" },
		"overflow epoch": func(h *Header) { h.CollabEpoch = "18446744073709551616" },
		"trailing space": func(h *Header) { h.ServerCollabID = collabA + " " },
	} {
		h := ok
		mod(&h)
		assert.ErrorIs(t, h.validate(l), ErrBadHeader, name)
	}
	// The connector-opened kinds take no person at all.
	art := Header{Kind: KindRelay, Method: http.MethodPost, Path: RelayArtifactPath, ContentLength: 5}
	require.True(t, validArtifactHeader(art, 100))
	art.ServerCollabID, art.CollabEpoch = collabA, "1"
	assert.False(t, validArtifactHeader(art, 100))
	assert.False(t, validInboundHeader(controlKind, Header{Kind: KindControl, Method: http.MethodPost, Path: ControlModePath, ContentLength: 5, ServerCollabID: collabA, CollabEpoch: "1"}))
}

func TestWithHubCollabKeepsBothOrNone(t *testing.T) {
	good := HubCollab{ID: collabA, Epoch: "2"}
	assert.Equal(t, good, hubCollabFrom(WithHubCollab(context.Background(), good)))
	for name, bad := range map[string]HubCollab{"no epoch": {ID: collabA}, "no id": {Epoch: "2"}, "bare hex": {ID: bareHex40, Epoch: "2"}, "bad epoch": {ID: collabA, Epoch: "02"}} {
		assert.Equal(t, HubCollab{}, hubCollabFrom(WithHubCollab(context.Background(), bad)), name)
	}
}

func TestStampCollabOnlyACompleteStampOnAnOwnerRoute(t *testing.T) {
	full := Header{Kind: KindHTTP, HubUser: "hub-user-1234abcd", ServerCollabID: collabA, CollabEpoch: "4"}
	forged := http.Header{HubServerCollabHeader: {collabB}, "x-coral-hub-collab-epoch": {"99"}}
	for _, tc := range []struct {
		name         string
		mod          func(*Header)
		method, path string
		want         bool
	}{
		{"owner route", nil, http.MethodGet, "/api/artifacts", true},
		{"not an owner route", nil, http.MethodGet, "/api/sessions/live/x/info", false},
		{"half a stamp", func(h *Header) { h.CollabEpoch = "" }, http.MethodGet, "/api/artifacts", false},
		{"beside an org", func(h *Header) { h.HubOrg = teamOrg }, http.MethodGet, "/api/artifacts", false},
		{"no stamp, forged headers", func(h *Header) { h.ServerCollabID, h.CollabEpoch = "", "" }, http.MethodGet, "/api/artifacts", false},
	} {
		h := full
		if tc.mod != nil {
			mod := tc.mod
			mod(&h)
		}
		out := forged.Clone()
		stampCollab(out, h, tc.method, tc.path)
		if tc.want {
			assert.Equal(t, collabA, out.Get(HubServerCollabHeader), tc.name)
			assert.Equal(t, "4", out.Get(HubCollabEpochHeader), tc.name)
			assert.Equal(t, "hub-user-1234abcd", out.Get(HubUserHeader), tc.name)
		} else {
			assert.Empty(t, out.Values(HubServerCollabHeader), tc.name)
			assert.Empty(t, out.Values(HubCollabEpochHeader), tc.name)
		}
	}
	// And a request's own copy never gets through scrub at all.
	assert.Empty(t, scrub(forged, http.MethodGet, "/api/artifacts").Values(HubServerCollabHeader))
}

// collab-sync: the exact body, with the paired vectors from Coral Hub.
func TestParseCollabSync(t *testing.T) {
	good := map[string]map[string]uint64{
		`{"floors":{"hub-uid-0123456789abcdef0123456789abcdef":"1"}}`: {collabA: 1},
		`{"floors":{}}`: {},
		`{"floors":{"hub-uid-0123456789abcdef0123456789abcdef":"7","hub-uid-fedcba9876543210fedcba9876543210":"18446744073709551615"}}`: {collabA: 7, collabB: 18446744073709551615},
	}
	for body, want := range good {
		got, ok := parseCollabSync([]byte(body))
		require.True(t, ok, body)
		assert.Equal(t, want, got, body)
	}
	for name, body := range map[string]string{
		"array floors":       `{"floors":[]}`,
		"no floors":          `{}`,
		"unknown field":      `{"floors":{},"extra":1}`,
		"duplicate floors":   `{"floors":{},"floors":{}}`,
		"duplicate key":      `{"floors":{"` + collabA + `":"1","` + collabA + `":"2"}}`,
		"escaped floors key": `{"\u0066loors":{}}`,
		"escaped id":         `{"floors":{"hub-uid-0123456789abcdef0123456789abcde\u0066":"1"}}`,
		"escaped decimal":    `{"floors":{"` + collabA + `":"\u0031"}}`,
		"escaped duplicate":  `{"floors":{"` + collabA + `":"1","hub-uid-0123456789abcdef0123456789abcde\u0066":"2"}}`,
		"bare hex key":       `{"floors":{"` + bareHex40 + `":"1"}}`,
		"upper key":          `{"floors":{"` + strings.ToUpper(collabA) + `":"1"}}`,
		"number epoch":       `{"floors":{"` + collabA + `":1}}`,
		"leading zero epoch": `{"floors":{"` + collabA + `":"01"}}`,
		"zero epoch":         `{"floors":{"` + collabA + `":"0"}}`,
		"signed epoch":       `{"floors":{"` + collabA + `":"+1"}}`,
		"spaced epoch":       `{"floors":{"` + collabA + `":" 1"}}`,
		"overflow epoch":     `{"floors":{"` + collabA + `":"18446744073709551616"}}`,
		"trailing text":      `{"floors":{}} x`,
		"second document":    `{"floors":{}}{"floors":{}}`,
		"empty":              ``,
		"not an object":      `[]`,
		"null floors":        `{"floors":null}`,
	} {
		_, ok := parseCollabSync([]byte(body))
		assert.False(t, ok, name)
	}
	// 4096 entries is the most.
	var b strings.Builder
	b.WriteString(`{"floors":{`)
	for i := 0; i < CollabSyncMaxEntries+1; i++ {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(`"hub-uid-` + strings.Repeat("0", 24) + hex8(i) + `":"1"`)
		if i == CollabSyncMaxEntries-1 {
			_, ok := parseCollabSync([]byte(b.String() + `}}`))
			assert.True(t, ok, "4096 entries")
		}
	}
	b.WriteString(`}}`)
	_, ok := parseCollabSync([]byte(b.String()))
	assert.False(t, ok, "4097 entries")
}

func hex8(i int) string {
	const digits = "0123456789abcdef"
	out := make([]byte, 8)
	for k := 7; k >= 0; k-- {
		out[k] = digits[i&15]
		i >>= 4
	}
	return string(out)
}

func TestParseCollabRevoke(t *testing.T) {
	id, min, ok := parseCollabRevoke([]byte(`{"hub_server_collab":"` + collabA + `","min_epoch":"5"}`))
	require.True(t, ok)
	assert.Equal(t, collabA, id)
	assert.EqualValues(t, 5, min)
	for name, body := range map[string]string{
		"bare hex":        `{"hub_server_collab":"` + bareHex40 + `","min_epoch":"5"}`,
		"no epoch":        `{"hub_server_collab":"` + collabA + `"}`,
		"no id":           `{"min_epoch":"5"}`,
		"extra":           `{"hub_server_collab":"` + collabA + `","min_epoch":"5","x":"1"}`,
		"dup":             `{"hub_server_collab":"` + collabA + `","hub_server_collab":"` + collabA + `","min_epoch":"5"}`,
		"number":          `{"hub_server_collab":"` + collabA + `","min_epoch":5}`,
		"zero":            `{"hub_server_collab":"` + collabA + `","min_epoch":"0"}`,
		"trailing":        `{"hub_server_collab":"` + collabA + `","min_epoch":"5"}x`,
		"escaped key":     `{"hub_server_\u0063ollab":"` + collabA + `","min_epoch":"5"}`,
		"escaped id":      `{"hub_server_collab":"hub-uid-0123456789abcdef0123456789abcde\u0066","min_epoch":"5"}`,
		"escaped decimal": `{"hub_server_collab":"` + collabA + `","min_epoch":"\u0035"}`,
	} {
		_, _, ok := parseCollabRevoke([]byte(body))
		assert.False(t, ok, name)
	}
}

func TestCollabStateFloorsOnlyRiseAndEndOlderStreamsOfThatCollaboratorOnly(t *testing.T) {
	var c collabState
	_, err := c.admit(collabA, 5, func() {})
	assert.ErrorIs(t, err, ErrCollabNotSynced, "a stream before the sync is refused, not queued")
	c.applySync(map[string]uint64{collabA: 3})
	var mu sync.Mutex
	ended := map[string]int{}
	end := func(k string) func() { return func() { mu.Lock(); ended[k]++; mu.Unlock() } }
	_, err = c.admit(collabA, 2, end("stale"))
	assert.ErrorIs(t, err, ErrCollabStale)
	relA3, err := c.admit(collabA, 3, end("a3"))
	require.NoError(t, err)
	defer relA3()
	_, err = c.admit(collabB, 1, end("b1"))
	require.NoError(t, err)
	_, err = c.admit(collabA, 4, end("a4")) // a higher epoch on a new stream raises the floor and ends the older one
	require.NoError(t, err)
	mu.Lock()
	assert.Equal(t, map[string]int{"a3": 1}, ended)
	mu.Unlock()
	c.applyRevoke(collabA, 2) // never lowers
	_, err = c.admit(collabA, 3, end("a3again"))
	assert.ErrorIs(t, err, ErrCollabStale)
	c.applyRevoke(collabA, 10)
	mu.Lock()
	assert.Equal(t, 1, ended["a4"])
	assert.Zero(t, ended["b1"], "another collaborator keeps running")
	mu.Unlock()
	_, err = c.admit(collabA, 10, func() {}) // re-invite at a higher epoch works at once
	assert.NoError(t, err)
}

// ---- over a real tunnel ----

func collabHub(t *testing.T, advertise bool) (*Session, *ClientSession, *[]http.Header, *sync.Mutex) {
	t.Helper()
	var mu sync.Mutex
	var got []http.Header
	block := make(chan struct{})
	t.Cleanup(func() { close(block) })
	local := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		got = append(got, r.Header.Clone())
		mu.Unlock()
		if r.Header.Get("Accept") == "text/x-hold" {
			select {
			case <-r.Context().Done():
			case <-block:
			}
			return
		}
		w.WriteHeader(200)
	})
	cfg := fastCfg()
	if advertise {
		cfg.Capabilities = func(any) []string { return []string{CapServerCollab} }
	}
	hub := newHub(t, cfg)
	launch := func() Mode { return TierLaunch }
	sess, cs := connect(t, hub, local, func(l *LocalHandler) {
		l.MaxMode = launch
		l.AllowPath = nil
		l.AllowRequest = AllowRequest(launch)
	})
	return sess, cs, &got, &mu
}

func rt(ctx context.Context, sess *Session, method, path, body string) (int, error) {
	req, _ := http.NewRequestWithContext(ctx, method, "http://x"+path, strings.NewReader(body))
	resp, err := sess.RoundTrip(req)
	if err != nil {
		return 0, err
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	lastBody = string(b)
	return resp.StatusCode, nil
}

// lastBody is the body of the answer rt last returned (tests in this file do not run in parallel).
var lastBody string

func TestCollabStreamsOverTheTunnel(t *testing.T) {
	sess, _, got, mu := collabHub(t, true)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	collab := func(id, epoch string) context.Context {
		return WithHubUser(WithHubCollab(WithHubTier(ctx, "launch"), HubCollab{ID: id, Epoch: epoch}), "hub-user-1234abcd")
	}
	svc := WithHubService(ctx, HubAsker{Board: "hub-collab"})

	// Before the sync: refused, and the local server never sees it.
	_, err := rt(collab(collabA, "3"), sess, http.MethodGet, "/api/artifacts", "")
	var se *StreamError
	require.ErrorAs(t, err, &se)
	mu.Lock()
	assert.Empty(t, *got)
	mu.Unlock()

	// A collaborator or an owner cannot post the sync, and a bad body is 400.
	st, err := rt(collab(collabA, "3"), sess, http.MethodPost, CollabSyncPath, `{"floors":{}}`)
	require.NoError(t, err)
	assert.Equal(t, http.StatusForbidden, st, "a collaborator stream cannot sync")
	st, err = rt(WithHubTier(ctx, "launch"), sess, http.MethodPost, CollabRevokePath, `{"hub_server_collab":"`+collabA+`","min_epoch":"9"}`)
	require.NoError(t, err)
	assert.Equal(t, http.StatusForbidden, st, "a person's stream cannot revoke")
	st, err = rt(svc, sess, http.MethodPost, CollabSyncPath, `{"floors":[]}`)
	require.NoError(t, err)
	assert.Equal(t, http.StatusBadRequest, st)

	// The good sync: floor 3 for A. The answer is exactly the 11 bytes {"ok":true}.
	st, err = rt(svc, sess, http.MethodPost, CollabSyncPath, `{"floors":{"`+collabA+`":"3"}}`)
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, st)
	assert.Equal(t, `{"ok":true}`, lastBody)
	_, err = rt(collab(collabA, "2"), sess, http.MethodGet, "/api/artifacts", "")
	require.ErrorAs(t, err, &se, "below the floor")
	st, err = rt(collab(collabA, "3"), sess, http.MethodGet, "/api/artifacts", "")
	require.NoError(t, err)
	assert.Equal(t, 200, st)
	mu.Lock()
	require.Len(t, *got, 1)
	assert.Equal(t, collabA, (*got)[0].Get(HubServerCollabHeader))
	assert.Equal(t, "3", (*got)[0].Get(HubCollabEpochHeader))
	assert.Empty(t, (*got)[0].Get(HubRoleHeader))
	mu.Unlock()

	// A revoke ends the open stream below the floor and only that collaborator's; the re-invite works at once.
	open := make(chan error, 1)
	go func() {
		req, _ := http.NewRequestWithContext(collab(collabA, "3"), http.MethodGet, "http://x/api/artifacts", nil)
		req.Header.Set("Accept", "text/x-hold")
		resp, e := sess.RoundTrip(req)
		if e == nil {
			_, _ = io.Copy(io.Discard, resp.Body) // a revoke ends the stream: the body ends early or errors
			resp.Body.Close()
		}
		open <- e
	}()
	require.Eventually(t, func() bool {
		select {
		case e := <-open:
			t.Fatalf("the held request ended at once: %v", e)
		default:
		}
		mu.Lock()
		defer mu.Unlock()
		return len(*got) == 2
	}, 10*time.Second, 10*time.Millisecond)
	st, err = rt(svc, sess, http.MethodPost, CollabRevokePath, `{"hub_server_collab":"`+collabA+`","min_epoch":"4"}`)
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, st)
	assert.Equal(t, `{"ok":true}`, lastBody)
	select {
	case <-open:
	case <-time.After(10 * time.Second):
		t.Fatal("the open stream below the floor was not ended")
	}
	_, err = rt(collab(collabA, "3"), sess, http.MethodGet, "/api/artifacts", "")
	require.ErrorAs(t, err, &se, "the revoked epoch is refused")
	st, err = rt(collab(collabA, "4"), sess, http.MethodGet, "/api/artifacts", "")
	require.NoError(t, err)
	assert.Equal(t, 200, st)
}

// A hub that did not advertise server_collab/1 on this connection never gets a collaborator stream served, and the hub side refuses to open one on a connector that did not say it.
func TestCollabStreamRefusedWithoutTheCapability(t *testing.T) {
	sess, _, got, mu := collabHub(t, false)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	svc := WithHubService(ctx, HubAsker{Board: "hub-collab"})
	_, err := rt(svc, sess, http.MethodPost, CollabSyncPath, `{"floors":{}}`)
	_ = err // the sync may be answered; it must not make collaborator streams work without the capability
	c := WithHubCollab(WithHubTier(ctx, "launch"), HubCollab{ID: collabA, Epoch: "1"})
	_, err = rt(c, sess, http.MethodGet, "/api/artifacts", "")
	var se *StreamError
	require.ErrorAs(t, err, &se)
	mu.Lock()
	assert.Empty(t, *got)
	mu.Unlock()

	h := Header{Kind: KindHTTP, Method: "GET", Path: "/api/artifacts", ServerCollabID: collabA, CollabEpoch: "1"}
	s2 := &Session{cfg: SessionConfig{Limits: Limits{}.withDefaults()}}
	_, err = s2.OpenStream(ctx, h)
	assert.ErrorIs(t, err, ErrCollabUnsupported)
}

// A rejected sync leaves the connection unsynced (no collaborator traffic is admitted) and a malformed revoke changes nothing.
func TestARejectedSyncAndAMalformedRevokeChangeNothing(t *testing.T) {
	sess, _, got, mu := collabHub(t, true)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	collab := func(epoch string) context.Context {
		return WithHubUser(WithHubCollab(WithHubTier(ctx, "launch"), HubCollab{ID: collabA, Epoch: epoch}), "hub-user-1234abcd")
	}
	svc := WithHubService(ctx, HubAsker{Board: "hub-collab"})
	var se *StreamError
	for _, bad := range []string{`{"floors":[]}`, `{"\u0066loors":{}}`, `{"floors":{"` + collabA + `":"01"}}`, `{"floors":{},"floors":{}}`} {
		st, err := rt(svc, sess, http.MethodPost, CollabSyncPath, bad)
		require.NoError(t, err)
		assert.Equal(t, http.StatusBadRequest, st, bad)
		_, err = rt(collab("1"), sess, http.MethodGet, "/api/artifacts", "")
		require.ErrorAs(t, err, &se, "still unsynced after: "+bad)
	}
	mu.Lock()
	assert.Empty(t, *got, "no collaborator request reached the local server")
	mu.Unlock()

	st, err := rt(svc, sess, http.MethodPost, CollabSyncPath, `{"floors":{"`+collabA+`":"3"}}`)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, st)
	for _, bad := range []string{`{"hub_server_collab":"` + collabA + `","min_epoch":"9","x":"1"}`, `{"hub_server_collab":"` + collabA + `","min_epoch":"\u0039"}`, `{"hub_server_collab":"` + collabA + `"}`} {
		st, err = rt(svc, sess, http.MethodPost, CollabRevokePath, bad)
		require.NoError(t, err)
		assert.Equal(t, http.StatusBadRequest, st, bad)
	}
	st, err = rt(collab("3"), sess, http.MethodGet, "/api/artifacts", "")
	require.NoError(t, err, "the floor is still 3")
	assert.Equal(t, 200, st)
}

// Every owner route of the table has a collaborator decision (task #28585, K3): A (stamped for a server collaborator) or D (denied: no stamp, 403 owner_only). The list is a golden file, so a new
// owner route fails here until someone chooses. COLLAB_GOLDEN_PRINT=1 prints the current list.
func TestEveryOwnerRouteHasACollabDecision(t *testing.T) {
	var lines []string
	for _, r := range OwnerRoutes() {
		c := "D"
		if collabAllowedRoute(r.Method, r.Pattern, r.Mode) {
			c = "A"
		}
		lines = append(lines, c+" "+r.Mode.String()+" "+r.Method+" "+r.Pattern)
	}
	sort.Strings(lines)
	got := strings.Join(lines, "\n") + "\n"
	if os.Getenv("COLLAB_GOLDEN_PRINT") != "" {
		fmt.Print("GOLDEN_BEGIN\n" + got + "GOLDEN_END\n")
	}
	want, err := os.ReadFile("testdata/collab_owner_routes.golden")
	require.NoError(t, err)
	assert.Equal(t, string(want), got, "an owner route was added or its collaborator decision changed: decide A or D and update testdata/collab_owner_routes.golden (Security reads that diff)")
}

// The routes a collaborator is stamped on: exactly the five write routes of the contract are in the owner table for it, and the orchestrator's, the account's and the host's are never.
func TestCollabIsNeverStampedOnTheSensitiveOwnerRoutes(t *testing.T) {
	for _, c := range []struct{ m, p string }{
		{"PUT", "/api/board/b/orchestrator-grant"}, {"GET", "/api/board/b/orchestrator-grant"}, {"PUT", "/api/custom-modes"}, // the guide roster left this list with task #29451 (hubcollab_governance_29428_test.go)
		{"POST", "/api/sessions/live/a/keep-full-access"},
		{"POST", "/api/hub-auto-accept"}, {"POST", "/api/board/b/cross-team/enable"}, {"GET", "/api/device-keys/list"}, {"PUT", "/api/system/update/settings"}, {"POST", "/api/system/update/relaunch-local"}, {"POST", "/api/system/update/install"},
		{"GET", "/api/analytics/task-costs"}, {"POST", "/api/dropbox/push"},
	} {
		assert.False(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p)
	}
	for _, c := range []struct{ m, p string }{
		{"POST", "/api/sessions/launch"}, {"POST", "/api/sessions/launch-team"}, {"POST", "/api/sessions/live/a/kill"}, {"POST", "/api/sessions/live/team/b/kill"},
		{"DELETE", "/api/teams/detail/t"}, {"POST", "/api/pinned-folders"}, {"DELETE", "/api/pinned-folders"}, {"POST", "/api/board/b/asks/1/answer"},
	} {
		assert.True(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p)
	}
}
