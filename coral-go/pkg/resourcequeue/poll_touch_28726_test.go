package resourcequeue

import (
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #28726: "your waiting command ended" reached agents whose `heavy run` was still alive and polling. A poll that reaches the server late was judged by the silence BEFORE it, because the sweep that
// ends abandoned places ran ahead of the claim that records the ask.

type awayLog struct {
	mu    sync.Mutex
	kinds []string
}

func (a *awayLog) add(e Event) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.kinds = append(a.kinds, e.Kind+" "+e.Agent)
}

func (a *awayLog) has(s string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, k := range a.kinds {
		if k == s {
			return true
		}
	}
	return false
}

func waiter(t *testing.T, q *Queue) int64 {
	t.Helper()
	claim(t, q, "mac", "holder", 0)
	r, err := q.Claim("mac", Claimant{Agent: "polling", Polls: true})
	require.NoError(t, err)
	require.False(t, r.Granted)
	return r.Entry.ID
}

func TestALatePollIsCountedBeforeTheSweepLooksForSilentPlaces(t *testing.T) {
	var log awayLog
	q, c := fixture(t, Config{WaitStale: WaitStale, OnEvent: log.add})
	id := waiter(t, q)
	c.add(WaitStale - time.Second) // the last ask is nearly stale...
	c.add(5 * time.Second)         // ...and the next one reaches the server after the window
	require.True(t, q.TouchPoll("mac", "polling", id), "the place is there")
	_, err := q.Reap() // the handler's sweep, run for this very poll
	require.NoError(t, err)
	assert.False(t, log.has("away polling"), "a poll that is being answered is not an abandoned command")
	st, _ := q.Status("mac")
	assert.Equal(t, []string{"polling"}, names(st.Queue))
}

// The order the server had: sweep first. It is kept as the contrast: without the touch, the same late poll is judged silent and its owner is told its command ended.
func TestWithoutTheTouchTheSameLatePollIsTakenForAbandoned(t *testing.T) {
	var log awayLog
	q, c := fixture(t, Config{WaitStale: WaitStale, OnEvent: log.add})
	waiter(t, q)
	c.add(WaitStale + 5*time.Second)
	_, err := q.Reap()
	require.NoError(t, err)
	assert.True(t, log.has("away polling"))
}

func TestTouchPollSaysWhenThePlaceIsGone(t *testing.T) {
	q, _ := fixture(t, Config{WaitStale: WaitStale})
	id := waiter(t, q)
	assert.False(t, q.TouchPoll("mac", "polling", id+99), "another entry's id is not this place")
	assert.False(t, q.TouchPoll("mac", "nobody", id), "another agent's place is not this one's")
	assert.False(t, q.TouchPoll("nowhere", "polling", id))
	require.NoError(t, q.Release("mac", "polling"))
	assert.False(t, q.TouchPoll("mac", "polling", id), "a released place is gone: the wait ends, as before")
}

// A TouchPoll never brings back a place that is already being skipped: the claim does that, and says "returned".
func TestTouchPollDoesNotClearAnAwayPlace(t *testing.T) {
	q, c := fixture(t, Config{WaitStale: WaitStale})
	id := waiter(t, q)
	c.add(WaitStale + time.Second)
	_, err := q.Reap()
	require.NoError(t, err)
	require.True(t, q.TouchPoll("mac", "polling", id))
	st, _ := q.Status("mac")
	require.Len(t, st.Queue, 1)
	assert.False(t, st.Queue[0].Away.IsZero(), "still away until a claim returns it")
}

func TestASweepAfterALongGapDoesNotTakeTheWaitersForSilent(t *testing.T) {
	var log awayLog
	q, c := fixture(t, Config{WaitStale: WaitStale, OnEvent: log.add})
	waiter(t, q)
	_, err := q.Reap()
	require.NoError(t, err)
	c.add(10 * time.Minute) // the computer slept, or the server was stopped: nobody could ask
	_, err = q.Reap()
	require.NoError(t, err)
	assert.False(t, log.has("away polling"), "the gap was ours, not the waiter's")
	c.add(WaitStale + time.Second) // a window of real silence after that is still the end of a command
	_, err = q.Reap()
	require.NoError(t, err)
	assert.True(t, log.has("away polling"), "a waiter that stays silent is still skipped")
}

func TestARestartGivesTheWaitingCommandsAWholeWindow(t *testing.T) {
	p := &memPersist{}
	q, c := fixture(t, Config{Persist: p, WaitStale: WaitStale})
	waiter(t, q)
	c.add(5 * time.Minute) // the server was down; the entry's last ask is five minutes old on disk
	var log awayLog
	restored, err := New(Config{Persist: p, WaitStale: WaitStale, Now: c.now, OnEvent: log.add})
	require.NoError(t, err)
	_, err = restored.Reap()
	require.NoError(t, err)
	assert.False(t, log.has("away polling"), "its command had no chance to ask while the server was away")
	c.add(WaitStale + time.Second)
	_, err = restored.Reap()
	require.NoError(t, err)
	assert.True(t, log.has("away polling"))
}
