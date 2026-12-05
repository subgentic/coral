package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/limitwaits"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #24395: the Analytics page's one Period control has a Custom range, so every read the page makes takes from and to (the user's local day bounds as RFC 3339
// instants, or bare UTC dates) beside its old range values, which keep working.

func TestAnalyticsWindowParsesFromAndTo(t *testing.T) {
	now := time.Date(2026, 12, 4, 15, 0, 0, 0, time.UTC)
	parse := func(from, to string) (analyticsWindow, error) {
		q := url.Values{}
		if from != "" {
			q.Set("from", from)
		}
		if to != "" {
			q.Set("to", to)
		}
		return parseAnalyticsWindow(q, now)
	}
	w, err := parse("", "")
	require.NoError(t, err)
	assert.False(t, w.Custom, "neither is the read's own range")

	w, err = parse("2026-11-03T00:00:00-08:00", "2026-12-05T00:00:00-08:00")
	require.NoError(t, err)
	assert.True(t, w.Custom)
	assert.Equal(t, time.Date(2026, 11, 3, 8, 0, 0, 0, time.UTC), w.From, "the user's local midnight, in UTC")
	assert.Equal(t, time.Date(2026, 12, 5, 8, 0, 0, 0, time.UTC), w.To)
	assert.Equal(t, "2026-11-03", w.From.In(w.Zone).Format("2006-01-02"), "the days are named in the user's offset")
	assert.Equal(t, 32, windowDays(w))

	w, err = parse("2026-11-03", "2026-11-03")
	require.NoError(t, err)
	assert.Equal(t, 24*time.Hour, w.Span(), "a bare to is the end of that day: one day")

	for _, bad := range [][2]string{
		{"2026-11-03", ""},                               // one without the other
		{"", "2026-11-03"},                               //
		{"yesterday", "2026-11-03"},                      // not a date
		{"2026-11-03", "2026-13-01"},                     //
		{"2026-11-04", "2026-11-03"},                     // from after to
		{"2026-11-03T05:00:00Z", "2026-11-03T05:00:00Z"}, // empty
		{"2026-12-05", "2026-12-06"},                     // from in the future
		{"2025-01-01", "2026-12-01"},                     // over a year
	} {
		_, err := parse(bad[0], bad[1])
		assert.Error(t, err, "%v", bad)
	}
}

// the token-usage reads the page makes: summary, by-team, by-branch and the time series
func TestTokenUsageReadsTakeFromAndTo(t *testing.T) {
	ts, r, db := seriesRouter(t)
	h := NewTokenUsageHandler(db)
	r.Get("/api/token-usage/by-team", h.UsageSummaryByBoard)
	r.Get("/api/token-usage/by-branch", h.UsageSummaryByBranch)
	now := time.Now().UTC()
	rec := func(id string, ago time.Duration, cost float64) {
		b := "alpha"
		u := store.TokenUsage{SessionID: id, AgentName: id, AgentType: "claude", Model: "opus", InputTokens: 100, OutputTokens: 1, TotalTokens: 101, CostUSD: cost, BoardName: &b,
			RecordedAt: now.Add(-ago).Format("2006-01-02T15:04:05.000Z"), Source: "jsonl"}
		require.NoError(t, ts.RecordUsage(t.Context(), &u))
	}
	rec("recent", 3*24*time.Hour, 0.5)
	rec("older", 20*24*time.Hour, 2)
	day := func(ago int) string { return now.AddDate(0, 0, -ago).Format("2006-01-02") }
	window := "from=" + day(5) + "&to=" + day(1) // the recent row's days only

	var sum struct {
		Totals  map[string]any   `json:"totals"`
		ByAgent []map[string]any `json:"by_agent"`
		ByModel []map[string]any `json:"by_model"`
	}
	require.Equal(t, 200, seriesGet(t, r, "/api/token-usage/summary?"+window, false, &sum))
	assert.InDelta(t, 0.5, sum.Totals["cost_usd"].(float64), 1e-9, "the row 20 days ago is before from")
	require.Len(t, sum.ByAgent, 1)
	assert.Equal(t, "recent", sum.ByAgent[0]["session_id"])
	require.Len(t, sum.ByModel, 1)
	assert.InDelta(t, 0.5, sum.ByModel[0]["cost_usd"].(float64), 1e-9)
	require.Equal(t, 200, seriesGet(t, r, "/api/token-usage/summary?from="+day(25)+"&to="+day(10), false, &sum))
	assert.InDelta(t, 2.0, sum.Totals["cost_usd"].(float64), 1e-9, "a range that ends before the recent row leaves it out")
	require.Equal(t, 200, seriesGet(t, r, "/api/token-usage/summary?since="+url.QueryEscape(now.AddDate(0, 0, -30).Format(time.RFC3339)), false, &sum))
	assert.InDelta(t, 2.5, sum.Totals["cost_usd"].(float64), 1e-9, "since alone still works")

	var teams struct {
		Teams []map[string]any `json:"teams"`
	}
	require.Equal(t, 200, seriesGet(t, r, "/api/token-usage/by-team?from="+day(25)+"&to="+day(10), false, &teams))
	require.Len(t, teams.Teams, 1, "%v", teams)
	assert.InDelta(t, 2.0, teams.Teams[0]["cost_usd"].(float64), 1e-9)
	require.Equal(t, 200, seriesGet(t, r, "/api/token-usage/by-branch?"+window, false, nil))

	var series struct {
		Buckets  []map[string]any `json:"buckets"`
		Interval string           `json:"interval"`
	}
	require.Equal(t, 200, seriesGet(t, r, "/api/token-usage/timeseries?"+window, false, &series))
	assert.Equal(t, "1h", series.Interval, "five days is read in hours, as a since of five days is")
	total := 0.0
	for _, b := range series.Buckets {
		total += b["cost_usd"].(float64)
	}
	assert.InDelta(t, 0.5, total, 1e-9)
	require.Equal(t, 200, seriesGet(t, r, "/api/token-usage/timeseries?from="+day(40)+"&to="+day(0), false, &series))
	assert.Equal(t, "1d", series.Interval)
	require.Equal(t, 200, seriesGet(t, r, "/api/token-usage/timeseries?from="+day(200)+"&to="+day(0), false, &series))
	assert.Equal(t, "1w", series.Interval, "a range over 92 days is read in weeks")
	total = 0
	for _, b := range series.Buckets {
		total += b["cost_usd"].(float64)
		bt, err := time.Parse(time.RFC3339, b["bucket"].(string))
		require.NoError(t, err)
		assert.Equal(t, time.Monday, bt.Weekday(), "a week bucket starts on a Monday: %v", b["bucket"])
	}
	assert.InDelta(t, 2.5, total, 1e-9)

	for _, path := range []string{"/api/token-usage/summary", "/api/token-usage/by-team", "/api/token-usage/by-branch", "/api/token-usage/timeseries"} {
		for _, bad := range []string{"from=" + day(5), "from=" + day(1) + "&to=" + day(5), "from=" + day(-2) + "&to=" + day(-3), "from=x&to=" + day(1)} {
			assert.Equal(t, http.StatusBadRequest, seriesGet(t, r, path+"?"+bad, false, nil), path+"?"+bad)
		}
	}
}

func TestAnalyticsTasksTakeFromAndTo(t *testing.T) {
	e := newTasksEnv(t)
	e.done("alpha", "old", "Alpha Dev", effSessA, 41*24*time.Hour, 40*24*time.Hour, "completed", "")
	e.done("alpha", "new", "Alpha Dev", effSessA, 3*24*time.Hour, 2*24*time.Hour, "completed", "")
	day := func(ago int) string { return e.now.AddDate(0, 0, -ago).Format("2006-01-02") }
	code, b := e.get("from=" + day(45) + "&to=" + day(36))
	require.Equal(t, 200, code)
	assert.Equal(t, 1, b.Total.Completed, "the task done 40 days ago only")
	assert.Equal(t, "day", b.Bucket)
	assert.Len(t, b.Buckets, 10, "one bucket per day of the range")
	assert.Equal(t, day(45)+"T00:00:00Z", b.Buckets[0])
	code, b = e.get("from=" + day(200) + "&to=" + day(0))
	require.Equal(t, 200, code)
	assert.Equal(t, "week", b.Bucket, "over 92 days the buckets are weeks")
	assert.Equal(t, 2, b.Total.Completed)
	code, b = e.get("from=" + day(0) + "&to=" + day(0))
	require.Equal(t, 200, code)
	assert.Equal(t, "hour", b.Bucket, "a range of one day is read in hours")
	code, b = e.get("range=7d")
	require.Equal(t, 200, code)
	assert.Equal(t, 1, b.Total.Completed, "the old range still works")
	for _, bad := range []string{"from=" + day(3), "from=" + day(1) + "&to=" + day(3), "range=1y"} {
		code, _ := e.get(bad)
		assert.Equal(t, http.StatusBadRequest, code, bad)
	}
}

func TestAnalyticsActivityTakesFromAndTo(t *testing.T) {
	bs, err := board.NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	ctx := context.Background()
	_, err = bs.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "Orchestrator", nil, "all")
	require.NoError(t, err)
	_, err = bs.PostMessage(ctx, "team", "Orchestrator", "hello @Operator", nil)
	require.NoError(t, err)
	h := NewActivityHandler(bs)
	today := time.Now().UTC()
	day := func(ago int) string { return today.AddDate(0, 0, -ago).Format("2006-01-02") }
	code, body := activityGet(t, h, "team=team&from="+day(1)+"&to="+day(0))
	require.Equal(t, http.StatusOK, code, body)
	assert.Contains(t, body, `"agent_posts":1`)
	assert.Contains(t, body, `"range":"custom"`)
	code, body = activityGet(t, h, "team=team&from="+day(30)+"&to="+day(20))
	require.Equal(t, http.StatusOK, code, body)
	assert.Contains(t, body, `"agent_posts":0`, "today's post is after the range")
	code, _ = activityGet(t, h, "team=team&from="+day(1))
	assert.Equal(t, http.StatusBadRequest, code)
}

func TestAnalyticsEfficiencyTakesFromAndTo(t *testing.T) {
	e := newEffEnv(t)
	day := func(ago int) string { return time.Now().UTC().AddDate(0, 0, -ago).Format("2006-01-02") }
	code, body := e.get(t, "metric=tokens_per_commit&group_by=provider&from="+day(20)+"&to="+day(0))
	require.Equal(t, http.StatusOK, code, "%v", body)
	assert.Equal(t, "custom", body["range"])
	code, _ = e.get(t, "metric=tokens_per_commit&group_by=provider&from="+day(2)+"&to="+day(5))
	assert.Equal(t, http.StatusBadRequest, code)
	code, _ = e.get(t, "metric=tokens_per_commit&group_by=provider&range=7d")
	assert.Equal(t, http.StatusOK, code, "the old range still works")
}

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

func TestSpendTakesFromAndTo(t *testing.T) {
	rig := newSpendRig(t)
	code, week := rig.get(t, "/api/board/"+rig.board+"/spend?range=7d")
	require.Equal(t, http.StatusOK, code)
	code, out := rig.get(t, "/api/board/"+rig.board+"/spend?from=2026-10-19&to=2026-10-25")
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "custom", out["range"])
	assert.Equal(t, week["window_start"], out["window_start"], "the same seven days as range=7d")
	assert.Equal(t, week["window_end"], out["window_end"])
	assert.Equal(t, week["tokens"], out["tokens"], "and the same figures")
	require.Len(t, out["per_day"].([]any), 7)

	code, out = rig.get(t, "/api/board/"+rig.board+"/spend?from="+url.QueryEscape("2026-10-20T00:00:00+02:00")+"&to="+url.QueryEscape("2026-10-22T00:00:00+02:00"))
	require.Equal(t, http.StatusOK, code, "%v", out)
	days := out["per_day"].([]any)
	require.Len(t, days, 2)
	assert.Equal(t, "2026-10-20", days[0].(map[string]any)["day"], "a day is named in the user's offset, not UTC's (22:00Z on the 19th)")

	code, out = rig.get(t, "/api/board/"+rig.board+"/spend?from=2026-10-21&to=2026-10-21")
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Len(t, out["per_hour"].([]any), 24, "a range of one day is read in hours")
	assert.NotContains(t, out, "per_day", "and only its hours")

	for _, bad := range []string{"?from=2026-10-21", "?from=2026-10-22&to=2026-10-21", "?range=7d&team=x"} {
		code, _ := rig.get(t, "/api/board/"+rig.board+"/spend"+bad)
		assert.Equal(t, http.StatusBadRequest, code, bad)
	}
}

// the waste read: from and to replace days
func TestWasteTakesFromAndTo(t *testing.T) {
	resetOwnerState(t)
	withLabel(t, ownerLabel, nil)
	ts, _, db := seriesRouter(t)
	h := NewTokenUsageHandler(db)
	now := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)
	h.now = func() time.Time { return now }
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

func TestCallMetricsSummaryTakesFromAndTo(t *testing.T) {
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "metrics.db"))
	require.NoError(t, err)
	defer db.Close()
	ctx := context.Background()
	now := time.Now().UTC()
	for _, m := range []store.CallMetric{
		{CallType: "tool", Operation: "Read", AgentName: "a1", CreatedAt: now.Add(-30 * time.Minute).Format(time.RFC3339Nano)},
		{CallType: "tool", Operation: "Edit", AgentName: "a1", CreatedAt: now.Add(-5 * time.Hour).Format(time.RFC3339Nano)},
	} {
		require.NoError(t, db.RecordCallMetric(ctx, &m))
	}
	h := NewCallMetricsHandler(db)
	read := func(q string) (int, map[string]any) {
		rec := httptest.NewRecorder()
		h.Summary(rec, httptest.NewRequest(http.MethodGet, "/api/call-metrics/summary"+q, nil))
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	ops := func(out map[string]any) []string {
		var got []string
		for _, r := range out["rows"].([]any) {
			got = append(got, r.(map[string]any)["operation"].(string))
		}
		return got
	}
	stamp := func(d time.Duration) string { return url.QueryEscape(now.Add(d).Format(time.RFC3339)) }
	code, out := read("?from=" + stamp(-6*time.Hour) + "&to=" + stamp(-time.Hour))
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, []string{"Edit"}, ops(out), "the call 30 minutes ago is after to")
	assert.EqualValues(t, 5, out["hours"], "hours is the range's")
	code, out = read("?hours=24")
	require.Equal(t, http.StatusOK, code)
	assert.ElementsMatch(t, []string{"Read", "Edit"}, ops(out), "the old hours read is unchanged")
	code, _ = read("?from=" + stamp(-time.Hour))
	assert.Equal(t, http.StatusBadRequest, code, "from without to")
}
