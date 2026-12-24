package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"github.com/subgentic/coral/pkg/tunnel"
)

func rqServer(t *testing.T, rig *cmtRig, person bool) (*httptest.Server, *resources.Manager, *rqClock) {
	t.Helper()
	clk := &rqClock{t: time.Date(2026, 11, 5, 18, 0, 0, 0, time.UTC)}
	dir := t.TempDir()
	m, err := resources.Open(resources.Options{Path: filepath.Join(dir, "r.json"), HistoryPath: filepath.Join(dir, "h.db"), AgeStep: -1, Now: clk.now})
	require.NoError(t, err)
	t.Cleanup(m.Close)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "mac-heavy", Slots: 1}))
	h := NewResourceQueueAnalyticsHandler(m, rig.h.bs)
	h.SetClock(clk.now)
	r := chi.NewRouter()
	r.Get("/api/analytics/resource-queue", func(w http.ResponseWriter, req *http.Request) {
		if person {
			req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie))
		}
		h.Read(w, req)
	})
	s := httptest.NewServer(r)
	t.Cleanup(s.Close)
	return s, m, clk
}

func TestTheResourceQueueReadCountsUseWaitsAndTheBeforeAfterWithoutAnyText(t *testing.T) {
	rig := newCmtRig(t)
	srv, m, clk := rqServer(t, rig, true)
	ctx := context.Background()
	// an hour of use on the 5th: a holds 20 minutes, b waits 20 minutes behind it and holds 10, c is refused once by the hook
	clk.t = time.Date(2026, 11, 5, 16, 0, 0, 0, time.UTC)
	_, err := m.ClaimAuto(ctx, "mac-heavy", "a", "go test ./...")
	require.NoError(t, err)
	_, err = m.Claim(ctx, "mac-heavy", "b", "a private note that must never be sent")
	require.NoError(t, err)
	clk.t = clk.t.Add(20 * time.Minute)
	require.NoError(t, m.Queue().Release("mac-heavy", "a"))
	clk.t = clk.t.Add(10 * time.Minute)
	require.NoError(t, m.Queue().Release("mac-heavy", "b"))
	m.Record(resourcequeue.Event{At: clk.t, Kind: "refused", Resource: "mac-heavy", Agent: "c", Via: "hook", Pattern: "go test ./..."})
	_, err = rig.h.bs.PostMessage(ctx, "team", "Dev", "HEAVY RUN START: Dev, Mac, a secret-task-text", nil)
	require.NoError(t, err)
	m.History().Flush()
	clk.t = time.Date(2026, 11, 5, 18, 0, 0, 0, time.UTC)

	code, out := getRQ(t, srv.URL, "?days=7", nil)
	require.Equal(t, http.StatusOK, code, out)
	raw, _ := json.Marshal(out)
	assert.NotContains(t, string(raw), "private note", "no note in the numbers")
	assert.NotContains(t, string(raw), "secret-task-text", "no post text in the numbers")
	assert.Equal(t, "2026-11-05T16:00:00Z", out["go_live"])
	res := out["resources"].([]any)
	require.Len(t, res, 1)
	r0 := res[0].(map[string]any)
	assert.EqualValues(t, 2, r0["claims"], "two grants")
	assert.EqualValues(t, 1, r0["auto"])
	assert.EqualValues(t, 1, r0["hand"])
	assert.EqualValues(t, 1, r0["refused"])
	assert.EqualValues(t, 1200, r0["wait_median_s"], "b waited twenty minutes (the other grant waited none: median of 0 and 1200 is the upper middle)")
	assert.InDelta(t, 30.0/(7*24*60), r0["busy_pct"].(float64)/100, 0.0001, "thirty minutes held of seven days on one slot")
	assert.Equal(t, true, out["history"])
	hours := out["by_hour"].([]any)
	require.Len(t, hours, 24, "a bucket for each hour of the day (UTC)")
	h16 := hours[16].(map[string]any)["by_resource"].(map[string]any)
	assert.EqualValues(t, 2, h16["mac-heavy"], "both claims were made in the 16:00 hour")
	assert.EqualValues(t, 0, len(hours[3].(map[string]any)["by_resource"].(map[string]any)), "an hour with no claim has none")
	var today map[string]any
	for _, d := range out["per_day"].([]any) {
		if d.(map[string]any)["day"] == "2026-11-05" {
			today = d.(map[string]any)
		}
	}
	require.NotNil(t, today)
	assert.EqualValues(t, 2, today["by_resource"].(map[string]any)["mac-heavy"], "the day's claims, by resource")
	agents := out["by_agent"].([]any)
	assert.Len(t, agents, 2)
	pats := out["by_pattern"].([]any)
	require.Len(t, pats, 1)
	assert.Equal(t, "go test ./...", pats[0].(map[string]any)["pattern"])
}

func TestTheResourceQueueReadIsThePersonsAloneAndThisComputersAndCutsDays(t *testing.T) {
	rig := newCmtRig(t)
	notPerson, _, _ := rqServer(t, rig, false)
	code, out := getRQ(t, notPerson.URL, "", nil)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, readRefusal, out["error"], "a read says it is a read that was refused (#15740)")
	srv, _, _ := rqServer(t, rig, true)
	for name, hdr := range map[string]map[string]string{
		"a Hub stamp":     {tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubUserHeader: "someone"},
		"the Hub's owner": {tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: "hub-user-1234abcd"},
	} {
		code, _ := getRQ(t, srv.URL, "", hdr)
		assert.Equal(t, http.StatusForbidden, code, name)
	}
	_, out = getRQ(t, srv.URL, "?days=5000", nil)
	assert.EqualValues(t, 90, out["days_asked"])
	for _, bad := range []string{"?days=0", "?days=x"} {
		code, _ := getRQ(t, srv.URL, bad, nil)
		assert.Equal(t, http.StatusBadRequest, code, bad)
	}
}

// Design-14170 Area 7: the board-post baseline is off until a team turns it on, reads the team's own words, and counts a run on the machine of the resource its post names (derived from the queue, with no word list).
func TestThePostBaselineIsOffByDefaultAndDerivesTheMachineFromTheResource(t *testing.T) {
	rig := newCmtRig(t)
	srv, m, clk := rqServer(t, rig, true)
	ctx := context.Background()
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "cargo-box", Slots: 1, Machine: "buildhost"}))
	_, err := rig.h.bs.PostMessage(ctx, "team", "DevA", "BUILD SLOT START cargo-box, secret-text-a", nil)
	require.NoError(t, err)
	_, err = rig.h.bs.PostMessage(ctx, "team", "DevB", "BUILD SLOT START cargo-box, secret-text-b", nil)
	require.NoError(t, err)
	clk.t = time.Now().UTC().Add(2 * time.Hour) // both runs are still open: each lasts to "now", two hours of overlap

	code, out := getRQ(t, srv.URL, "?days=7", nil)
	require.Equal(t, http.StatusOK, code, out)
	heavy := out["heavy"].(map[string]any)
	assert.EqualValues(t, 0, heavy["runs"], "no team turned it on: the posts are not read")
	assert.EqualValues(t, 0, heavy["teams_reading_posts"])

	_, err = rig.h.bs.SetHeavyRules(ctx, "team", board.HeavyRules{Enabled: true, Marker: "build slot"})
	require.NoError(t, err)
	code, out = getRQ(t, srv.URL, "?days=7", nil)
	require.Equal(t, http.StatusOK, code, out)
	heavy = out["heavy"].(map[string]any)
	assert.EqualValues(t, 2, heavy["runs"], "the team's own marker is read")
	assert.EqualValues(t, 1, heavy["teams_reading_posts"])
	raw, _ := json.Marshal(out)
	assert.NotContains(t, string(raw), "secret-text", "no post text in the numbers")
	total, mac, mini := 0.0, 0.0, 0.0
	for _, d := range out["per_day"].([]any) {
		row := d.(map[string]any)
		if by, ok := row["overlap_by_machine"].(map[string]any); ok {
			assert.Len(t, by, 1, "one machine")
			total += by["buildhost"].(float64)
		}
		mac += row["overlap_mac_min"].(float64)
		mini += row["overlap_mini_min"].(float64)
	}
	assert.InDelta(t, 120.0, total, 1, "both runs were on the resource's machine, not on a word's")
	assert.Zero(t, mac+mini, "nothing is called Mac or mini by default any more")

	// another team that never turned it on adds nothing
	_, err = rig.h.bs.PostMessage(ctx, "other", "DevC", "BUILD SLOT START cargo-box", nil)
	require.NoError(t, err)
	_, out = getRQ(t, srv.URL, "?days=7", nil)
	assert.EqualValues(t, 2, out["heavy"].(map[string]any)["runs"])
}
