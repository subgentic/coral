package routes

import (
	"net/http"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/limitwaits"
	"github.com/subgentic/coral/internal/store"
)

func TestInboxVsChatAndResourceQueueTakeFromAndTo(t *testing.T) {
	rig := newCmtRig(t)
	day := func(ago int) string { return time.Now().UTC().AddDate(0, 0, -ago).Format("2006-01-02") }
	ivc := ivcServer(t, rig, true)
	code, out := getIVC(t, ivc.URL, "?from="+day(9)+"&to="+day(0), nil)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.EqualValues(t, 10, out["days_asked"], "the range's days")
	assert.Equal(t, day(0), out["last_day"], "the reply names the range's last day")
	code, out = getIVC(t, ivc.URL, "?from="+day(20)+"T00:00:00-08:00&to="+day(10)+"T00:00:00-08:00", nil)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, day(10), out["last_day"], "a past range ends on its own last UTC day (08:00Z), not today")
	assert.EqualValues(t, 11, out["days_asked"], "the UTC days its bounds touch: the 20th to the 10th ago")
	code, out = getIVC(t, ivc.URL, "?days=7", nil)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Nil(t, out["last_day"], "the old days read has no last day")
	code, _ = getIVC(t, ivc.URL, "?from="+day(0)+"&to="+day(3), nil)
	assert.Equal(t, http.StatusBadRequest, code)

	rq, _, clk := rqServer(t, rig, true)
	day = func(ago int) string { return clk.t.AddDate(0, 0, -ago).Format("2006-01-02") }
	code, out = getRQ(t, rq.URL, "?from="+day(13)+"&to="+day(0), nil)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.EqualValues(t, 14, out["days_asked"])
	code, _ = getRQ(t, rq.URL, "?to="+day(0), nil)
	assert.Equal(t, http.StatusBadRequest, code)
}

func TestLimitWaitsTakeFromAndTo(t *testing.T) {
	resetOwnerState(t)
	withLabel(t, ownerLabel, nil)
	r := newLWRig(t)
	r.wait("Lead Developer", "alpha", lwTime(23, 9), limitwaits.EndedAtReset)
	r.wait("Lead Developer", "alpha", lwTime(22, 8), limitwaits.EndedAtReset)
	r.wait("Old", "alpha", lwTime(10, 9), limitwaits.EndedAtReset)
	code, out := r.get(q("from", "2026-11-10", "to", "2026-11-22"), person)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.EqualValues(t, 2, out["totals"].(map[string]any)["waits"], "the 10th and the 22nd; the 23rd is after to")
	assert.EqualValues(t, 13, out["days_asked"])
	code, _ = r.get(q("from", "2026-11-22", "to", "2026-11-10"), person)
	assert.Equal(t, http.StatusBadRequest, code)
}

// the waste read: from and to replace days
func TestWasteTakesFromAndTo(t *testing.T) {
	resetOwnerState(t)
	withLabel(t, ownerLabel, nil)
	ts, _, db := seriesRouter(t)
	h := NewTokenUsageHandler(db)
	now := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)
	h.SetClock(func() time.Time { return now })
	r := chi.NewRouter()
	r.Get("/api/analytics/waste", func(w http.ResponseWriter, req *http.Request) { h.Waste(w, person(req)) }) // the person at this computer
	b := "alpha"
	u := store.TokenUsage{SessionID: "24395000-0000-4000-8000-0000000000a1", AgentName: "Lead", AgentType: "codex", BoardName: &b, Model: "m", InputTokens: 100, CacheReadTokens: 300,
		TotalTokens: 400, RecordedAt: now.Add(-10 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"), Source: "jsonl"}
	require.NoError(t, ts.RecordUsage(t.Context(), &u))
	var out struct {
		Rows []map[string]any `json:"rows"`
	}
	require.Equal(t, 200, seriesGet(t, r, "/api/analytics/waste?from=2026-11-10&to=2026-11-20", false, &out))
	require.Len(t, out.Rows, 1, "the usage of the 14th is inside")
	require.Equal(t, 200, seriesGet(t, r, "/api/analytics/waste?from=2026-11-16&to=2026-11-24", false, &out))
	assert.Empty(t, out.Rows, "a range after it leaves it out")
	require.Equal(t, 200, seriesGet(t, r, "/api/analytics/waste?days=7", false, &out))
	assert.Empty(t, out.Rows, "the old days still work")
	assert.Equal(t, http.StatusBadRequest, seriesGet(t, r, "/api/analytics/waste?to=2026-11-20", false, nil))
}
