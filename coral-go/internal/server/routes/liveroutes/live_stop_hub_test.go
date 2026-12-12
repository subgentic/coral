package liveroutes

import (
	"context"
	"net/http"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/pkg/tunnel"
)

// fakeStopper records every stop the handler tells the Hub, and answers with err.
type fakeStopper struct {
	mu   sync.Mutex
	err  error
	vias []string
	ids  []string
}

func (f *fakeStopper) StopLink(_ context.Context, via, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.vias, f.ids = append(f.vias, via), append(f.ids, id)
	return f.err
}

func (f *fakeStopper) told() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.ids...)
}

// task #25947: the call goes to the Hub's own path with exactly {"link":"<id>"}, and only 200 {"ok":true} is a stop that took.
func TestTheTunnelStopCallSendsTheLinkAndAnswersByStatus(t *testing.T) {
	ctx := context.Background()
	id := live.NewHubLinkID()
	var path string
	var sent []byte
	var calls int
	h := live.TunnelViewerHub{Send: func(_ context.Context, _, p string, b []byte) (live.StatusReply, error) {
		path, sent, calls = p, b, calls+1
		return live.StatusReply{Status: 200, Body: []byte(`{"ok":true}`)}, nil
	}}
	require.NoError(t, h.StopLink(ctx, "lnk", id))
	assert.Equal(t, tunnel.LiveLinksStopPath, path)
	assert.Equal(t, "/live/v1/links/stop", path)
	assert.JSONEq(t, `{"link":"`+id+`"}`, string(sent), "the link id, nothing else")
	assert.Equal(t, 1, calls)
	require.NoError(t, h.StopLink(ctx, "lnk", id), "a repeat stop answers the same 200 {ok:true}")
	assert.Equal(t, 2, calls)

	sc := &scripted{}
	hub := sc.hub()
	sc.answer(404, `{"outcome":"not_live"}`, 0)
	assert.ErrorIs(t, hub.StopLink(ctx, "lnk", id), live.ErrStopUnavailable, "an older Hub, the opt-in off or below the floor")
	sc.answer(404, `404 page not found`, 0)
	assert.ErrorIs(t, hub.StopLink(ctx, "lnk", id), live.ErrStopUnavailable, "the unknown-path 404 of an older Hub")
	sc.answer(429, ``, 600)
	var rl *live.RateLimited
	require.ErrorAs(t, hub.StopLink(ctx, "lnk", id), &rl)
	assert.Equal(t, 10, rl.Minutes())
	sc.answer(503, `{"error":"audit"}`, 0)
	assert.ErrorIs(t, hub.StopLink(ctx, "lnk", id), live.ErrTryLater)
	sc.answer(503, `{"error":"rate_limited"}`, 5)
	assert.ErrorIs(t, hub.StopLink(ctx, "lnk", id), live.ErrHubDown)
	for name, rep := range map[string]struct {
		status int
		body   string
	}{"a 201": {201, `{"ok":true}`}, "another body": {200, `{"ok":false}`}, "no body": {200, ``}, "a 500": {500, `{}`}} {
		sc.answer(rep.status, rep.body, 0)
		assert.ErrorIs(t, hub.StopLink(ctx, "lnk", id), live.ErrHubDown, name+" is not a stop that took")
	}

	// a Hub that does not take live is never sent a thing
	sc2 := &scripted{err: tunnel.ErrLiveUnsupported}
	assert.ErrorIs(t, sc2.hub().StopLink(ctx, "lnk", id), live.ErrStopUnavailable)
	// a bad link id is not sent
	calls = 0
	assert.ErrorIs(t, h.StopLink(ctx, "lnk", "not-a-uuid"), live.ErrStopUnavailable)
	assert.Equal(t, 0, calls)
	assert.ErrorIs(t, live.TunnelViewerHub{}.StopLink(ctx, "lnk", id), live.ErrHubDown, "no transport")
}

// task #25947: Stop on this computer tells the Hub once, with the link's own Hub id and connection, after the link is stopped here; each Stop is one call, and the answer to the person does not change.
func TestStopFromTheComputerTellsTheHubOncePerStop(t *testing.T) {
	lh, create := newCreateRig(t)
	fc := &fakeCreator{}
	lh.SetLinkCreator(fc)
	fs := &fakeStopper{}
	lh.SetLinkStopper(fs)
	code, out := create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	stop := oneAgentRoute(t, "POST", "/stop")
	stop.id = out["id"].(string)
	assert.Empty(t, fs.told(), "making a link tells the Hub nothing about a stop")

	code, out = stop.do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "stopped", out["state"])
	assert.Equal(t, "told", out["stop_hub"], "the Hub revoked it")
	require.Len(t, fs.told(), 1)
	assert.Equal(t, fc.made[0], fs.told()[0], "the Hub link Coral made")
	m, err := lh.manager()
	require.NoError(t, err)
	l, err := m.Get(stop.id)
	require.NoError(t, err)
	assert.Equal(t, l.Via, fs.vias[0], "through the Hub connection the link names")

	code, _ = stop.do(lh, "", livePerson)
	assert.Equal(t, http.StatusOK, code, "a repeat Stop is allowed")
	assert.Len(t, fs.told(), 2, "one call per Stop")

	// every answer of the Hub leaves the link stopped here and the reply as it was
	for _, e := range []error{live.ErrStopUnavailable, live.ErrTryLater, live.ErrHubDown, &live.RateLimited{After: 60e9}} {
		fs.err = e
		code, out = stop.do(lh, "", livePerson)
		assert.Equal(t, http.StatusOK, code, "%v", e)
		assert.Equal(t, "stopped", out["state"], "%v", e)
	}
}

// task #25947: the phone's Stop (through the Hub, the owner's) tells the Hub too, once, and still answers exactly {"outcome":"stopped"}, even when the Hub says no.
func TestStopFromThePhoneTellsTheHubAndAnswersAsBefore(t *testing.T) {
	routekittest.WithOwnerLabel(t, phoneOwner)
	lh, create := newCreateRig(t)
	lh.SetLinkCreator(&fakeCreator{})
	fs := &fakeStopper{err: live.ErrHubDown}
	lh.SetLinkStopper(fs)
	code, out := create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	stop := oneAgentRoute(t, "POST", "/stop")
	stop.id = out["id"].(string)

	code, out = stop.do(lh, "", asHub("grantee", "hub-user-9999ffff"))
	assert.Equal(t, http.StatusForbidden, code)
	assert.Empty(t, fs.told(), "a refused caller tells the Hub nothing")

	code, out = stop.do(lh, "", asHub("owner", phoneOwner))
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, map[string]any{"outcome": "stopped"}, out)
	assert.Len(t, fs.told(), 1)
	code, out = stop.do(lh, "", asHub("owner", phoneOwner))
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, map[string]any{"outcome": "stopped"}, out, "a repeat Stop answers the same")
	assert.Len(t, fs.told(), 2)
}

// task #25947: no stopper wired, a team link (no agent) and a stop of a link that is not here tell the Hub nothing.
func TestAStopThatHasNothingToTellTheHubTellsItNothing(t *testing.T) {
	lh, create := newCreateRig(t)
	lh.SetLinkCreator(&fakeCreator{})
	code, out := create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	stop := oneAgentRoute(t, "POST", "/stop")
	stop.id = out["id"].(string)
	code, _ = stop.do(lh, "", livePerson)
	assert.Equal(t, http.StatusOK, code, "no stopper wired: Stop works as before")

	fs := &fakeStopper{}
	lh.SetLinkStopper(fs)
	stop.id = "no-such-link"
	code, _ = stop.do(lh, "", livePerson)
	assert.NotEqual(t, http.StatusOK, code)
	assert.Empty(t, fs.told(), "a link that is not here")

	// a team link (no agent), and a link with no Hub link or no Hub connection of its own, are not told; a one-agent link is
	ctx := context.Background()
	assert.Equal(t, "", lh.tellHubStopped(ctx, live.Link{HubLink: liveHub, Via: "lnk", HubMade: true}))
	assert.Equal(t, "", lh.tellHubStopped(ctx, live.Link{HubLink: "", Via: "lnk", HubMade: true, Views: live.Views{AgentKey: "Backend Dev"}}))
	assert.Equal(t, "", lh.tellHubStopped(ctx, live.Link{HubLink: liveHub, Via: "", HubMade: true, Views: live.Views{AgentKey: "Backend Dev"}}))
	assert.Empty(t, fs.told(), "a team link, no Hub link and no connection are not told")
	assert.Equal(t, "told", lh.tellHubStopped(ctx, live.Link{HubLink: liveHub, Via: "lnk", HubMade: true, Views: live.Views{AgentKey: "Backend Dev"}}))
	assert.Equal(t, []string{liveHub}, fs.told())
}

// task #25947: a Go live after a Stop is a new link with a new id: the stopped link's id is gone from the Hub for good.
func TestEachGoLiveAfterAStopIsANewHubLinkId(t *testing.T) {
	lh, create := newCreateRig(t)
	fc := &fakeCreator{}
	lh.SetLinkCreator(fc)
	fs := &fakeStopper{}
	lh.SetLinkStopper(fs)
	stop := oneAgentRoute(t, "POST", "/stop")
	seen := map[string]bool{}
	for i := 0; i < 3; i++ {
		code, out := create.do(lh, createBody, livePerson)
		require.Equal(t, http.StatusOK, code, "%v", out)
		stop.id = out["id"].(string)
		code, _ = stop.do(lh, "", livePerson)
		require.Equal(t, http.StatusOK, code)
	}
	for _, id := range fc.made {
		assert.False(t, seen[id], "an id is never made twice")
		seen[id] = true
	}
	assert.Equal(t, fc.made, fs.told(), "each stop told the Hub the id its create made")
}

// task #25947 (coral-hub Security): the computer can stop only a link it made itself. A pasted Hub link is not told (the Hub would answer not_live): Stop stops it here and says, not as an error, that it is to be
// stopped from the Hub too. A Hub that does not take the stop says the same; a Hub that cannot be reached now says not_sent. The phone's reply stays {"outcome":"stopped"}.
func TestAPastedHubLinkIsStoppedHereAndTheReplySaysToStopItFromTheHub(t *testing.T) {
	routekittest.WithOwnerLabel(t, phoneOwner)
	lh, create := newCreateRig(t)
	fc := &fakeCreator{}
	lh.SetLinkCreator(fc)
	fs := &fakeStopper{}
	lh.SetLinkStopper(fs)
	stop := oneAgentRoute(t, "POST", "/stop")

	code, out := create.do(lh, `{"hub_link":"`+liveHub+`","team":"team","agent_key":"Backend Dev"}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Empty(t, fc.made, "a pasted id makes nothing on the Hub")
	stop.id = out["id"].(string)
	code, out = stop.do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code, "stopped here, not an error: %v", out)
	assert.Equal(t, "stopped", out["state"])
	assert.Equal(t, "from_hub", out["stop_hub"], "stop it from the Hub too")
	assert.Empty(t, fs.told(), "nothing is sent for a link the computer did not make")
	code, out = stop.do(lh, "", asHub("owner", phoneOwner))
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, map[string]any{"outcome": "stopped"}, out, "the phone's reply is unchanged")
	assert.Empty(t, fs.told())

	// a link the computer made, on a Hub that does not take the stop (404): the same words; a Hub that cannot be reached: not_sent
	code, out = create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	stop.id = out["id"].(string)
	fs.err = live.ErrStopUnavailable
	code, out = stop.do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, "from_hub", out["stop_hub"])
	code, out = create.do(lh, createBody, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	stop.id = out["id"].(string)
	fs.err = live.ErrHubDown
	code, out = stop.do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, "not_sent", out["stop_hub"])
	assert.Equal(t, "stopped", out["state"])
}
