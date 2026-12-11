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
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/server/routes/analyticsroutes"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// The Analytics area moved to routes/analyticsroutes (task #25656). Its tests that need this package's
// identity rig (the Hub owner label, the comment rig) stay here; these are copies of the helpers they share
// with the moved tests, and the handlers' clocks are set through their setters.

const wasteCacheTTL = analyticsroutes.WasteCacheTTL

const readRefusal = "only the person at this computer, or its Hub owner, can read this"

type rqClock struct{ t time.Time }

func (c *rqClock) now() time.Time { return c.t }

func getIVC(t *testing.T, base, query string, hdr map[string]string) (int, map[string]any) {
	t.Helper()
	req, err := http.NewRequest("GET", base+"/api/analytics/inbox-vs-chat"+query, nil)
	require.NoError(t, err)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func getRQ(t *testing.T, base, query string, hdr map[string]string) (int, map[string]any) {
	t.Helper()
	req, err := http.NewRequest("GET", base+"/api/analytics/resource-queue"+query, nil)
	require.NoError(t, err)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func seriesGet(t *testing.T, r http.Handler, path string, agent bool, into any) int {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if agent {
		req = req.WithContext(context.WithValue(req.Context(), routekit.VerifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-a", SessionName: "agent-a"}))
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if into != nil && w.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), into))
	}
	return w.Code
}

func seriesRouter(t *testing.T) (*store.TokenUsageStore, *chi.Mux, *store.DB) {
	t.Helper()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "series.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	h := NewTokenUsageHandler(db)
	r := chi.NewRouter()
	r.Get("/api/token-usage", h.ListUsage)
	r.Get("/api/token-usage/summary", h.UsageSummary)
	r.Get("/api/token-usage/timeseries", h.UsageTimeSeries)
	r.Get("/api/token-usage/turns", h.UsageTurns)
	r.Get("/api/token-usage/session/{sessionID}/turns", h.SessionTurns)
	cm := NewCallMetricsHandler(db)
	cm.SetCacheTTL(0)
	r.Get("/api/call-metrics/summary", cm.Summary)
	return store.NewTokenUsageStore(db), r, db
}

func seedHours(t *testing.T, ts *store.TokenUsageStore) time.Time {
	t.Helper()
	base := time.Now().UTC().Truncate(time.Hour).Add(-6 * time.Hour)
	board := func(s string) *string { return &s }
	for i, u := range []store.TokenUsage{
		{SessionID: "s1", AgentName: "alpha", AgentType: "claude", BoardName: board("team-a"), Model: "opus", InputTokens: 100, OutputTokens: 10, CacheReadTokens: 900, TotalTokens: 110, CostUSD: 1, RecordedAt: base.Add(5 * time.Minute).Format("2006-01-02T15:04:05.000Z")},
		{SessionID: "s1", AgentName: "alpha", AgentType: "claude", BoardName: board("team-a"), Model: "opus", InputTokens: 100, OutputTokens: 10, CacheReadTokens: 900, TotalTokens: 110, CostUSD: 2, RecordedAt: base.Add(65 * time.Minute).Format("2006-01-02T15:04:05.000Z")},
		{SessionID: "s2", AgentName: "beta", AgentType: "codex", BoardName: board("team-b"), Model: "gpt", InputTokens: 300, OutputTokens: 30, TotalTokens: 330, CostUSD: 4, RecordedAt: base.Add(70 * time.Minute).Format("2006-01-02T15:04:05.000Z")},
	} {
		u := u
		u.Source = "jsonl"
		require.NoError(t, ts.RecordUsage(t.Context(), &u), i)
	}
	return base
}

func setupTokenUsageTest(t *testing.T) (*store.TokenUsageStore, *TokenUsageHandler, *chi.Mux) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "token_test.db")
	db, err := storetest.Open(t, dbPath)
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })

	ts := store.NewTokenUsageStore(db)
	h := NewTokenUsageHandler(db)
	r := chi.NewRouter()
	r.Get("/api/token-usage", h.ListUsage)
	r.Get("/api/token-usage/summary", h.UsageSummary)
	return ts, h, r
}
