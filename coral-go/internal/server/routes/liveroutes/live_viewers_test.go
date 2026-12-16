package liveroutes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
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
	later       bool          // add says 503: the audit write failed and nothing changed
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
	case f.later:
		return live.Viewer{}, live.ErrTryLater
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
	v := live.Viewer{ID: fmt.Sprintf("v%d", f.seq), Email: email, AddedBy: "owner"}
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
	hub.viewers = append(hub.viewers, live.Viewer{ID: "elsewhere", Email: "bob@example.com", AddedBy: "owner"})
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
	assertOwnerOnly(t, st)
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
	hub.viewers = []live.Viewer{{ID: "v1", Email: "ann@example.com", AddedBy: "owner"}, {ID: "v2", Email: "bob@example.com", AddedBy: "owner"}}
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
	reply := `{"viewers":[{"id":"v1","email":"ann@example.com","added_by":"owner"}]}`
	h := live.TunnelViewerHub{Send: func(_ context.Context, via, path string, body []byte) (live.StatusReply, error) {
		got = append(got, sent{via, path, string(body)})
		return live.StatusReply{Status: 200, Body: []byte(reply)}, nil
	}}
	vs, err := h.List(context.Background(), "lnk", liveHub)
	require.NoError(t, err)
	require.Len(t, vs, 1)
	assert.Equal(t, sent{"lnk", tunnel.LiveViewersPath, `{"link":"` + liveHub + `"}`}, got[0])

	reply = `{"viewers":[{"id":"v2","email":"bob@example.com","added_by":"owner"}]}`
	h.Send = func(c context.Context, via, path string, body []byte) (live.StatusReply, error) {
		if path == tunnel.LiveViewersAddPath {
			got = append(got, sent{via, path, string(body)})
			return live.StatusReply{Status: 200, Body: []byte(`{"ok":true}`)}, nil
		}
		got = append(got, sent{via, path, string(body)})
		return live.StatusReply{Status: 200, Body: []byte(reply)}, nil
	}
	v, err := h.Add(context.Background(), "lnk", liveHub, " Bob@Example.com ")
	require.NoError(t, err)
	assert.Equal(t, "v2", v.ID)
	assert.Equal(t, tunnel.LiveViewersAddPath, got[1].path)
	assert.JSONEq(t, `{"link":"`+liveHub+`","email":"bob@example.com"}`, got[1].body, "lower-cased before it leaves")

	reply = `{"ok":true}`
	require.NoError(t, h.Remove(context.Background(), "lnk", liveHub, "v2"))
	assert.Equal(t, tunnel.LiveViewersRemovePath, got[len(got)-1].path)

	// outside the shape is a Hub that is down: an unknown key, a second value, a bad email, too many
	many := make([]string, 26)
	for i := range many {
		many[i] = fmt.Sprintf(`{"id":"v%d","email":"p%d@example.com","added_by":"owner"}`, i, i)
	}
	for _, bad := range []string{`{"viewers":[],"extra":1}`, `{"viewers":[]} {"viewers":[]}`, `{"viewers":[{"id":"v1","email":"NOT AN EMAIL","added_by":"owner"}]}`, `{"viewers":[` + strings.Join(many, ",") + `]}`, `not json`, ``} {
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
	down := live.TunnelViewerHub{Send: func(context.Context, string, string, []byte) (live.StatusReply, error) {
		return live.StatusReply{}, cloud.ErrNotLinked
	}}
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

// scripted is a Hub that answers every call with one status, body and wait header, and counts the calls it was sent.
type scripted struct {
	mu      sync.Mutex
	st      live.StatusReply
	err     error
	calls   int
	live    int           // calls in flight now
	most    int           // most calls in flight at once
	hold    chan struct{} // when set, a call waits here after it is counted
	entered chan struct{} // when set, each call announces itself here
}

func (s *scripted) send(_ context.Context, _, _ string, _ []byte) (live.StatusReply, error) {
	s.mu.Lock()
	s.calls++
	s.live++
	if s.live > s.most {
		s.most = s.live
	}
	st, err, hold, entered := s.st, s.err, s.hold, s.entered
	s.mu.Unlock()
	if entered != nil {
		entered <- struct{}{}
	}
	if hold != nil {
		<-hold
	}
	s.mu.Lock()
	s.live--
	s.mu.Unlock()
	return st, err
}

func (s *scripted) hub() live.TunnelViewerHub { return live.TunnelViewerHub{Send: s.send} }

func (s *scripted) answer(status int, body string, waitS int) {
	s.mu.Lock()
	s.st, s.err = live.StatusReply{Status: status, Body: []byte(body), WaitS: waitS}, nil
	s.mu.Unlock()
}

func TestTheDeployedHubsUnknownPathAnswerIsAnOlderHubAndNothingElseIs(t *testing.T) {
	sc := &scripted{}
	h := sc.hub()
	ctx := context.Background()
	// 404 {"outcome":"not_live"}: an older Hub, the opt-in off, or below the version floor: the named-viewer step is skipped
	sc.answer(404, `{"outcome":"not_live"}`, 0)
	_, err := h.List(ctx, "lnk", liveHub)
	assert.ErrorIs(t, err, live.ErrViewersUnsupported)
	_, err = h.Add(ctx, "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrViewersUnsupported)
	assert.ErrorIs(t, h.Remove(ctx, "lnk", liveHub, "v1"), live.ErrViewersUnsupported)
	// anything else refuses and never looks like an older Hub
	for name, c := range map[string]struct {
		st   int
		body string
	}{
		"a 404 that is not the not_live word": {404, `{"outcome":"other"}`},
		"a 404 with an extra key":             {404, `{"outcome":"not_live","x":1}`},
		"a 404 with no body":                  {404, ``},
		"the 200 of an old shape: bad_frame":  {200, `{"error":"bad_frame"}`},
		"a 200 with another word":             {200, `{"error":"boom"}`},
		"a garbled 200":                       {200, `not json`},
		"an empty 200":                        {200, ``},
		"an unknown key":                      {200, `{"viewers":[],"extra":1}`},
		"null viewers":                        {200, `{"viewers":null}`},
		"Live is off on the Hub (its 503)":    {503, `{"error":"rate_limited"}`},
		"a 500":                               {500, `{}`},
		"a redirect":                          {302, ``},
	} {
		sc.answer(c.st, c.body, 5)
		_, err = h.List(ctx, "lnk", liveHub)
		assert.ErrorIs(t, err, live.ErrHubDown, name)
	}
	for name, e := range map[string]error{"not linked": cloud.ErrNotLinked, "a deadline": context.DeadlineExceeded} {
		sc.mu.Lock()
		sc.err = e
		sc.mu.Unlock()
		_, err = h.List(ctx, "lnk", liveHub)
		assert.ErrorIs(t, err, live.ErrHubDown, name)
	}
}

func TestAHubWithoutTheLiveCapabilityIsNeverSentAViewerCall(t *testing.T) {
	// the tunnel refuses before it sends when the Hub did not advertise live: that is an older Hub for the viewer step, and nothing leaves
	sc := &scripted{err: tunnel.ErrLiveUnsupported}
	h := sc.hub()
	_, err := h.List(context.Background(), "lnk", liveHub)
	assert.ErrorIs(t, err, live.ErrViewersUnsupported)
	_, err = h.Add(context.Background(), "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrViewersUnsupported)
}

func TestTheHubsRateLimitAndAuditFailureAreTheirOwnAnswers(t *testing.T) {
	sc := &scripted{}
	h := sc.hub()
	ctx := context.Background()
	var rl *live.RateLimited
	sc.answer(429, ``, 600)
	_, err := h.Add(ctx, "lnk", liveHub, "c@example.com")
	require.ErrorAs(t, err, &rl)
	assert.Equal(t, 10, rl.Minutes())
	err = h.Remove(ctx, "lnk", liveHub, "v1") // 60 removals an hour: a 429 on a removal too
	require.ErrorAs(t, err, &rl)
	sc.answer(429, ``, 999999999)
	_, err = h.Add(ctx, "lnk", liveHub, "c@example.com")
	require.ErrorAs(t, err, &rl)
	assert.Equal(t, 24*60, rl.Minutes(), "a day at most")
	sc.answer(429, ``, 0)
	_, err = h.Add(ctx, "lnk", liveHub, "c@example.com")
	require.ErrorAs(t, err, &rl)
	assert.Equal(t, 1, rl.Minutes())
	// 503 on a change that is not Live-off: the audit write failed and nothing changed
	sc.answer(503, `{"error":"audit"}`, 0)
	_, err = h.Add(ctx, "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrTryLater)
	assert.ErrorIs(t, h.Remove(ctx, "lnk", liveHub, "v1"), live.ErrTryLater)
	// but a read that gets a 503 is a Hub that is down, and a change that gets Live-off's 503 is too
	_, err = h.List(ctx, "lnk", liveHub)
	assert.ErrorIs(t, err, live.ErrHubDown)
	sc.answer(503, `{"error":"rate_limited"}`, 5)
	_, err = h.Add(ctx, "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrHubDown)
	// 409: a revoked name
	sc.answer(409, `{}`, 0)
	_, err = h.Add(ctx, "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrBadViewer)
}

func TestTheCallsOfOneLinkGoOneAtATimeAndAnotherLinkIsNotHeldUp(t *testing.T) {
	sc := &scripted{hold: make(chan struct{}), entered: make(chan struct{}, 16)}
	sc.answer(200, `{"viewers":[]}`, 0)
	h := sc.hub()
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := h.List(context.Background(), "lnk", liveHub)
			assert.NoError(t, err)
		}()
	}
	<-sc.entered // the first call is on the Hub and held there
	runtime.Gosched()
	sc.mu.Lock()
	inFlight := sc.live
	sc.mu.Unlock()
	assert.Equal(t, 1, inFlight, "the Hub takes one call in flight per link: the rest queue")
	close(sc.hold)
	wg.Wait()
	assert.Equal(t, 6, sc.calls)
	assert.Equal(t, 1, sc.most)
	// a call that waits for the link and is given up on is a Hub that did not answer
	slow := &scripted{hold: make(chan struct{}), entered: make(chan struct{}, 4)}
	slow.answer(200, `{"viewers":[]}`, 0)
	hs := slow.hub()
	done := make(chan struct{})
	go func() { defer close(done); _, _ = hs.List(context.Background(), "lnk", liveHub+"2") }()
	<-slow.entered
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := hs.List(ctx, "lnk", liveHub+"2")
	assert.ErrorIs(t, err, live.ErrHubDown)
	close(slow.hold)
	<-done
}

func TestAnAuditFailureOnTheHubSaysTryAgainLaterAndTheStepStaysUsable(t *testing.T) {
	hub := newFakeHub()
	lh, id, _ := draftOneAgent(t, hub)
	hub.mu.Lock()
	hub.later = true
	hub.mu.Unlock()
	code, out := addViewer(lh, id, "ann@example.com")
	assert.Equal(t, http.StatusServiceUnavailable, code)
	assert.Equal(t, "try_later", out["error"])
	assert.Equal(t, "Try again later.", out["message"])
	assert.NotEqual(t, "hub_unavailable", out["error"])
	hub.mu.Lock()
	hub.later = false
	hub.mu.Unlock()
	code, out = addViewer(lh, id, "ann@example.com")
	assert.Equal(t, http.StatusOK, code, "the same step works once the Hub does: %v", out)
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

// fakeCreator is the Hub's link create with the ways it answers: it makes the link's id, the same one for the same request key.
type fakeCreator struct {
	mu       sync.Mutex
	err      error
	loseNext bool              // the next create makes its link and the reply is lost
	fixedID  string            // when set, every new link gets this id
	made     []string          // the ids the Hub made, in order
	teams    []string          // the team of each link made
	requests []string          // the request key of every call
	byKey    map[string]string // request key -> id
}

func (f *fakeCreator) CreateLink(_ context.Context, _, team, request string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, request)
	if f.err != nil {
		return "", f.err
	}
	if f.byKey == nil {
		f.byKey = map[string]string{}
	}
	id, seen := f.byKey[request]
	if !seen {
		id = f.fixedID
		if id == "" {
			id = live.NewHubLinkID()
		}
		f.byKey[request] = id
		f.made = append(f.made, id)
		f.teams = append(f.teams, team)
	}
	if f.loseNext {
		f.loseNext = false
		return "", errors.Join(live.ErrHubDown, live.ErrCreateUncertain)
	}
	return id, nil
}

func newCreateRig(t *testing.T) (*LiveHandler, liveCall) {
	t.Helper()
	h := newLiveBoard(t)
	h.coralDir = t.TempDir()
	_, err := h.bs.Subscribe(context.Background(), "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	lh := oneAgentHandler(t, h)
	return lh, oneAgentRoute(t, "POST", "/api/live/links")
}

const createBody = `{"team":"team","agent_key":"Backend Dev"}`

func TestTheHubMakesTheLinkAndTheDraftKeepsItsIdAndEachCreateHasANewKey(t *testing.T) {
	lh, create := newCreateRig(t)
	fc := &fakeCreator{}
	lh.SetLinkCreator(fc)
	code, out := create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "draft", out["state"], "the link lands in preview, one agent")
	require.Len(t, fc.made, 1)
	assert.Regexp(t, `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`, fc.made[0], "a canonical lower-case UUID")
	assert.Equal(t, []string{"team"}, fc.teams)
	// the draft's Hub link is the id the Hub made
	m, err := lh.manager()
	require.NoError(t, err)
	l, err := m.Get(out["id"].(string))
	require.NoError(t, err)
	assert.Equal(t, fc.made[0], l.HubLink)
	// Stop, then a new create: a new key and a new id, never the stopped one
	_, err = m.Stop(l.ID)
	require.NoError(t, err)
	code, out = create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	require.Len(t, fc.made, 2)
	assert.NotEqual(t, fc.made[0], fc.made[1])
	assert.NotEqual(t, fc.requests[0], fc.requests[1], "an answer ends the key")
}

// A lost reply: the Hub made the link and the answer never came. The person clicks again: the same key goes out, the Hub answers the same id, and there is one link. The key is in memory only: it is in no log line, no
// reply and no stored link.
func TestALostReplyThenARepeatKeepsOneLinkAndTheKeyIsNeverLoggedOrStored(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(old)
	lh, create := newCreateRig(t)
	fc := &fakeCreator{loseNext: true}
	lh.SetLinkCreator(fc)
	code, out := create.do(lh, createBody, livePerson)
	assert.Equal(t, http.StatusBadGateway, code, "%v", out)
	assert.Equal(t, "hub_unavailable", out["error"])
	m, err := lh.manager()
	require.NoError(t, err)
	assert.Empty(t, m.List(), "no draft on an unknown outcome")
	code, out = create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	require.Len(t, fc.requests, 2)
	assert.Equal(t, fc.requests[0], fc.requests[1], "the repeat sends the same key")
	require.Len(t, fc.made, 1, "the Hub made one link")
	require.Len(t, m.List(), 1)
	assert.Equal(t, fc.made[0], m.List()[0].HubLink)
	key := fc.requests[0]
	b, _ := json.Marshal(out)
	assert.NotContains(t, string(b), key, "not in the reply")
	b, _ = json.Marshal(m.List())
	assert.NotContains(t, string(b), key, "not in the stored link")
	assert.NotContains(t, logs.String(), key, "not in the log")
	// The answer ended the key: the next click has a new one.
	_, err = m.Stop(m.List()[0].ID)
	require.NoError(t, err)
	code, _ = create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code)
	assert.NotEqual(t, key, fc.requests[2])
}

// A 409 (the key was used for another team, expired or revoked) and any refusal drop the key and store nothing.
func TestAConflictOrARefusalStoresNothingAndTheNextClickHasANewKey(t *testing.T) {
	lh, create := newCreateRig(t)
	fc := &fakeCreator{loseNext: true}
	lh.SetLinkCreator(fc)
	code, _ := create.do(lh, createBody, livePerson) // lost reply: the key is kept
	assert.Equal(t, http.StatusBadGateway, code)
	fc.mu.Lock()
	fc.err = live.ErrCreateConflict
	fc.mu.Unlock()
	code, out := create.do(lh, createBody, livePerson) // the repeat is refused with 409
	assert.Equal(t, http.StatusBadGateway, code, "%v", out)
	m, err := lh.manager()
	require.NoError(t, err)
	assert.Empty(t, m.List())
	fc.mu.Lock()
	fc.err = nil
	fc.mu.Unlock()
	code, out = create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	require.Len(t, fc.requests, 3)
	assert.Equal(t, fc.requests[0], fc.requests[1])
	assert.NotEqual(t, fc.requests[1], fc.requests[2], "a refusal ended the key")
}

// An id this computer already holds for a link that is not stopped is never confirmed again.
func TestAnIdHeldByALocalLinkIsRefusedAndNothingIsStored(t *testing.T) {
	lh, create := newCreateRig(t)
	fc := &fakeCreator{fixedID: live.NewHubLinkID()}
	lh.SetLinkCreator(fc)
	code, out := create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, _ = create.do(lh, createBody, livePerson)
	assert.GreaterOrEqual(t, code, 400)
	m, err := lh.manager()
	require.NoError(t, err)
	assert.Len(t, m.List(), 1)
}

func TestAHubThatDoesNotMakeLinksFallsBackToThePastedLinkId(t *testing.T) {
	lh, create := newCreateRig(t)
	fc := &fakeCreator{err: live.ErrCreateUnavailable}
	lh.SetLinkCreator(fc)
	code, out := create.do(lh, createBody, livePerson)
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "create_unavailable", out["error"])
	assert.Equal(t, "Paste the link id from the Hub", out["message"])
	m, err := lh.manager()
	require.NoError(t, err)
	assert.Empty(t, m.List(), "nothing was made here")
	// the pasted id works as before
	code, out = create.do(lh, `{"hub_link":"`+liveHub+`","team":"team","agent_key":"Backend Dev"}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Empty(t, fc.made, "a pasted id makes nothing on the Hub")
	// no creator wired at all is the same state
	lh2, create2 := newCreateRig(t)
	code, out = create2.do(lh2, createBody, livePerson)
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "create_unavailable", out["error"])
}

func TestALinkCreateThatTheHubRateLimitsOrCannotRecordMakesNothing(t *testing.T) {
	lh, create := newCreateRig(t)
	fc := &fakeCreator{err: &live.RateLimited{After: 90 * time.Second}}
	lh.SetLinkCreator(fc)
	code, out := create.do(lh, createBody, livePerson)
	assert.Equal(t, http.StatusTooManyRequests, code)
	assert.Equal(t, "try_again", out["error"])
	assert.EqualValues(t, 2, out["wait_min"])
	fc.mu.Lock()
	fc.err = live.ErrTryLater
	fc.mu.Unlock()
	code, out = create.do(lh, createBody, livePerson)
	assert.Equal(t, http.StatusServiceUnavailable, code)
	assert.Equal(t, "try_later", out["error"])
	fc.mu.Lock()
	fc.err = live.ErrHubDown
	fc.mu.Unlock()
	code, out = create.do(lh, createBody, livePerson)
	assert.Equal(t, http.StatusBadGateway, code)
	assert.Equal(t, "hub_unavailable", out["error"])
	m, err := lh.manager()
	require.NoError(t, err)
	assert.Empty(t, m.List(), "a Hub that made nothing leaves no draft")
}

func TestNothingIsMadeOnTheHubForADraftThatWouldBeRefused(t *testing.T) {
	lh, create := newCreateRig(t)
	fc := &fakeCreator{}
	lh.SetLinkCreator(fc)
	code, _ := create.do(lh, `{"team":"team","agent_key":"No Such Agent"}`, livePerson)
	assert.Equal(t, http.StatusBadRequest, code)
	code, _ = create.do(lh, `{"team":"nope","agent_key":"Backend Dev"}`, livePerson)
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Empty(t, fc.made, "the Hub is asked only after every local check")
}

func TestTheTunnelCreateCallAnswersByStatus(t *testing.T) {
	sc := &scripted{}
	h := sc.hub()
	ctx := context.Background()
	id := live.NewHubLinkID()
	require.Regexp(t, `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`, id)
	const hubMade = "5b3e8c1a-9d2f-4a6b-8c7d-1e2f3a4b5c6d"
	var sent []byte
	var path string
	cap := live.TunnelViewerHub{Send: func(_ context.Context, _, p string, b []byte) (live.StatusReply, error) {
		path, sent = p, b
		return live.StatusReply{Status: 200, Body: []byte(`{"link":"` + hubMade + `"}`)}, nil
	}}
	got, err := cap.CreateLink(ctx, "lnk", "My team", id)
	require.NoError(t, err)
	assert.Equal(t, hubMade, got, "the id the Hub made")
	assert.Equal(t, tunnel.LiveLinksCreatePath, path)
	assert.JSONEq(t, `{"team":"My team","request":"`+id+`"}`, string(sent), "the team and the request key, nothing else")
	assert.LessOrEqual(t, len(sent), 1<<10)

	sc.answer(404, `{"outcome":"not_live"}`, 0)
	assert.ErrorIs(t, createErr(h, ctx, id, "t"), live.ErrCreateUnavailable)
	sc.answer(429, ``, 600)
	var rl *live.RateLimited
	require.ErrorAs(t, createErr(h, ctx, id, "t"), &rl)
	assert.Equal(t, 10, rl.Minutes())
	sc.answer(503, `{"error":"audit"}`, 0)
	assert.ErrorIs(t, createErr(h, ctx, id, "t"), live.ErrTryLater)
	sc.answer(503, `{"error":"rate_limited"}`, 5)
	assert.ErrorIs(t, createErr(h, ctx, id, "t"), live.ErrHubDown)
	sc.answer(500, `{}`, 0)
	assert.ErrorIs(t, createErr(h, ctx, id, "t"), live.ErrHubDown)
	sc.mu.Lock()
	sc.err = tunnel.ErrLiveUnsupported
	n := sc.calls
	sc.mu.Unlock()
	assert.ErrorIs(t, createErr(h, ctx, id, "t"), live.ErrCreateUnavailable)
	// a team that the Hub would refuse (empty, over 100 characters, a control character) is never sent
	sc.mu.Lock()
	sc.err = nil
	n = sc.calls
	sc.mu.Unlock()
	for _, bad := range []string{"", "   ", strings.Repeat("x", 101), "a\nb"} {
		assert.ErrorIs(t, createErr(h, ctx, id, bad), live.ErrCreateUnavailable, bad)
	}
	assert.ErrorIs(t, createErr(h, ctx, "not-a-uuid", "t"), live.ErrCreateUnavailable)
	assert.Equal(t, n, sc.calls, "a call the Hub would refuse is not made")
	assert.NoError(t, func() error {
		sc.answer(200, `{"link":"`+hubMade+`"}`, 0)
		return createErr(h, ctx, id, strings.Repeat("é", 100))
	}(), "100 characters is the limit, counted as characters")
}

// A change that took answers exactly 200 {"ok":true}: a 201, or a 200 with another body, is a Hub we cannot read (the create has its own answer, below).
func TestAChangeThatIsNotExactlyA200OkIsAFailure(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		status int
		body   string
	}{
		{201, `{"ok":true}`},
		{202, `{"ok":true}`},
		{200, `{}`},
		{200, `{"ok":false}`},
		{200, `{"ok":true,"x":1}`},
		{200, `{"viewer":{"id":"v1","email":"a@example.com","added_by":"owner"}}`},
		{200, ``},
	} {
		sc := &scripted{}
		sc.answer(c.status, c.body, 0)
		h := sc.hub()
		_, err := h.Add(ctx, "lnk", liveHub, "a@example.com")
		assert.ErrorIs(t, err, live.ErrHubDown, "add %d %s", c.status, c.body)
		assert.ErrorIs(t, h.Remove(ctx, "lnk", liveHub, "v1"), live.ErrHubDown, "remove %d %s", c.status, c.body)

	}
	sc := &scripted{}
	sc.answer(200, `{"ok":true}`, 0)
	h := sc.hub()
	assert.NoError(t, h.Remove(ctx, "lnk", liveHub, "v1"))
}

// The Hub's list shape: id, email and added_by (owner or computer), oldest first, and the cap.
func TestTheHubsListShapeIsIdEmailAddedByAndTheCap(t *testing.T) {
	sc := &scripted{}
	h := sc.hub()
	ctx := context.Background()
	sc.answer(200, `{"viewers":[{"id":"a","email":"ann@example.com","added_by":"owner"},{"id":"b","email":"bob@example.com","added_by":"computer"}],"cap":25}`, 0)
	vs, err := h.List(ctx, "lnk", liveHub)
	require.NoError(t, err)
	require.Len(t, vs, 2)
	assert.Equal(t, "computer", vs[1].AddedBy)
	for _, bad := range []string{
		`{"viewers":[{"id":"a","email":"ann@example.com","added_by":"someone"}],"cap":25}`,
		`{"viewers":[{"id":"a","email":"ann@example.com","added_by":"owner","added_at":"x"}],"cap":25}`,
		`{"viewers":[],"cap":0}`,
	} {
		sc.answer(200, bad, 0)
		_, err := h.List(ctx, "lnk", liveHub)
		assert.ErrorIs(t, err, live.ErrHubDown, bad)
	}
	// a 409 conflict on an add is the one plain refusal
	sc.answer(409, `{"error":"conflict"}`, 0)
	_, err = h.Add(ctx, "lnk", liveHub, "c@example.com")
	assert.ErrorIs(t, err, live.ErrBadViewer)
}

// Task #25890 (a): a remembered name that is not on the Hub can be forgotten from the page; the Hub is not called.
func TestAKeptNameThatIsNotOnTheHubCanBeForgotten(t *testing.T) {
	hub := newFakeHub()
	lh, id, hash := draftOneAgent(t, hub)
	code, _ := addViewer(lh, id, "ann@example.com")
	require.Equal(t, http.StatusOK, code)
	code, _ = addViewer(lh, id, "bob@example.com")
	require.Equal(t, http.StatusOK, code)
	code, out := goLiveCall(lh, id, hash)
	require.Equal(t, http.StatusOK, code, "%v", out)
	// the Hub loses both (a new link after Stop): they are kept here, offered, on no list
	hub.mu.Lock()
	hub.viewers = nil
	reads := hub.reads
	hub.mu.Unlock()
	forget := viewerCall("POST", "/viewers/forget", id, func(l *LiveHandler) http.HandlerFunc { return l.ForgetViewer })
	code, out = forget.do(lh, `{"email":" Ann@Example.com "}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, []any{"bob@example.com"}, out["kept"])
	hub.mu.Lock()
	assert.Equal(t, reads, hub.reads, "forgetting a kept name asks the Hub for nothing")
	hub.mu.Unlock()
	b, err := os.ReadFile(filepath.Join(lh.coralDir(), keptFile))
	require.NoError(t, err)
	assert.NotContains(t, string(b), "ann@example.com")
	assert.Contains(t, string(b), "bob@example.com")
	// forgetting the last one empties it; forgetting again is fine; a bad address and an unknown key are refused
	code, out = forget.do(lh, `{"email":"bob@example.com"}`, livePerson)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, []any{}, out["kept"])
	code, _ = forget.do(lh, `{"email":"bob@example.com"}`, livePerson)
	assert.Equal(t, http.StatusOK, code)
	code, out = forget.do(lh, `{"email":"nope"}`, livePerson)
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Equal(t, "bad_viewer", out["error"])
	code, _ = forget.do(lh, `{"email":"a@example.com","x":1}`, livePerson)
	assert.Equal(t, http.StatusBadRequest, code)
	// the Hub's own names are not touched, and an agent is refused
	code, _ = forget.do(lh, `{"email":"a@example.com"}`, func(r *http.Request) { livePerson(r); r.Header.Set(store.SessionTokenHeader, "some-agent-token") })
	assert.Equal(t, http.StatusForbidden, code)
}

// Task #25890 (c): the kept file is written through a temp file and a rename, 0600, with nothing left behind.
func TestTheKeptFileIsWrittenAtomicallyAndOwnerOnly(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, keptFile)
	ks := &keptStore{path: p}
	ks.set("k", []string{"ann@example.com"})
	ks.set("k", []string{"ann@example.com", "bob@example.com"})
	st, err := os.Stat(p)
	require.NoError(t, err)
	assertOwnerOnly(t, st)
	ents, err := os.ReadDir(dir)
	require.NoError(t, err)
	require.Len(t, ents, 1, "no temp file is left in the folder")
	assert.Equal(t, keptFile, ents[0].Name())
	assert.Equal(t, []string{"ann@example.com", "bob@example.com"}, ks.get("k"))
	// a write that cannot happen (the folder is gone) changes nothing and leaves nothing
	require.NoError(t, os.RemoveAll(dir))
	ks.set("k", []string{"cy@example.com"})
	_, err = os.Stat(p)
	assert.True(t, os.IsNotExist(err))
}

// slowCounts is a Hub whose list calls overlap, so the most in flight at once can be read.
type slowCounts struct {
	mu        sync.Mutex
	live      int
	most      int
	release   chan struct{}
	entered   chan struct{}
	remaining int
}

func (s *slowCounts) List(_ context.Context, _, _ string) ([]live.Viewer, error) {
	s.mu.Lock()
	s.live++
	if s.live > s.most {
		s.most = s.live
	}
	s.mu.Unlock()
	s.entered <- struct{}{}
	<-s.release
	s.mu.Lock()
	s.live--
	s.mu.Unlock()
	return []live.Viewer{{ID: "a", Email: "a@example.com", AddedBy: "owner"}}, nil
}
func (s *slowCounts) Add(context.Context, string, string, string) (live.Viewer, error) {
	return live.Viewer{}, live.ErrHubDown
}
func (s *slowCounts) Remove(context.Context, string, string, string) error { return live.ErrHubDown }

// Task #25890 (b): the viewer counts of many live links are read a few at a time, not one after another and not all at once.
func TestTheViewerCountsOfManyLinksAreReadInParallelWithABound(t *testing.T) {
	sc := &slowCounts{release: make(chan struct{}), entered: make(chan struct{}, 32)}
	h := newLiveBoard(t)
	lh := oneAgentHandler(t, h)
	lh.SetViewerHub(sc)
	var links []live.Link
	for i := 0; i < 10; i++ {
		links = append(links, live.Link{ID: fmt.Sprintf("l%d", i), State: live.StateLive, Via: "lnk", HubLink: liveHub, Views: live.Views{AgentKey: "Backend Dev"}})
	}
	links = append(links, live.Link{ID: "draft", State: live.StateDraft, Views: live.Views{AgentKey: "Backend Dev"}}, live.Link{ID: "team", State: live.StateLive})
	done := make(chan []*viewerCount)
	go func() { done <- lh.countAll(context.Background(), links) }()
	for i := 0; i < countParallel; i++ {
		<-sc.entered // the bound's worth of calls are on the Hub together
	}
	sc.mu.Lock()
	assert.Equal(t, countParallel, sc.live, "a small bound of calls in flight at once")
	sc.mu.Unlock()
	close(sc.release)
	counts := <-done
	assert.Equal(t, countParallel, sc.most)
	require.Len(t, counts, 12)
	for i := 0; i < 10; i++ {
		require.NotNil(t, counts[i])
		assert.Equal(t, 1, counts[i].Count)
	}
	assert.Nil(t, counts[10], "a draft has no count")
	assert.Nil(t, counts[11], "a team link has no count")
}

// A panic while counting one link's viewers is recovered: that link has no count, the others do, the list still answers.
type panicCounts struct{ slowCounts }

func (p *panicCounts) List(ctx context.Context, via, link string) ([]live.Viewer, error) {
	if link == "boom" {
		panic("a Hub list went wrong")
	}
	return []live.Viewer{{ID: "a", Email: "a@example.com", AddedBy: "owner"}}, nil
}

func TestAPanicInOneViewerCountIsRecoveredAndTheOthersAreKept(t *testing.T) {
	h := newLiveBoard(t)
	lh := oneAgentHandler(t, h)
	lh.SetViewerHub(&panicCounts{})
	links := []live.Link{
		{ID: "a", State: live.StateLive, Via: "lnk", HubLink: liveHub, Views: live.Views{AgentKey: "Backend Dev"}},
		{ID: "b", State: live.StateLive, Via: "lnk", HubLink: "boom", Views: live.Views{AgentKey: "Backend Dev"}},
		{ID: "c", State: live.StateLive, Via: "lnk", HubLink: liveHub, Views: live.Views{AgentKey: "Backend Dev"}},
	}
	before := safego.Panics()
	counts := lh.countAll(context.Background(), links)
	require.Len(t, counts, 3)
	assert.NotNil(t, counts[0])
	assert.Nil(t, counts[1], "the link whose count panicked has no number")
	assert.NotNil(t, counts[2])
	assert.Equal(t, before+1, safego.Panics())
}

// createErr is the error of a create (the id is not the point of the status table).
func createErr(h live.TunnelViewerHub, ctx context.Context, request, team string) error {
	_, err := h.CreateLink(ctx, "lnk", team, request)
	return err
}

// The Hub's create answer is exactly 200 {"link":"<lower-case v4>"}; anything else is a Hub this client cannot read: no id is taken, and the key is kept for a repeat (a link may exist). A 409 is a refusal.
func TestTheCreateAnswerMustBeExactlyTheLinkId(t *testing.T) {
	ctx := context.Background()
	const hubMade = "5b3e8c1a-9d2f-4a6b-8c7d-1e2f3a4b5c6d"
	request := live.NewHubLinkID()
	for _, c := range []struct {
		status int
		body   string
	}{
		{201, `{"link":"` + hubMade + `"}`},
		{202, `{"link":"` + hubMade + `"}`},
		{200, `{"ok":true}`},
		{200, `{}`},
		{200, ``},
		{200, `[]`},
		{200, `null`},
		{200, `{"link":""}`},
		{200, `{"link":"not-a-uuid"}`},
		{200, `{"link":"5B3E8C1A-9D2F-4A6B-8C7D-1E2F3A4B5C6D"}`},
		{200, `{"link":"11111111-2222-1333-8444-555555555555"}`},
		{200, `{"link":"` + hubMade + `","x":1}`},
		{200, `{"link":"` + hubMade + `","link":"` + hubMade + `"}`},
		{200, `{"link":"` + hubMade + `"}{"link":"` + hubMade + `"}`},
		{200, `{"link":"` + hubMade + `"} x`},
		{200, `{"link":1}`},
	} {
		sc := &scripted{}
		sc.answer(c.status, c.body, 0)
		id, err := sc.hub().CreateLink(ctx, "lnk", "Team", request)
		assert.ErrorIs(t, err, live.ErrHubDown, "%d %s", c.status, c.body)
		assert.ErrorIs(t, err, live.ErrCreateUncertain, "%d %s", c.status, c.body)
		assert.Empty(t, id, "%d %s", c.status, c.body)
	}
	sc := &scripted{}
	sc.answer(200, " {\"link\":\""+hubMade+"\"}\n", 0)
	id, err := sc.hub().CreateLink(ctx, "lnk", "Team", request)
	require.NoError(t, err)
	assert.Equal(t, hubMade, id)

	sc.answer(409, `{"error":"conflict"}`, 0)
	id, err = sc.hub().CreateLink(ctx, "lnk", "Team", request)
	assert.ErrorIs(t, err, live.ErrCreateConflict)
	assert.NotErrorIs(t, err, live.ErrCreateUncertain, "a refusal does not keep the key")
	assert.Empty(t, id)
	sc.answer(503, `{"error":"rate_limited"}`, 5)
	_, err = sc.hub().CreateLink(ctx, "lnk", "Team", request)
	assert.NotErrorIs(t, err, live.ErrCreateUncertain, "Live off on the Hub is a refusal")
	sc.mu.Lock()
	sc.err = errors.New("transport")
	sc.mu.Unlock()
	_, err = sc.hub().CreateLink(ctx, "lnk", "Team", request)
	assert.ErrorIs(t, err, live.ErrCreateUncertain, "no reply: the outcome is not known")
	_, err = sc.hub().CreateLink(ctx, "lnk", "Team", "not-a-key")
	assert.ErrorIs(t, err, live.ErrCreateUnavailable, "a key that is not a v4 UUID is never sent")
}

// assertOwnerOnly checks the 0600 mode of a file Coral keeps. Windows has no Unix mode bits: os.Stat reports 0666 there whatever the file's ACL says, so the bits are checked everywhere else and the file's
// ownership is left to the Windows ACL rules of the data folder. The Unix check is unchanged.
func assertOwnerOnly(t *testing.T, st os.FileInfo) {
	t.Helper()
	if runtime.GOOS == "windows" {
		return
	}
	assert.Equal(t, os.FileMode(0o600), st.Mode().Perm())
}
