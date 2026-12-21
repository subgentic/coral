package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28321: within the same task priority, work for the open ("next") release goes ahead of work for a later release, then first come first served.
func releaseQueue(t *testing.T) (*Queue, *clock) {
	t.Helper()
	c := &clock{t: time.Date(2026, 12, 21, 8, 0, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "go-pool", Slots: 1}))
	h, err := q.Claim("go-pool", Claimant{Agent: "Holder"})
	require.NoError(t, err)
	require.True(t, h.Granted)
	return q, c
}

func waitFor(t *testing.T, q *Queue, agent string, prio int, release string) Result {
	t.Helper()
	r, err := q.Claim("go-pool", Claimant{Agent: agent, Task: 1, Project: "b", Priority: prio, Release: release})
	require.NoError(t, err)
	require.False(t, r.Granted)
	return r
}

func lineOf(t *testing.T, q *Queue) []string {
	t.Helper()
	st, err := q.Status("go-pool")
	require.NoError(t, err)
	return names(st.Queue)
}

func TestNextReleaseWaiterGoesAheadOfALaterReleaseAtEqualPriority(t *testing.T) {
	q, c := releaseQueue(t)
	waitFor(t, q, "Later", 10, "v2.3.0") // first in time
	c.add(time.Second)
	waitFor(t, q, "Next", 10, "next")
	assert.Equal(t, []string{"Next", "Later"}, lineOf(t, q))

	// The slot goes to the open release's work.
	holder, err := q.Status("go-pool")
	require.NoError(t, err)
	require.NoError(t, q.Release("go-pool", "Holder"))
	_ = holder
	st, err := q.Status("go-pool")
	require.NoError(t, err)
	require.NotEmpty(t, st.Holders)
	assert.Equal(t, "Next", st.Holders[0].Agent)
}

func TestReleaseNeverBeatsAHigherTaskPriority(t *testing.T) {
	q, c := releaseQueue(t)
	waitFor(t, q, "HighLater", 20, "v2.3.0")
	c.add(time.Second)
	waitFor(t, q, "MediumNext", 10, "next")
	assert.Equal(t, []string{"HighLater", "MediumNext"}, lineOf(t, q))
}

func TestWorkWithNoReleaseKeepsItsPlace(t *testing.T) {
	q, c := releaseQueue(t)
	waitFor(t, q, "None", 10, "")
	c.add(time.Second)
	waitFor(t, q, "Later", 10, "v2.3.0")
	c.add(time.Second)
	waitFor(t, q, "Next", 10, "next")
	assert.Equal(t, []string{"Next", "None", "Later"}, lineOf(t, q), "no release and a later release both keep first come first served; only the open release goes ahead")
}

func TestAManualMoveBeatsTheReleaseRank(t *testing.T) {
	q, c := releaseQueue(t)
	later := waitFor(t, q, "Later", 10, "v2.3.0")
	c.add(time.Second)
	waitFor(t, q, "Next", 10, "next")
	require.Equal(t, []string{"Next", "Later"}, lineOf(t, q))
	require.NoError(t, q.Move(later.Entry.ID, "first"))
	assert.Equal(t, []string{"Later", "Next"}, lineOf(t, q), "the Orchestrator's move stands")
}

func TestAskingAgainRefreshesTheRelease(t *testing.T) {
	q, c := releaseQueue(t)
	waitFor(t, q, "A", 10, "v2.3.0")
	c.add(time.Second)
	waitFor(t, q, "B", 10, "v2.3.0")
	c.add(time.Second)
	waitFor(t, q, "A", 10, "next") // its task was moved into the open release
	assert.Equal(t, []string{"A", "B"}, lineOf(t, q))
	c.add(time.Second)
	waitFor(t, q, "B", 10, "next")
	assert.Equal(t, []string{"A", "B"}, lineOf(t, q))
}
