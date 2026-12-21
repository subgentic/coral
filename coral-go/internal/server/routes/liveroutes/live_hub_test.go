package liveroutes

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Live from the Hub, slice 4 (#28291): the paired owner makes a one-agent link, previews it, takes it live, renews, pauses, resumes and stops it through the Hub. Each case Security named has its own test: an agent token, an
// unstamped request, a non-owner and a tunneled grantee are refused on every route; the link is bound to the stamped Hub link, never a body field; every Hub-started call writes an Operator-actions row.

const hubVia = "lnk-11111111" // the Hub link openLiveHandler offers as active

type hubRig struct {
	*swRig
	fc *fakeCreator
}

func newHubRig(t *testing.T) *hubRig {
	t.Helper()
	routekittest.WithOwnerLabel(t, phoneOwner)
	h := newLiveBoard(t)
	h.coralDir = t.TempDir()
	_, err := h.bs.Subscribe(context.Background(), "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	lh := oneAgentHandler(t, h)
	rig := &swRig{lh: lh, st: &memSettings{}, clock: &swClock{t: time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)}}
	rig.wire(lh)
	fc := &fakeCreator{}
	lh.SetLinkCreator(fc)
	lh.SetViewerHub(newFakeHub())
	return &hubRig{swRig: rig, fc: fc}
}

// owner is the paired owner's request through the Hub on the link the connector stamped.
func pairedOwner(r *http.Request) {
	asHub("owner", phoneOwner)(r)
	*r = *r.WithContext(cloud.WithVia(r.Context(), cloud.Via{LinkID: hubVia, HubUser: phoneOwner}))
}

func (g *hubRig) on(t *testing.T, key string) {
	t.Helper()
	require.NoError(t, g.st.SetSetting(context.Background(), key, "True"))
}

func (g *hubRig) do(t *testing.T, method, tail, id, body string, mod func(*http.Request)) (int, map[string]any) {
	t.Helper()
	c := oneAgentRoute(t, method, tail)
	c.id = id
	return c.do(g.lh, body, mod)
}

// made makes a link from the Hub (the switch on) and returns its id.
func (g *hubRig) made(t *testing.T) string {
	t.Helper()
	g.on(t, settings.LiveFromHub)
	code, out := g.do(t, "POST", "/api/live/links", "", createBody, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	return out["id"].(string)
}

func (g *hubRig) link(t *testing.T, id string) live.Link {
	t.Helper()
	m, err := g.lh.manager()
	require.NoError(t, err)
	l, err := m.Get(id)
	require.NoError(t, err)
	return l
}

// goLive previews as the owner and goes live with that hash.
func (g *hubRig) goLive(t *testing.T, id string) (int, map[string]any) {
	t.Helper()
	code, out := g.do(t, "GET", "/preview", id, "", pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	return g.do(t, "POST", "/go-live", id, `{"hash":"`+out["hash"].(string)+`","read":true}`, pairedOwner)
}

func TestAHubCreateMakesAOneAgentLinkOnTheStampedHubLinkAndMarksIt(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	l := g.link(t, id)
	assert.Equal(t, hubVia, l.Via, "the Hub link the call came through")
	assert.Equal(t, phoneOwner, l.StartedBy, "the stamped account, cleaned")
	assert.Equal(t, "Backend Dev", l.Views.AgentKey)
	assert.Equal(t, live.StateDraft, l.State)
	assert.True(t, l.HubMade)
	assert.Equal(t, []string{"live_call|link|Backend Dev"}, g.acts, "one row for the call")
	assert.Equal(t, "hub", g.rows[0].Source)
	assert.Contains(t, g.rows[0].Note, "from the Hub")

	code, out := g.do(t, "POST", "/api/live/links", "", createBody, pairedOwner) // the same agent has a link now, but a draft is not live: a second draft is allowed
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, map[string]any{"id": out["id"]}, out, "the answer is the id and nothing else")
}

func TestTheHubLinkOfACreateIsTheStampedOneNeverTheBody(t *testing.T) {
	g := newHubRig(t)
	g.on(t, settings.LiveFromHub)
	for name, body := range map[string]string{
		"via":      `{"team":"team","agent_key":"Backend Dev","via":"lnk-22222222"}`,
		"hub_link": `{"team":"team","agent_key":"Backend Dev","hub_link":"` + liveHub + `"}`,
		"no agent": `{"team":"team"}`,
		"started":  `{"team":"team","agent_key":"Backend Dev","started_by":"someone"}`,
	} {
		code, out := g.do(t, "POST", "/api/live/links", "", body, pairedOwner)
		assert.Equal(t, http.StatusBadRequest, code, name)
		assert.Equal(t, "bad_views", out["error"], name)
	}
	assert.Empty(t, g.fc.made, "nothing was made on the Hub")
	// a request with no stamped link is refused, and so is one on a link this computer has not got active
	code, out := g.do(t, "POST", "/api/live/links", "", createBody, func(r *http.Request) { asHub("owner", phoneOwner)(r) })
	assert.Equal(t, http.StatusBadRequest, code, "%v", out)
	assert.Equal(t, "bad_via", out["error"])
	code, out = g.do(t, "POST", "/api/live/links", "", createBody, func(r *http.Request) {
		asHub("owner", phoneOwner)(r)
		*r = *r.WithContext(cloud.WithVia(r.Context(), cloud.Via{LinkID: "lnk-99999999", HubUser: phoneOwner}))
	})
	assert.Equal(t, http.StatusBadRequest, code, "%v", out)
	assert.Equal(t, "bad_via", out["error"])
	assert.Empty(t, g.fc.made)
	assert.Empty(t, g.acts, "a refused call wrote no row")
}

// Security's condition: an agent token, an unstamped request, a non-owner and a tunneled grantee are refused on every Hub-reachable route, each with a test, and nothing changes.
func TestEveryHubCallRefusesAnAgentAnUnstampedRequestANonOwnerAndAGrantee(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	g.acts = nil
	before := g.link(t, id)
	refuse := map[string]func(*http.Request){
		"an agent token": func(r *http.Request) {
			pairedOwner(r)
			r.Header.Set(store.SessionTokenHeader, "some-agent-token")
		},
		"an unstamped request": func(r *http.Request) {
			pairedOwner(r)
			r.Header.Set(tunnel.ViaHeader, "not-the-secret")
		},
		"a non-owner":            func(r *http.Request) { asHub("member", "hub-user-9999ffff")(r) },
		"a tunneled grantee":     func(r *http.Request) { asHub("grantee", phoneOwner)(r) },
		"the owner's role alone": func(r *http.Request) { asHub("owner", "hub-user-9999ffff")(r) },
	}
	calls := []struct{ method, tail, body string }{
		{"POST", "/api/live/links", createBody},
		{"PUT", "/views", `{"expires_in":"24h"}`},
		{"GET", "/preview", ""},
		{"POST", "/go-live", `{"hash":"x","read":true}`},
		{"POST", "/pause", `{}`},
		{"POST", "/resume", `{"hash":"x"}`},
		{"POST", "/renew", `{"add":60}`},
		{"POST", "/stop", `{}`},
	}
	for name, mod := range refuse {
		for _, c := range calls {
			code, out := g.do(t, c.method, c.tail, id, c.body, mod)
			assert.Equal(t, http.StatusForbidden, code, name+" "+c.method+" "+c.tail+" "+strings.TrimSpace(code2s(out)))
			assert.NotEqual(t, "stopped", out["state"], name+" "+c.tail)
		}
	}
	assert.Equal(t, before, g.link(t, id), "a refused caller changed nothing")
	assert.Empty(t, g.fc.requests[1:], "and made nothing on the Hub")
	assert.Empty(t, g.acts, "and wrote no row")
}

func code2s(m map[string]any) string {
	if s, ok := m["error"].(string); ok {
		return s
	}
	return ""
}

func TestTheSwitchOffRefusesWhatWidensAndLetsPauseAndStopThrough(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	g.acts = nil
	require.NoError(t, g.st.SetSetting(context.Background(), settings.LiveFromHub, "False"))
	for _, c := range []struct{ method, tail, body string }{
		{"POST", "/api/live/links", createBody},
		{"PUT", "/views", `{"expires_in":"24h"}`},
		{"GET", "/preview", ""},
		{"POST", "/go-live", `{"hash":"x","read":true}`},
		{"POST", "/resume", `{"hash":"x"}`},
		{"POST", "/renew", `{"add":60}`},
	} {
		code, out := g.do(t, c.method, c.tail, id, c.body, pairedOwner)
		assert.Equal(t, http.StatusForbidden, code, c.tail)
		assert.Equal(t, "live_from_hub_off", out["error"], c.tail)
	}
	assert.Empty(t, g.acts)
	code, out := g.do(t, "POST", "/stop", id, `{}`, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, map[string]any{"outcome": "stopped"}, out)
	assert.Equal(t, live.StateStopped, g.link(t, id).State)
	assert.Equal(t, []string{"live_call|link|" + id}, g.acts, "the Stop is in the record even with the switch off")
}

func TestAGoLiveFromTheHubNeedsThePreviewsHashAndIsAnsweredClosed(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	g.acts = nil
	code, out := g.do(t, "POST", "/go-live", id, `{"hash":"not-the-hash","read":true}`, pairedOwner)
	assert.Equal(t, http.StatusConflict, code, "%v", out)
	assert.Equal(t, "bad_hash", out["error"])
	assert.Equal(t, live.StateDraft, g.link(t, id).State, "a wrong hash goes nowhere")
	code, out = g.do(t, "POST", "/go-live", id, `{"hash":"x","read":false}`, pairedOwner)
	assert.NotEqual(t, http.StatusOK, code, "a hash without 'read' is no confirm: %v", out)

	code, out = g.goLive(t, id)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "live", out["state"])
	assert.Equal(t, id, out["id"])
	for k := range out {
		assert.Contains(t, []string{"id", "state", "paused_reason", "audience", "expires_at"}, k, "the Hub gets no views, agents, viewers, address or Hub link")
	}
	l := g.link(t, id)
	assert.Equal(t, live.StateLive, l.State)
	assert.Equal(t, hubVia, l.Via)
	rows := 0
	for _, a := range g.acts {
		if a == "live_call|link|"+id {
			rows++
		}
	}
	assert.Equal(t, 3, rows, "the go-live attempts the Hub made are each in the record: bad hash, no read, and the one that went live")
}

func TestAGoLiveFromTheHubWritesItsRowFirstAndIsRefusedWhenTheRowCannotBeWritten(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	code, out := g.do(t, "GET", "/preview", id, "", pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	hash := out["hash"].(string)
	g.lh.SetActivity(func(context.Context, board.ActivityMeta, string, string, string, string, string) error {
		return errors.New("disk full")
	})
	code, out = g.do(t, "POST", "/go-live", id, `{"hash":"`+hash+`","read":true}`, pairedOwner)
	assert.Equal(t, http.StatusInternalServerError, code, "%v", out)
	assert.Equal(t, live.StateDraft, g.link(t, id).State, "nothing went live from the Hub with no row")
	for _, tail := range []string{"/resume", "/renew"} {
		code, _ = g.do(t, "POST", tail, id, `{"hash":"`+hash+`","add":60}`, pairedOwner)
		assert.NotEqual(t, http.StatusOK, code, tail)
	}
	// a pause or a stop is never held back by a row that cannot be written
	g.rows, g.acts = nil, nil
	g.lh.SetActivity(func(context.Context, board.ActivityMeta, string, string, string, string, string) error {
		return errors.New("disk full")
	})
	code, out = g.do(t, "POST", "/stop", id, `{}`, pairedOwner)
	assert.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, live.StateStopped, g.link(t, id).State)
}

func TestAHubCallOnALinkMadeHereOnlyNarrowsIt(t *testing.T) {
	g := newHubRig(t)
	g.on(t, settings.LiveFromHub)
	code, out := oneAgentRoute(t, "POST", "/api/live/links").do(g.lh, createBody, livePerson) // started at this computer: StartedBy is empty
	require.Equal(t, http.StatusOK, code, "%v", out)
	id := out["id"].(string)
	assert.Empty(t, g.link(t, id).StartedBy)
	for _, c := range []struct{ method, tail, body string }{
		{"PUT", "/views", `{"expires_in":"24h"}`},
		{"GET", "/preview", ""},
		{"POST", "/go-live", `{"hash":"x","read":true}`},
		{"POST", "/resume", `{"hash":"x"}`},
		{"POST", "/renew", `{"add":60}`},
	} {
		code, out = g.do(t, c.method, c.tail, id, c.body, pairedOwner)
		assert.Equal(t, http.StatusForbidden, code, c.tail)
		assert.Equal(t, "not_hub_started", out["error"], c.tail)
	}
	code, _ = g.do(t, "POST", "/stop", id, `{}`, pairedOwner)
	assert.Equal(t, http.StatusOK, code, "the Hub's owner can always stop a link")
}

func TestPublicNeedsItsSwitchAtTheDraftTheGoLiveAndTheWait(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	public := `{"agent_key":"Backend Dev","audience":"public","expires_in_s":86400,"delay_s":30}`
	code, out := g.do(t, "PUT", "/views", id, public, pairedOwner)
	assert.Equal(t, http.StatusForbidden, code, "%v", out)
	assert.Equal(t, "public_off", out["error"], "a public draft cannot be made from the Hub while the switch is off")
	// the person turns the public switch on at the Hub: the first public link waits 15 minutes
	g.on(t, settings.LivePublic)
	require.NoError(t, g.st.SetSetting(context.Background(), settings.LivePublicHubOnAt, g.clock.t.UTC().Format(time.RFC3339Nano)))
	code, out = g.do(t, "PUT", "/views", id, public, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, out = g.goLive(t, id)
	assert.Equal(t, http.StatusConflict, code, "%v", out)
	assert.Equal(t, "public_wait", out["error"])
	g.clock.t = g.clock.t.Add(live.PublicWait + time.Second)
	code, out = g.goLive(t, id)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "public", out["audience"])
	// the switch turned off again: a renew through the Hub is refused with the typed word
	require.NoError(t, g.st.SetSetting(context.Background(), settings.LivePublic, "False"))
	code, out = g.do(t, "POST", "/renew", id, `{"add":60}`, pairedOwner)
	assert.Equal(t, http.StatusForbidden, code, "%v", out)
	assert.Equal(t, "public_off", out["error"])
}

func TestRenewFromTheHubMovesTheEndAndNeverLiftsTheCaps(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	code, out := g.do(t, "PUT", "/views", id, `{"agent_key":"Backend Dev","expires_in":"24h","delay_s":30}`, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, out = g.goLive(t, id)
	require.Equal(t, http.StatusOK, code, "%v", out)
	end := g.link(t, id).ExpiresAt
	confirmed := g.link(t, id).ConfirmedAt
	g.acts = nil
	code, out = g.do(t, "POST", "/renew", id, `{"add":3600}`, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	l := g.link(t, id)
	assert.Equal(t, end.Add(time.Hour), l.ExpiresAt)
	assert.Equal(t, confirmed, l.ConfirmedAt, "a renew is not a re-confirm")
	assert.Equal(t, []string{"live_call|link|" + id}, g.acts)
	code, out = g.do(t, "POST", "/renew", id, `{"add":99999999}`, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.False(t, g.link(t, id).ExpiresAt.After(g.clock.t.Add(live.MaxExpiry)), "never past 30 days from now")
	for _, body := range []string{`{"add":0}`, `{"add":-5}`, `{"add":60,"extra":1}`} {
		code, _ = g.do(t, "POST", "/renew", id, body, pairedOwner)
		assert.GreaterOrEqual(t, code, 400, body)
	}
}

func TestPauseAndResumeFromTheHub(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	code, out := g.goLive(t, id)
	require.Equal(t, http.StatusOK, code, "%v", out)
	g.acts = nil
	code, out = g.do(t, "POST", "/pause", id, `{}`, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "paused", out["state"])
	code, out = g.do(t, "GET", "/preview", id, "", pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, out = g.do(t, "POST", "/resume", id, `{"hash":"`+out["hash"].(string)+`"}`, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "live", out["state"])
	assert.Equal(t, []string{"live_call|link|" + id, "live_call|link|" + id}, g.acts, "a row for the pause and one for the resume")
}

// A call from this computer is as before: the person's, the whole link answered, no Hub row.
func TestTheSameCallsHereAreAsBeforeAndLeaveNoHubRow(t *testing.T) {
	g := newHubRig(t)
	code, out := oneAgentRoute(t, "POST", "/api/live/links").do(g.lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	id := out["id"].(string)
	assert.Equal(t, "draft", out["state"], "the whole link view")
	code, out = g.do(t, "PUT", "/views", id, `{"agent_key":"Backend Dev","expires_in":"24h"}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "24h", out["expires_in"])
	code, out = g.do(t, "POST", "/pause", id, `{}`, livePerson)
	assert.NotEqual(t, http.StatusForbidden, code, "%v", out)
	assert.Empty(t, g.acts, "nothing done here is a Hub call")
}

// A Hub-started link comes down with the switch, and its stop is told to the Hub (item 6): the switch turned off here queues one stopped message per link, with its closed reason.
func TestTurningTheSwitchOffStopsTheHubStartedLinksAndQueuesOneStoppedEach(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	code, out := g.goLive(t, id)
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, body, _ := g.call("PUT", `{"allow_live_from_hub":false}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	assert.Equal(t, live.StateStopped, g.link(t, id).State)
	m, err := g.lh.manager()
	require.NoError(t, err)
	var stopped []live.Message
	for _, msg := range m.Drain() {
		if msg.Kind == "stopped" {
			stopped = append(stopped, msg)
		}
	}
	require.Len(t, stopped, 1)
	assert.Equal(t, live.StopSwitchOff, stopped[0].Reason)
	assert.Equal(t, g.link(t, id).HubLink, stopped[0].HubLink)
}

// The person's own list says which Hub account started a link (text, cleaned), so the page can show the banner and the card; a link started here says nothing.
func TestTheLinkListNamesTheHubAccountThatStartedALink(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	m, err := g.lh.manager()
	require.NoError(t, err)
	l, err := m.Get(id)
	require.NoError(t, err)
	v := g.lh.view(context.Background(), m, l)
	assert.Equal(t, phoneOwner, v.StartedBy)
	raw, err := json.Marshal(v)
	require.NoError(t, err)
	assert.Contains(t, string(raw), `"started_by":"`+phoneOwner+`"`)
	l.StartedBy = ""
	raw, err = json.Marshal(g.lh.view(context.Background(), m, l))
	require.NoError(t, err)
	assert.NotContains(t, string(raw), "started_by")
}
