package analyticsroutes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #24406: a team's spend answer is kept for a minute and a burst of the same read shares one build; the call summary is kept for 20 s the same way. Live, spend took 2.9 s and the call summary 2.0 s,
// asked every 15 s from every open tab.
func TestSpendAnswerIsKeptAndSharedUntilItsTimeIsUp(t *testing.T) {
	rig := newSpendRig(t)
	rig.h.cacheTTL = time.Minute
	path := "/api/board/" + rig.board + "/spend?range=24h"
	code, first := rig.get(t, path)
	require.Equal(t, http.StatusOK, code)
	firstIn := num(first["tokens"].(map[string]any)["window"].(map[string]any)["input"])

	bn := rig.board
	require.NoError(t, rig.h.ts.RecordUsage(context.Background(), &store.TokenUsage{SessionID: "aaaaaaaa-7525-4000-8000-000000000001", AgentName: "Backend Dev", AgentType: "claude", BoardName: &bn, InputTokens: 5000, OutputTokens: 1, TotalTokens: 5001, RecordedAt: "2026-10-25T10:20:00Z", Source: "jsonl"}))

	_, kept := rig.get(t, path)
	assert.Equal(t, firstIn, num(kept["tokens"].(map[string]any)["window"].(map[string]any)["input"]), "the second read inside the minute is the first answer, not another build")

	rig.h.cacheTTL = 0 // time is up (and a read with no cache sees the new row)
	_, fresh := rig.get(t, path)
	assert.Equal(t, firstIn+5000, num(fresh["tokens"].(map[string]any)["window"].(map[string]any)["input"]))

	_, other := rig.get(t, "/api/board/"+rig.board+"/spend?range=7d")
	assert.Equal(t, "7d", other["range"], "another range is its own key")
}

func TestAnswerCacheSharesOneBuildAcrossABurstAndKeepsNoFailure(t *testing.T) {
	var c answerCache
	var builds atomic.Int32
	release := make(chan struct{})
	build := func(context.Context) ([]byte, string) {
		builds.Add(1)
		<-release
		return []byte(`{"n":1}`), ""
	}
	var wg sync.WaitGroup
	results := make([]string, 8)
	for i := range results {
		wg.Add(1)
		go func() {
			defer wg.Done()
			b, fail := c.do(context.Background(), "k", time.Minute, build)
			assert.Empty(t, fail)
			results[i] = string(b)
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	assert.EqualValues(t, 1, builds.Load(), "a burst of eight reads is one build")
	for _, r := range results {
		assert.Equal(t, `{"n":1}`, r)
	}
	b, _ := c.do(context.Background(), "k", time.Minute, build)
	assert.Equal(t, `{"n":1}`, string(b))
	assert.EqualValues(t, 1, builds.Load(), "and the next read inside the time is kept")

	var failures atomic.Int32
	failing := func(context.Context) ([]byte, string) { failures.Add(1); return nil, "boom" }
	_, fail := c.do(context.Background(), "bad", time.Minute, failing)
	assert.Equal(t, "boom", fail)
	_, fail = c.do(context.Background(), "bad", time.Minute, failing)
	assert.Equal(t, "boom", fail)
	assert.EqualValues(t, 2, failures.Load(), "a failed build is tried again, never kept")

	var zero atomic.Int32
	ok := func(context.Context) ([]byte, string) { zero.Add(1); return []byte("x"), "" }
	_, _ = c.do(context.Background(), "z", 0, ok)
	_, _ = c.do(context.Background(), "z", 0, ok)
	assert.EqualValues(t, 2, zero.Load(), "ttl 0 builds every time")
}

func TestCallMetricsSummaryIsKeptForAShortWhile(t *testing.T) {
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "cm.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	h := NewCallMetricsHandler(db)
	r := chi.NewRouter()
	r.Get("/api/call-metrics/summary", h.Summary)
	read := func() string {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/call-metrics/summary?hours=24", nil))
		require.Equal(t, http.StatusOK, rec.Code)
		return rec.Body.String()
	}
	first := read()
	require.NoError(t, db.RecordCallMetric(context.Background(), &store.CallMetric{CallType: "api", Operation: "/api/x", Method: "GET", StatusCode: 200, DurationMs: 3}))
	assert.Equal(t, first, read(), "a second read inside the time is the first answer")
	h.ttl = 0
	assert.NotEqual(t, first, read(), "with no cache the new call shows")
}

func TestAnswerCacheAPanickingBuildDoesNotHangTheKey(t *testing.T) {
	var c answerCache
	build := func(context.Context) ([]byte, string) { panic("boom") }
	func() {
		defer func() {
			if recover() == nil {
				t.Fatal("the panic should reach the caller (the server's recover)")
			}
		}()
		c.do(context.Background(), "k", time.Minute, build)
	}()
	done := make(chan struct{})
	go func() {
		defer close(done)
		body, fail := c.do(context.Background(), "k", time.Minute, func(context.Context) ([]byte, string) { return []byte("ok"), "" })
		if string(body) != "ok" || fail != "" {
			t.Errorf("later read = %q, %q; want ok", body, fail)
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("a later read hung behind the panicked build")
	}
}
