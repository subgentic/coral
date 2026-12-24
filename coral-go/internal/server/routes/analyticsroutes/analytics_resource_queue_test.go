package analyticsroutes

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// #13671: the resource queue's analytics are numbers only, the Operator's alone and this computer's.

type rqClock struct{ t time.Time }

func (c *rqClock) now() time.Time { return c.t }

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

func TestTheBeforeAfterCutSplitsTheGoLiveDayAtTheCutAndNeverCountsAnEventOnBothSides(t *testing.T) {
	h := &ResourceQueueAnalyticsHandler{}
	cut := QueueGoLive
	day := func(hh, mm int) time.Time { return time.Date(2026, 11, 5, hh, mm, 0, 0, time.UTC) }
	posts := []board.HeavyPost{
		{Who: "A", Text: "waiting for the Orchestrator", At: day(15, 0)}, // before the cut, same day
		{Who: "B", Text: "waiting for the Orchestrator", At: day(17, 0)}, // after it
		{Who: "B", Text: "need the next isolated perf slot", At: day(18, 0)},
	}
	runs := []board.HeavyRun{{Who: "A", Machine: "Mac", Start: day(14, 0), End: day(18, 0)}, {Who: "B", Machine: "Mac", Start: day(15, 0), End: day(17, 0)}}
	now := day(20, 0)
	since := time.Date(2026, 11, 4, 0, 0, 0, 0, time.UTC)
	teams := []heavyTeam{{m: board.HeavyRules{Enabled: true, SlotPhrases: []string{"waiting for the orchestrator", "need the next isolated"}}.Matcher(), posts: posts}}
	out := h.beforeAfter(runs, teams, nil, true, since, now)
	b, s := out["before"].(rqSpan), out["since"].(rqSpan)
	assert.InDelta(t, 1.0, b.SlotPostsPerDay*b.Days, 0.1, "one slot post before the cut (rates are rounded)")
	assert.InDelta(t, 2.0, s.SlotPostsPerDay*s.Days, 0.1, "two after it")
	assert.Equal(t, 60, b.OverlapMin, "the overlap 15:00-16:00 is before (a total, whatever the rate)")
	assert.Equal(t, 60, s.OverlapMin)
	assert.Equal(t, 2, s.SlotPosts)
	assert.InDelta(t, 60.0, b.OverlapMinPerDay*b.Days, 2, "the overlap 15:00-16:00 is before")
	assert.InDelta(t, 60.0, s.OverlapMinPerDay*s.Days, 2, "16:00-17:00 is since")

	// a range that begins after the go-live has no before side at all, and since starts at the range
	later := time.Date(2026, 11, 5, 17, 0, 0, 0, time.UTC)
	out = h.beforeAfter(runs, teams, nil, true, later, now)
	b, s = out["before"].(rqSpan), out["since"].(rqSpan)
	assert.Equal(t, 0.0, b.Days, "nothing of the range is before the queue")
	assert.InDelta(t, 3.0/24, s.Days, 0.01, "since is only the range's own three hours")
	assert.Equal(t, 0.0, s.OverlapMinPerDay, "the overlap ended at 17:00, before this range began")
	_ = cut
}

func TestTheSinceWaitIsUnavailableNotZeroWhenTheQueueHasNoRecord(t *testing.T) {
	h := &ResourceQueueAnalyticsHandler{}
	now := time.Date(2026, 11, 6, 10, 0, 0, 0, time.UTC)
	out := h.beforeAfter(nil, nil, nil, false, time.Date(2026, 11, 4, 0, 0, 0, 0, time.UTC), now)
	s := out["since"].(rqSpan)
	assert.True(t, s.WaitUnavailable, "no record: the queue's own wait cannot be said")
	out = h.beforeAfter(nil, nil, nil, true, time.Date(2026, 11, 4, 0, 0, 0, 0, time.UTC), now)
	assert.False(t, out["since"].(rqSpan).WaitUnavailable)
}
