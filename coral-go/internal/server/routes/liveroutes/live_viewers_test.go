package liveroutes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #25883: the named viewers of a one-agent link. Every test uses a FAKE Hub (never the real one, ~/.coral or :8420).

// fakeHub is the Hub's viewer list for the links it knows, with the ways a Hub goes wrong.
type fakeHub struct {
	mu          sync.Mutex
	viewers     []live.Viewer
	down        bool          // every call fails as a transport error
	revoked     bool          // add says the link was stopped
	refuse      bool          // add says refused
	unsupported bool          // an older Hub: no viewers handler at all
	off         bool          // the owner has not turned on "the computer may manage viewers": add and remove are an unknown route
	limited     time.Duration // add says 429 and how long to wait
	reads       int
	seq         int
}

func newFakeHub() *fakeHub { return &fakeHub{} }

func (f *fakeHub) List(_ context.Context, _, _ string) ([]live.Viewer, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	if f.unsupported {
		return nil, live.ErrViewersUnsupported
	}
	if f.down {
		return nil, live.ErrHubDown
	}
	return append([]live.Viewer{}, f.viewers...), nil
}

func (f *fakeHub) Add(_ context.Context, _, _, email string) (live.Viewer, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case f.down:
		return live.Viewer{}, live.ErrHubDown
	case f.off:
		return live.Viewer{}, live.ErrViewersOff
	case f.limited > 0:
		return live.Viewer{}, &live.RateLimited{After: f.limited}
	case f.revoked:
		return live.Viewer{}, live.ErrHubRevoked
	case f.refuse:
		return live.Viewer{}, live.ErrBadViewer
	}
	f.seq++
	v := live.Viewer{ID: fmt.Sprintf("v%d", f.seq), Email: email, AddedAt: "2026-12-11T10:00:00Z"}
	f.viewers = append(f.viewers, v)
	return v, nil
}

func (f *fakeHub) Remove(_ context.Context, _, _, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.down {
		return live.ErrHubDown
	}
	if f.off {
		return live.ErrViewersOff
	}
	for i, v := range f.viewers {
		if v.ID == id {
			f.viewers = append(f.viewers[:i], f.viewers[i+1:]...)
			return nil
		}
	}
	return live.ErrBadViewer
}

// draftOneAgent makes a one-agent draft and returns the handler, the link id and its preview hash.
func draftOneAgent(t *testing.T, hub live.ViewerHub) (*LiveHandler, string, string) {
	t.Helper()
	h := newLiveBoard(t)
	h.coralDir = t.TempDir() // a data folder: the links and the kept names are files in it
	_, err := h.bs.Subscribe(context.Background(), "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	lh := oneAgentHandler(t, h)
	lh.SetViewerHub(hub)
	code, out := oneAgentRoute(t, "POST", "/api/live/links").do(lh, `{"hub_link":"`+liveHub+`","team":"team","agent_key":"Backend Dev"}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	id := out["id"].(string)
	pre := oneAgentRoute(t, "GET", "/preview")
	pre.id = id
	code, out = pre.do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	return lh, id, out["hash"].(string)
}

func viewerCall(method, tail, id string, fn func(*LiveHandler) http.HandlerFunc) liveCall {
	return liveCall{method, "/api/live/links/" + id + tail, "", id, fn}
}

func addViewer(lh *LiveHandler, id, email string) (int, map[string]any) {
	return viewerCall("POST", "/viewers", id, func(l *LiveHandler) http.HandlerFunc { return l.AddViewer }).do(lh, `{"email":`+jsonString(email)+`}`, livePerson)
}

func removeViewerCall(id string) liveCall {
	return liveCall{"POST", "/api/live/links/" + id + "/viewers/{vid}/remove", "", id, func(l *LiveHandler) http.HandlerFunc { return l.RemoveViewer }}
}

func jsonString(s string) string { b, _ := json.Marshal(s); return string(b) }

func goLiveCall(lh *LiveHandler, id, hash string) (int, map[string]any) {
	c := liveCall{"POST", "/api/live/links/" + id + "/go-live", "", id, func(l *LiveHandler) http.HandlerFunc { return l.GoLive }}
	return c.do(lh, `{"hash":"`+hash+`","read":true}`, livePerson)
}

func TestViewersAreReadFromTheHubAndEmailsAreLowerCased(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	code, out := addViewer(lh, id, "  Ann.Lee@Example.COM ")
	require.Equal(t, http.StatusOK, code, "%v", out)
	rows := out["viewers"].([]any)
	require.Len(t, rows, 1)
	assert.Equal(t, "ann.lee@example.com", rows[0].(map[string]any)["email"])
	assert.EqualValues(t, 1, out["count"])
	assert.EqualValues(t, 25, out["max"])

	// A name added elsewhere (another sign-in on the Hub) is seen: the page reads the Hub's list, not a copy.
	hub.mu.Lock()
	hub.viewers = append(hub.viewers, live.Viewer{ID: "elsewhere", Email: "bob@example.com", AddedAt: "x"})
	hub.mu.Unlock()
	before := hub.reads
	code, out = viewerCall("GET", "/viewers", id, func(l *LiveHandler) http.HandlerFunc { return l.ListViewers }).do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code)
	assert.EqualValues(t, 2, out["count"])
	assert.Greater(t, hub.reads, before, "every page open reads the Hub")
}

func TestEmailRulesGiveOneAnswerForEveryRefusal(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	long := strings.Repeat("a", 250) + "@x.io" // 255
	for _, bad := range []string{"", "no-at-sign", "two@@x.io", "sp ace@x.io", "a@b", long, "ctl\x01@x.io", "a@b@c.io"} {
		code, out := addViewer(lh, id, bad)
		assert.Equal(t, http.StatusBadRequest, code, "%q", bad)
		assert.Equal(t, "bad_viewer", out["error"], "%q", bad)
		raw, _ := json.Marshal(out)
		assert.NotContains(t, string(raw), "sign-in", "the same plain answer, no reason")
	}
	// exactly 254 is allowed
	ok := strings.Repeat("a", 244) + "@example.io" // 255? build precisely
	ok = strings.Repeat("a", 254-len("@example.io")) + "@example.io"
	require.Len(t, ok, 254)
	code, _ := addViewer(lh, id, ok)
	assert.Equal(t, http.StatusOK, code)
	assert.Empty(t, hubViewersWith(hub, "a@b"), "a refused address never reached the Hub")

	// the Hub refusing looks the same as a bad address
	hub.refuse = true
	code, out := addViewer(lh, id, "carol@example.com")
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Equal(t, "bad_viewer", out["error"])
}

func hubViewersWith(h *fakeHub, email string) []live.Viewer {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []live.Viewer
	for _, v := range h.viewers {
		if v.Email == email {
			out = append(out, v)
		}
	}
	return out
}

func TestAtMostTwentyFiveViewers(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	for i := 0; i < 25; i++ {
		code, out := addViewer(lh, id, fmt.Sprintf("p%d@example.com", i))
		require.Equal(t, http.StatusOK, code, "%d %v", i, out)
	}
	code, out := addViewer(lh, id, "p26@example.com")
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Equal(t, "bad_viewer", out["error"])
	assert.Len(t, hub.viewers, 25)
}

func TestRemovingAViewerAsksTheHubAndForgetsThemHere(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	_, out := addViewer(lh, id, "ann@example.com")
	vid := out["viewers"].([]any)[0].(map[string]any)["id"].(string)
	c := liveCall{"POST", "/api/live/links/" + id + "/viewers/" + vid + "/remove", "", id, func(l *LiveHandler) http.HandlerFunc { return l.RemoveViewer }}
	code, out := c.doVid(lh, vid)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.EqualValues(t, 0, out["count"])
	assert.Empty(t, out["kept"], "a person who removed someone does not get them offered again")
	code, out = c.doVid(lh, "../bad id")
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Equal(t, "bad_viewer", out["error"])
}

func TestAStoppedLinkTakesNoNamesAndTheNamesAreKeptOnThisComputer(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	_, out := addViewer(lh, id, "ann@example.com")
	require.EqualValues(t, 1, out["count"])
	hub.mu.Lock()
	hub.revoked = true
	hub.mu.Unlock()
	code, out := addViewer(lh, id, "bob@example.com")
	assert.Equal(t, http.StatusConflict, code, "a revoked link returns 409: a new go-live makes the link first")
	assert.Equal(t, "link_stopped", out["error"])

	// Stop, then the Hub list is empty for a NEW link; the kept name is offered in the same answer, and is never added silently.
	hub.mu.Lock()
	hub.viewers, hub.revoked = nil, false
	hub.mu.Unlock()
	code, out = viewerCall("GET", "/viewers", id, func(l *LiveHandler) http.HandlerFunc { return l.ListViewers }).do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code)
	assert.EqualValues(t, 0, out["count"], "nothing is re-shared to a kept name")
	assert.Equal(t, []any{"ann@example.com"}, out["kept"])
	assert.Contains(t, out["kept_where"], "this computer")
	assert.Empty(t, hubViewersWith(hub, "ann@example.com"))
	// where: a file in the data folder, owner only
	p := filepath.Join(lh.coralDir(), keptFile)
	st, err := os.Stat(p)
	require.NoError(t, err)
	assert.Equal(t, os.FileMode(0o600), st.Mode().Perm())
}

func TestGoLiveReadsTheHubAndAHubThatIsDownOrRefusingNeverLooksLive(t *testing.T) {
	hub := newFakeHub()
	lh, id, hash := draftOneAgent(t, hub)
	hub.mu.Lock()
	hub.down = true
	hub.mu.Unlock()
	code, out := goLiveCall(lh, id, hash)
	assert.Equal(t, http.StatusBadGateway, code)
	assert.Equal(t, "hub_unavailable", out["error"])
	m, err := lh.manager()
	require.NoError(t, err)
	l, err := m.Get(id)
	require.NoError(t, err)
	assert.Equal(t, live.StateDraft, l.State, "still a draft: it does not look live")
	assert.Empty(t, m.Drain(), "no confirm was queued for the Hub")

	hub.mu.Lock()
	hub.down = false
	hub.viewers = []live.Viewer{{ID: "v1", Email: "ann@example.com", AddedAt: "x"}, {ID: "v2", Email: "bob@example.com", AddedAt: "x"}}
	hub.mu.Unlock()
	code, out = goLiveCall(lh, id, hash)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "live", out["state"])
	assert.Equal(t, map[string]any{"count": float64(2), "read": true}, out["viewers"], "N people can watch")

	// The list page says the same, read now; a Hub that stops answering shows no number.
	list := oneAgentRoute(t, "GET", "/api/live/links")
	code, out = list.do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code)
	link := out["links"].([]any)[0].(map[string]any)
	assert.Equal(t, map[string]any{"count": float64(2), "read": true}, link["viewers"])
	hub.mu.Lock()
	hub.down = true
	hub.mu.Unlock()
	_, out = list.do(lh, "", livePerson)
	link = out["links"].([]any)[0].(map[string]any)
	assert.Equal(t, map[string]any{"count": float64(0), "read": false}, link["viewers"], "the page must not show a number the Hub did not give")
}

func TestConfirmAgainAndResumeReadTheHubFirst(t *testing.T) {
	hub := newFakeHub()
	lh, id, hash := draftOneAgent(t, hub)
	code, _ := goLiveCall(lh, id, hash)
	require.Equal(t, http.StatusOK, code)
	reconfirm := viewerCall("POST", "/reconfirm", id, func(l *LiveHandler) http.HandlerFunc { return l.Reconfirm })
	before := hub.reads
	code, _ = reconfirm.do(lh, `{}`, livePerson)
	assert.Equal(t, http.StatusOK, code)
	assert.Greater(t, hub.reads, before, "confirm reads the list again")
	hub.mu.Lock()
	hub.down = true
	hub.mu.Unlock()
	code, out := reconfirm.do(lh, `{}`, livePerson)
	assert.Equal(t, http.StatusBadGateway, code)
	assert.Equal(t, "hub_unavailable", out["error"])

	// a pause needs confirming again (resume), which also reads the Hub
	hub.mu.Lock()
	hub.down = false
	hub.mu.Unlock()
	pause := viewerCall("POST", "/pause", id, func(l *LiveHandler) http.HandlerFunc { return l.Pause })
	code, out = pause.do(lh, `{}`, livePerson)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, "paused", out["state"])
	resume := viewerCall("POST", "/resume", id, func(l *LiveHandler) http.HandlerFunc { return l.Resume })
	hub.mu.Lock()
	hub.down = true
	hub.mu.Unlock()
	code, _ = resume.do(lh, `{"hash":"`+hash+`"}`, livePerson)
	assert.Equal(t, http.StatusBadGateway, code, "a paused link does not come back while the Hub cannot be read")
	hub.mu.Lock()
	hub.down = false
	hub.mu.Unlock()
	code, out = resume.do(lh, `{"hash":"`+hash+`"}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "live", out["state"])
}

func TestTheViewerRoutesAreLocalOnlyAndAPersonsAlone(t *testing.T) {
	hub := newFakeHub()
	lh, id, hash := draftOneAgent(t, hub)
	tunneled := func(r *http.Request) {
		livePerson(r)
		r.Header.Set(tunnel.ViaHeader, "anything")
	}
	agent := func(r *http.Request) {
		r.Header.Set("X-Coral-Session-Token", "t")
		*r = *r.WithContext(context.WithValue(r.Context(), routekit.CallerKindKey{}, routekit.CallerDashCookie))
	}
	calls := []liveCall{
		viewerCall("GET", "/viewers", id, func(l *LiveHandler) http.HandlerFunc { return l.ListViewers }),
		viewerCall("POST", "/viewers", id, func(l *LiveHandler) http.HandlerFunc { return l.AddViewer }),
		{"POST", "/api/live/links/" + id + "/viewers/v1/remove", "", id, func(l *LiveHandler) http.HandlerFunc { return l.RemoveViewer }},
		viewerCall("POST", "/go-live", id, func(l *LiveHandler) http.HandlerFunc { return l.GoLive }),
		viewerCall("POST", "/reconfirm", id, func(l *LiveHandler) http.HandlerFunc { return l.Reconfirm }),
		viewerCall("POST", "/resume", id, func(l *LiveHandler) http.HandlerFunc { return l.Resume }),
	}
	for _, c := range calls {
		for name, mod := range map[string]func(*http.Request){"tunnelled": tunneled, "agent": agent} {
			code, out := c.do(lh, `{"email":"x@y.io","hash":"`+hash+`","read":true}`, mod)
			assert.Equal(t, http.StatusForbidden, code, "%s %s %s", name, c.method, c.path)
			assert.Equal(t, "operator_only", out["error"])
		}
	}
	assert.Empty(t, hub.viewers, "nothing reached the Hub")
	assert.Zero(t, hub.reads, "and the Hub was not even read")
	_ = cloud.Tunneled
}

func TestAskMeAgainIsAtMostSevenDaysAndNeverIsNotOffered(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	put := viewerCall("PUT", "/views", id, func(l *LiveHandler) http.HandlerFunc { return l.SetViews })
	for _, days := range []int{8, 30, 90} {
		code, out := put.do(lh, fmt.Sprintf(`{"agent_key":"Backend Dev","period_days":%d}`, days), livePerson)
		assert.Equal(t, http.StatusBadRequest, code, "%d days", days)
		assert.Equal(t, "bad_period", out["error"])
	}
	code, out := put.do(lh, `{"agent_key":"Backend Dev","period_days":7}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.EqualValues(t, 7, out["period_days"])
	code, out = put.do(lh, `{"agent_key":"Backend Dev"}`, livePerson)
	require.Equal(t, http.StatusOK, code)
	assert.EqualValues(t, 7, out["period_days"], "left blank, it starts at 7 days")
}

func TestTheAgentRestartingWhileLiveKeepsTheLinkLiveAndTheFrameOneAgent(t *testing.T) {
	hub := newFakeHub()
	lh, id, hash := draftOneAgent(t, hub)
	status := live.AgentState{}
	lh.SetAgentState(func(string) live.AgentState { return status })
	code, out := goLiveCall(lh, id, hash)
	require.Equal(t, http.StatusOK, code, "%v", out)

	// the agent's session restarts: its state changes under the link; the frame follows it and still shows that one agent only
	status = live.AgentState{Waiting: true}
	m, err := lh.manager()
	require.NoError(t, err)
	require.NoError(t, m.Tick(context.Background()))
	l, err := m.Get(id)
	require.NoError(t, err)
	assert.Equal(t, live.StateLive, l.State)
	f, err := m.Frame(context.Background(), id, 1)
	require.NoError(t, err)
	require.Len(t, f.Agents, 1)
	assert.Empty(t, f.Posts)

	// Coral itself restarting brings a live link back from the file as it was (no chat, same computer): the viewers are read again at the next confirm.
	lh2 := handlerFor(&liveBoard{bs: lh.bs, coralDir: lh.coralDir()})
	lh2.open, lh2.oneAgent = false, true
	lh2.machineID = lh.machineID
	lh2.hubLinks = lh.hubLinks
	lh2.SetViewerHub(hub)
	m2, err := lh2.manager()
	require.NoError(t, err)
	l2, err := m2.Get(id)
	require.NoError(t, err)
	assert.Equal(t, live.StateLive, l2.State)
}

// The three calls over the tunnel: strictly decoded, sent only to the Hub link's own stream, bodies closed.
func TestTheTunnelViewerHubSendsTheThreePathsAndDecodesStrictly(t *testing.T) {
	type sent struct{ via, path, body string }
	var got []sent
	reply := `{"viewers":[{"id":"v1","email":"ann@example.com","added_at":"2026-12-11T10:00:00Z","last_viewed_at":null}]}`
	h := live.TunnelViewerHub{Send: func(_ context.Context, via, path string, body []byte) ([]byte, error) {
		got = append(got, sent{via, path, string(body)})
		return []byte(reply), nil
	}}
	vs, err := h.List(context.Background(), "lnk", liveHub)
	require.NoError(t, err)
	require.Len(t, vs, 1)
	assert.Equal(t, sent{"lnk", tunnel.LiveViewersPath, `{"link":"` + liveHub + `"}`}, got[0])

	reply = `{"viewer":{"id":"v2","email":"bob@example.com","added_at":"x","last_viewed_at":"y"}}`
	v, err := h.Add(context.Background(), "lnk", liveHub, " Bob@Example.com ")
	require.NoError(t, err)
	assert.Equal(t, "v2", v.ID)
	assert.Equal(t, tunnel.LiveViewersAddPath, got[1].path)
	assert.JSONEq(t, `{"link":"`+liveHub+`","email":"bob@example.com"}`, got[1].body, "lower-cased before it leaves")

	reply = `{"ok":true}`
	require.NoError(t, h.Remove(context.Background(), "lnk", liveHub, "v2"))
	assert.Equal(t, tunnel.LiveViewersRemovePath, got[2].path)

	// outside the shape is a Hub that is down: an unknown key, a second value, a bad email, too many
	many := make([]string, 26)
	for i := range many {
		many[i] = fmt.Sprintf(`{"id":"v%d","email":"p%d@example.com","added_at":"x","last_viewed_at":null}`, i, i)
	}
	for _, bad := range []string{`{"viewers":[],"extra":1}`, `{"viewers":[]} {"viewers":[]}`, `{"viewers":[{"id":"v1","email":"NOT AN EMAIL","added_at":"x","last_viewed_at":null}]}`, `{"viewers":[` + strings.Join(many, ",") + `]}`, `not json`, ``} {
		reply = bad
		_, err = h.List(context.Background(), "lnk", liveHub)
		assert.ErrorIs(t, err, live.ErrHubDown, bad)
	}
	reply = `{"error":"revoked"}`
	_, err = h.Add(context.Background(), "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrHubRevoked)
	reply = `{"error":"refused"}`
	_, err = h.Add(context.Background(), "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrBadViewer)

	// a transport error, or a bad address, never reaches the Hub's reply path
	down := live.TunnelViewerHub{Send: func(context.Context, string, string, []byte) ([]byte, error) { return nil, cloud.ErrNotLinked }}
	_, err = down.List(context.Background(), "lnk", liveHub)
	assert.ErrorIs(t, err, live.ErrHubDown)
	n := len(got)
	_, err = h.Add(context.Background(), "lnk", liveHub, "bad")
	assert.ErrorIs(t, err, live.ErrBadViewer)
	assert.Len(t, got, n)
}

func TestViewersOffIsAPlainStateAndTheRateLimitSaysHowLongToWait(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	_, out := addViewer(lh, id, "ann@example.com")
	require.EqualValues(t, 1, out["count"])
	vid := out["viewers"].([]any)[0].(map[string]any)["id"].(string)

	// opt-in off on the Hub: a plain state with the words to show, not a fault (409, not 502)
	hub.mu.Lock()
	hub.off = true
	hub.mu.Unlock()
	code, out := addViewer(lh, id, "bob@example.com")
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "viewers_off", out["error"])
	assert.Contains(t, out["message"], "may manage viewers")
	code, out = removeViewerCall(id).doVid(lh, vid)
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "viewers_off", out["error"])
	// reading the list still works, so the page can show who can watch
	code, out = viewerCall("GET", "/viewers", id, func(l *LiveHandler) http.HandlerFunc { return l.ListViewers }).do(lh, "", livePerson)
	assert.Equal(t, http.StatusOK, code)
	assert.EqualValues(t, 1, out["count"])

	// 429: try again in N minutes, rounded up, never 0
	hub.mu.Lock()
	hub.off, hub.limited = false, 90*time.Second
	hub.mu.Unlock()
	code, out = addViewer(lh, id, "bob@example.com")
	assert.Equal(t, http.StatusTooManyRequests, code)
	assert.Equal(t, "try_again", out["error"])
	assert.EqualValues(t, 2, out["wait_min"])
	hub.mu.Lock()
	hub.limited = time.Second
	hub.mu.Unlock()
	_, out = addViewer(lh, id, "bob@example.com")
	assert.EqualValues(t, 1, out["wait_min"])

	// remove is always allowed while limited
	hub.mu.Lock()
	hub.limited = time.Hour
	hub.mu.Unlock()
	code, out = removeViewerCall(id).doVid(lh, vid)
	assert.Equal(t, http.StatusOK, code)
	assert.EqualValues(t, 0, out["count"])

	// normal use again
	hub.mu.Lock()
	hub.limited = 0
	hub.mu.Unlock()
	code, out = addViewer(lh, id, "bob@example.com")
	assert.Equal(t, http.StatusOK, code)
	assert.EqualValues(t, 1, out["count"])
}

func TestAnOlderHubWithNoViewersHandlerKeepsGoLiveWorkingAsBefore(t *testing.T) {
	hub := newFakeHub()
	hub.unsupported = true
	lh, id, hash := draftOneAgent(t, hub)

	// Go live succeeds as it did before named viewers; the card says only that viewers need a Hub update
	code, out := goLiveCall(lh, id, hash)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "live", out["state"])
	vw := out["viewers"].(map[string]any)
	assert.Equal(t, true, vw["unsupported"])
	assert.NotEqual(t, true, vw["read"], "no number is shown")

	// the viewer box: a plain state, nothing to add
	code, out = viewerCall("GET", "/viewers", id, func(l *LiveHandler) http.HandlerFunc { return l.ListViewers }).do(lh, "", livePerson)
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, true, out["unsupported"])
	assert.Equal(t, unsupportedText, out["message"])
	code, out = addViewer(lh, id, "ann@example.com")
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "viewers_off", out["error"])

	// confirm again and pause/resume work as before
	c := liveCall{"POST", "/api/live/links/" + id + "/reconfirm", "", id, func(l *LiveHandler) http.HandlerFunc { return l.Reconfirm }}
	code, out = c.do(lh, `{}`, livePerson)
	assert.Equal(t, http.StatusOK, code, "%v", out)

	// but a Hub that is DOWN is still not live: unsupported is only the Hub saying it has no handler
	hub2 := newFakeHub()
	hub2.down = true
	lh2, id2, hash2 := draftOneAgent(t, hub2)
	code, out = goLiveCall(lh2, id2, hash2)
	assert.Equal(t, http.StatusBadGateway, code)
	assert.Equal(t, "hub_unavailable", out["error"])
}

func TestOnlyTheHubsUnknownRouteAnswerIsAnOlderHub(t *testing.T) {
	reply := ""
	h := live.TunnelViewerHub{Send: func(context.Context, string, string, []byte) ([]byte, error) { return []byte(reply), nil }}
	reply = `{"error":"not_found"}`
	_, err := h.List(context.Background(), "lnk", liveHub)
	assert.ErrorIs(t, err, live.ErrViewersUnsupported)
	// down, not linked, garbled, a second value, another word: all refuse, never an older Hub
	for _, bad := range []string{`not json`, ``, `{"viewers":[],"extra":1}`, `{"error":"bad_frame"}`, `{"error":"boom"}`, `{"viewers":null}`} {
		reply = bad
		_, err = h.List(context.Background(), "lnk", liveHub)
		assert.ErrorIs(t, err, live.ErrHubDown, bad)
	}
	down := live.TunnelViewerHub{Send: func(context.Context, string, string, []byte) ([]byte, error) { return nil, cloud.ErrNotLinked }}
	_, err = down.List(context.Background(), "lnk", liveHub)
	assert.ErrorIs(t, err, live.ErrHubDown)
	timeout := live.TunnelViewerHub{Send: func(context.Context, string, string, []byte) ([]byte, error) { return nil, context.DeadlineExceeded }}
	_, err = timeout.List(context.Background(), "lnk", liveHub)
	assert.ErrorIs(t, err, live.ErrHubDown)
}

func TestTheTunnelViewerHubTurnsTheHubsOffAndRateLimitWords(t *testing.T) {
	reply := ""
	h := live.TunnelViewerHub{Send: func(context.Context, string, string, []byte) ([]byte, error) { return []byte(reply), nil }}
	reply = `{"error":"off"}`
	_, err := h.Add(context.Background(), "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrViewersOff)
	reply = `{"error":"not_found"}`
	assert.ErrorIs(t, h.Remove(context.Background(), "lnk", liveHub, "v1"), live.ErrViewersOff)
	reply = `{"error":"rate_limited","wait_s":600}`
	_, err = h.Add(context.Background(), "lnk", liveHub, "c@example.com")
	var rl *live.RateLimited
	require.ErrorAs(t, err, &rl)
	assert.Equal(t, 10, rl.Minutes())
	reply = `{"error":"rate_limited","wait_s":999999999}`
	_, err = h.Add(context.Background(), "lnk", liveHub, "c@example.com")
	require.ErrorAs(t, err, &rl)
	assert.Equal(t, 24*60, rl.Minutes(), "a day at most")
	reply = `{"error":"rate_limited"}`
	_, err = h.Add(context.Background(), "lnk", liveHub, "c@example.com")
	require.ErrorAs(t, err, &rl)
	assert.Equal(t, 1, rl.Minutes())
}

func TestNoEmailReachesALogOrAnErrorText(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	hub.refuse = true
	secret := "secret.person@example.com"
	_, out := addViewer(lh, id, secret)
	raw, _ := json.Marshal(out)
	assert.NotContains(t, string(raw), secret, "an error never repeats the address")
	hub.refuse, hub.down = false, true
	_, out = addViewer(lh, id, secret)
	raw, _ = json.Marshal(out)
	assert.NotContains(t, string(raw), secret)
}
