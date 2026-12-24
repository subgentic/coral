package analyticsroutes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// task #29057: GET /api/resources/history is the runs that ended, newest first, numbers and names only, the person's alone.

func historyHandler(t *testing.T, evs ...resourcequeue.Event) *ResourceQueueAnalyticsHandler {
	t.Helper()
	dir := t.TempDir()
	m, err := resources.Open(resources.Options{Path: filepath.Join(dir, "resources.json"), HistoryPath: filepath.Join(dir, "h.db")})
	require.NoError(t, err)
	t.Cleanup(func() { m.History().Close() })
	for _, e := range evs {
		m.History().Add(e)
	}
	return NewResourceQueueAnalyticsHandler(m, nil)
}

func getRuns(t *testing.T, h *ResourceQueueAnalyticsHandler, query string, person bool) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest("GET", "/api/resources/history"+query, nil)
	if person {
		req = req.WithContext(context.WithValue(req.Context(), routekit.CallerKindKey{}, routekit.CallerDashCookie))
	}
	rec := httptest.NewRecorder()
	h.RecentRuns(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestHistoryListsEndedRunsNewestFirstWithTheWaitFromTheGrant(t *testing.T) {
	at := func(m int) time.Time { return time.Date(2026, 12, 24, 8, m, 0, 0, time.UTC) }
	h := historyHandler(t,
		resourcequeue.Event{At: at(1), Kind: "granted", Resource: "mini", Agent: "A", Entry: 1, Wait: 5 * time.Second},
		resourcequeue.Event{At: at(2), Kind: "released", Resource: "mini", Agent: "A", Entry: 1, Held: time.Minute, Why: "released", Renews: 2, Task: 7, Pattern: "go test"},
		resourcequeue.Event{At: at(3), Kind: "enqueued", Resource: "mini", Agent: "B", Entry: 2},
		resourcequeue.Event{At: at(4), Kind: "released", Resource: "pool", Member: "epoch", Agent: "C", Entry: 3, Held: time.Second, Why: "call ended"},
		resourcequeue.Event{At: at(5), Kind: "expired", Resource: "mini", Agent: "D", Entry: 4, Held: time.Hour, Why: "lease"},
	)
	code, out := getRuns(t, h, "", true)
	require.Equal(t, 200, code, out)
	runs := out["runs"].([]any)
	require.Len(t, runs, 3, "the enqueued and granted rows are not runs that ended")
	first := runs[0].(map[string]any)
	assert.Equal(t, "D", first["agent"], "newest first")
	assert.Equal(t, "lease", first["why"])
	last := runs[2].(map[string]any)
	assert.Equal(t, "A", last["agent"])
	assert.EqualValues(t, 5000, last["wait_ms"], "the wait lives on the granted row")
	assert.EqualValues(t, 60000, last["hold_ms"])
	assert.EqualValues(t, 2, last["renews"])
	assert.EqualValues(t, 7, last["task_id"])
	assert.Equal(t, "go test", last["pattern"])

	_, out = getRuns(t, h, "?resource=mini", true)
	assert.Len(t, out["runs"], 2, "one resource")
	_, out = getRuns(t, h, "?resource=pool", true)
	assert.Len(t, out["runs"], 1, "a pool by its name")
	_, out = getRuns(t, h, "?resource=epoch", true)
	assert.Len(t, out["runs"], 1, "or the machine its entry went to")
	_, out = getRuns(t, h, "?limit=2", true)
	runs = out["runs"].([]any)
	require.Len(t, runs, 2)
	assert.Equal(t, "D", runs[0].(map[string]any)["agent"], "the limit keeps the newest")
}

func TestHistoryIsEmptyNotAnErrorAndRefusesBadLimitsAndNonPeople(t *testing.T) {
	h := historyHandler(t)
	code, out := getRuns(t, h, "", true)
	require.Equal(t, 200, code)
	assert.Equal(t, []any{}, out["runs"], "an empty list, not null")
	for _, q := range []string{"?limit=0", "?limit=-1", "?limit=x"} {
		code, _ = getRuns(t, h, q, true)
		assert.Equal(t, 400, code, q)
	}
	code, _ = getRuns(t, h, "", false)
	assert.Equal(t, http.StatusForbidden, code, "a caller that is not the person is refused")
	code, out = getRuns(t, NewResourceQueueAnalyticsHandler(nil, nil), "", true)
	assert.Equal(t, 200, code)
	assert.Equal(t, false, out["queue"], "no queue says so")
}

func TestHistoryLimitIsCapped(t *testing.T) {
	var evs []resourcequeue.Event
	for i := 0; i < recentRunsMax+20; i++ {
		evs = append(evs, resourcequeue.Event{At: time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC).Add(time.Duration(i) * time.Second), Kind: "released", Resource: "mini", Agent: "A", Entry: int64(i + 1), Why: "released"})
	}
	h := historyHandler(t, evs...)
	_, out := getRuns(t, h, "?limit=100000", true)
	assert.Len(t, out["runs"], recentRunsMax)
	_, out = getRuns(t, h, "", true)
	assert.Len(t, out["runs"], recentRunsDefault)
}
