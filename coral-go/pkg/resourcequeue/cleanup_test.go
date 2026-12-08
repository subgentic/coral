package resourcequeue

import (
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type cleanups struct {
	mu   sync.Mutex
	jobs []CleanupJob
	evs  []Event
}

func (c *cleanups) on(j CleanupJob) { c.mu.Lock(); c.jobs = append(c.jobs, j); c.mu.Unlock() }
func (c *cleanups) ev(e Event)      { c.mu.Lock(); c.evs = append(c.evs, e); c.mu.Unlock() }
func (c *cleanups) take() []CleanupJob {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.jobs
	c.jobs = nil
	return out
}

func withCleanup(t *testing.T) (*Queue, *clock, *cleanups) {
	t.Helper()
	cl := &cleanups{}
	q, c := fixture(t, Config{OnCleanup: cl.on, OnEvent: cl.ev})
	r := testServers()
	r.Slots, r.Cleanup = 2, "rm -rf {folder}"
	require.NoError(t, q.Define(r))
	return q, c, cl
}

func TestASlotGoingBackIsClosedUntilItsCleanupIsDone(t *testing.T) {
	q, _, cl := withCleanup(t)
	claim(t, q, "test-servers", "a1", 0)
	claim(t, q, "test-servers", "a2", 0)
	w := claim(t, q, "test-servers", "a3", 0)
	require.False(t, w.Granted)
	require.NoError(t, q.Release("test-servers", "a1"))
	jobs := cl.take()
	require.Len(t, jobs, 1)
	assert.Equal(t, 1, jobs[0].Slot)
	assert.Equal(t, "rm -rf /tmp/ts-1", CleanupText(jobs[0].Text, jobs[0].Values))
	st, _ := q.Status("test-servers")
	assert.Equal(t, []string{"a2"}, names(st.Holders), "the waiter is not granted while the folder is being cleaned")
	require.NoError(t, q.CleanupDone("test-servers", 1, ""))
	st, _ = q.Status("test-servers")
	assert.ElementsMatch(t, []string{"a2", "a3"}, names(st.Holders))
	for _, h := range st.Holders {
		if h.Agent == "a3" {
			assert.Equal(t, 1, h.Slot, "it gets the cleaned slot")
		}
	}
}

func TestAFailedCleanupKeepsTheSlotClosedAndSaysSo(t *testing.T) {
	q, _, cl := withCleanup(t)
	claim(t, q, "test-servers", "a1", 0)
	require.NoError(t, q.Release("test-servers", "a1"))
	cl.take()
	require.NoError(t, q.CleanupDone("test-servers", 1, "rm: /tmp/ts-1: Permission denied"))
	st, _ := q.Status("test-servers")
	require.Len(t, st.Resource.Dirty, 1)
	assert.True(t, st.Resource.Dirty[0].Failed)
	assert.Contains(t, st.Resource.Dirty[0].Why, "Permission denied")
	var failed bool
	cl.mu.Lock()
	for _, e := range cl.evs {
		failed = failed || (e.Kind == "cleanup failed" && e.Agent == "a1")
	}
	cl.mu.Unlock()
	assert.True(t, failed, "the holder's team is told through the event")
	claim(t, q, "test-servers", "b1", 0)
	r := claim(t, q, "test-servers", "b2", 0)
	assert.False(t, r.Granted, "only one slot is open: the other is closed")
	assert.Len(t, q.RetryCleanups("test-servers"), 1, "a retry has the failed slot to clean")
	assert.Len(t, q.RetryCleanups("test-servers"), 0, "and a second retry while that one runs has nothing to start")
}

func TestAKickAndALeaseThatRanOutCleanToo(t *testing.T) {
	q, c, cl := withCleanup(t)
	h := claim(t, q, "test-servers", "a1", 0)
	claim(t, q, "test-servers", "a2", 0)
	require.NoError(t, q.Cancel(h.Entry.ID))
	require.Len(t, cl.take(), 1, "a kick")
	require.NoError(t, q.CleanupDone("test-servers", 1, ""))
	c.add(2 * time.Hour)
	_, err := q.Reap()
	require.NoError(t, err)
	jobs := cl.take()
	require.Len(t, jobs, 1, "a lease that ran out")
	assert.Equal(t, 2, jobs[0].Slot)
}

func TestNoCleanupMeansTodaysBehaviour(t *testing.T) {
	cl := &cleanups{}
	q, _ := fixture(t, Config{OnCleanup: cl.on})
	claim(t, q, "mac", "a", 0)
	w := claim(t, q, "mac", "b", 0)
	require.NoError(t, q.Release("mac", "a"))
	assert.Empty(t, cl.take())
	st, _ := q.Status("mac")
	assert.Equal(t, []string{"b"}, names(st.Holders))
	_ = w
}

func TestAPoolMemberCleansItsOwnSlot(t *testing.T) {
	cl := &cleanups{}
	q, _ := fixture(t, Config{OnCleanup: cl.on})
	r := testServers()
	r.Key, r.Slots, r.Cleanup = "box", 1, "rm -rf {folder}"
	require.NoError(t, q.Define(r))
	require.NoError(t, q.Define(Resource{Key: "heavy", Members: []string{"box"}}))
	claim(t, q, "heavy", "a1", 0)
	require.NoError(t, q.Release("heavy", "a1"))
	jobs := cl.take()
	require.Len(t, jobs, 1)
	assert.Equal(t, "box", jobs[0].Box)
}

func TestACleanupMustBePlainTextAndAPoolHasNone(t *testing.T) {
	q, _ := fixture(t, Config{})
	assert.ErrorIs(t, q.Define(Resource{Key: "x", Slots: 1, Cleanup: "rm\x00"}), ErrBadCleanup)
	require.NoError(t, q.Define(Resource{Key: "x", Slots: 1}))
	assert.ErrorIs(t, q.Define(Resource{Key: "p", Members: []string{"x"}, Cleanup: "rm -rf /tmp/x"}), ErrBadCleanup)
}

func TestARedefineKeepsTheCleanupAndNeverOpensADirtySlot(t *testing.T) {
	q, _, cl := withCleanup(t)
	claim(t, q, "test-servers", "a1", 0)
	require.NoError(t, q.Release("test-servers", "a1"))
	cl.take()
	r := testServers()
	r.Slots = 2
	require.NoError(t, q.Define(r)) // leaves the cleanup out
	st, _ := q.Status("test-servers")
	assert.Equal(t, "rm -rf {folder}", st.Resource.Cleanup)
	assert.Len(t, st.Resource.Dirty, 1)
	r.Cleanup = CleanupNone
	require.NoError(t, q.Define(r))
	st, _ = q.Status("test-servers")
	assert.Empty(t, st.Resource.Cleanup)
	assert.Len(t, st.Resource.Dirty, 1, "the unfinished slot stays closed until its cleanup is done")
}

func TestAProposalRunsNothingUntilTheExactTextIsApproved(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(testServers()))
	require.NoError(t, q.ProposeCleanup("test-servers", "rm -rf {folder}"))
	st, _ := q.Status("test-servers")
	assert.Empty(t, st.Resource.Cleanup)
	assert.Equal(t, "rm -rf {folder}", st.Resource.CleanupProposed)
	assert.ErrorIs(t, q.ApproveCleanup("test-servers", "rm -rf /"), ErrNoProposal, "other text is not approved")
	require.NoError(t, q.ProposeCleanup("test-servers", "rm -rf {folder}/data")) // changed: pending again
	assert.ErrorIs(t, q.ApproveCleanup("test-servers", "rm -rf {folder}"), ErrNoProposal)
	require.NoError(t, q.ApproveCleanup("test-servers", "rm -rf {folder}/data"))
	st, _ = q.Status("test-servers")
	assert.Equal(t, "rm -rf {folder}/data", st.Resource.Cleanup)
	assert.Empty(t, st.Resource.CleanupProposed)
	require.NoError(t, q.ProposeCleanup("test-servers", "echo hi"))
	require.NoError(t, q.DenyCleanup("test-servers"))
	assert.ErrorIs(t, q.DenyCleanup("test-servers"), ErrNoProposal)
}
