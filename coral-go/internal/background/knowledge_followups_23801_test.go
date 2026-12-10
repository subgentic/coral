package background

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #23801 (Security's follow-ups on #23785): one run per team per night with room for every awake team, stalest first, a skipped team said as skipped; a revert sticks; seven versions are kept.

func TestEveryTeamGetsItsNightBeyondTheOldFiveAndTheStalestGoesFirst(t *testing.T) {
	require.GreaterOrEqual(t, AutoKnowledgeDailyCap, 50, "room for every awake team")
	dir := t.TempDir()
	now := time.Date(2026, 12, 2, 3, 30, 0, 0, time.UTC)
	for i := 0; i < 12; i++ {
		assert.Equal(t, dayOK, takeDailyRun(dir, now, fmt.Sprintf("team-%d", i)), "team %d", i)
	}
	assert.Equal(t, dayTeamDone, takeDailyRun(dir, now, "team-3"), "one run per team per night")

	// two teams wait for the lock; the one distilled longest ago gets it first
	waitersMu.Lock()
	waiters["fresh"], waiters["stale"], waiters["never"] = "2026-12-01T03:40:00Z", "2026-11-20T03:40:00Z", ""
	waitersMu.Unlock()
	defer func() {
		waitersMu.Lock()
		delete(waiters, "fresh")
		delete(waiters, "stale")
		delete(waiters, "never")
		waitersMu.Unlock()
	}()
	assert.True(t, stalest("never"))
	assert.False(t, stalest("stale"))
	assert.False(t, stalest("fresh"))
}

func TestAWaitingRunOrderIsStalestFirstThroughTheRealLock(t *testing.T) {
	var order []string
	var mu sync.Mutex
	var wg sync.WaitGroup
	autoRunMu.Lock()
	teams := map[string]string{"t-new": "2026-12-01T03:40:00Z", "t-old": "2026-11-01T03:40:00Z", "t-never": ""}
	for name, last := range teams {
		d := t.TempDir()
		require.NoError(t, writeAutoState(d, name, AutoState{LastRunAt: last}))
		a := &AutoKnowledge{CoralDir: d, LockWait: 10 * time.Second}
		wg.Add(1)
		go func(name string) {
			defer wg.Done()
			if a.lockRun(t.Context(), name) {
				mu.Lock()
				order = append(order, name)
				mu.Unlock()
				time.Sleep(50 * time.Millisecond)
				autoRunMu.Unlock()
			}
		}(name)
	}
	time.Sleep(600 * time.Millisecond) // all three are waiting
	autoRunMu.Unlock()
	wg.Wait()
	assert.Equal(t, []string{"t-never", "t-old", "t-new"}, order)
}

func TestARevertTurnsTheTeamsAutoApplyOffWithItsReasonAndTheNextNightDoesNotApply(t *testing.T) {
	f := newAutoTeam(t, "rev1")
	require.NoError(t, SetAutoApply(f.dir, "rev1", true)) // a team that turned applying by itself on
	_, err := WriteKnowledgeFile(f.dir, "rev1", "Lead", "the person's own text")
	require.NoError(t, err)
	a := nightlyFor(f, &fakeModel{}, "rev1")
	require.Contains(t, a.Run(f.ctx, "rev1").Reason, "applied")
	assert.Equal(t, "", AutoApplyOffReason(f.dir, "rev1"))
	id := PreviousID(f.dir, "rev1")
	require.NoError(t, RevertShownUpdate(f.dir, "rev1", id))
	assert.Equal(t, "the person's own text", liveFile(f, "lead.md"))
	assert.False(t, AutoApplyOn(f.dir, "rev1"), "the revert switched it off")
	assert.Equal(t, AutoApplyRevertedReason, AutoApplyOffReason(f.dir, "rev1"))

	resetAutoDay(t, f)
	f.transcript("aaaaaaaa-0001", "new work")
	res := a.Run(f.ctx, "rev1")
	assert.Contains(t, res.Reason, "a candidate is waiting", "the next night saves a candidate, it does not apply")
	assert.Equal(t, "the person's own text", liveFile(f, "lead.md"))

	require.NoError(t, SetAutoApply(f.dir, "rev1", true))
	assert.Equal(t, "", AutoApplyOffReason(f.dir, "rev1"), "turning it on clears the reason")
}

func TestTheLastSevenVersionsAreKeptSoARevertReachesThePersonsOwnText(t *testing.T) {
	f := newAutoTeam(t, "ver1")
	require.NoError(t, SetAutoApply(f.dir, "ver1", true))
	_, err := WriteKnowledgeFile(f.dir, "ver1", "Lead", "v0 the person's own text")
	require.NoError(t, err)
	apply := func(i int) {
		m := &fakeModel{okf: fmt.Sprintf("---\ntype: agent\n---\n# n\nversion %d", i)}
		resetAutoDay(t, f)
		f.transcript("aaaaaaaa-0001", fmt.Sprintf("work %d", i))
		require.Contains(t, nightlyFor(f, m, "ver1").Run(f.ctx, "ver1").Reason, "applied", "update %d", i)
	}
	for i := 1; i <= 8; i++ {
		apply(i)
		if !AutoApplyOn(f.dir, "ver1") {
			require.NoError(t, SetAutoApply(f.dir, "ver1", true))
		}
	}
	assert.Contains(t, liveFile(f, "lead.md"), "version 8")
	// seven versions are reachable: 7, 6, 5, 4, 3, 2, 1; the person's own v0 was the 8th back and is dropped
	for want := 7; want >= 1; want-- {
		require.NoError(t, RevertKnowledge(f.dir, "ver1"), "revert to version %d", want)
		assert.Contains(t, liveFile(f, "lead.md"), fmt.Sprintf("version %d", want))
	}
	assert.Error(t, RevertKnowledge(f.dir, "ver1"), "nothing older than seven versions")
	entries, _ := os.ReadDir(filepath.Join(f.dir, "agent_knowledge", "ver1", historyDirName))
	assert.Empty(t, entries)
}

func TestTheOwnTextIsReachableWhenFewerThanSevenUpdatesWereMade(t *testing.T) {
	f := newAutoTeam(t, "ver2")
	require.NoError(t, SetAutoApply(f.dir, "ver2", true))
	_, err := WriteKnowledgeFile(f.dir, "ver2", "Lead", "v0 the person's own text")
	require.NoError(t, err)
	for i := 1; i <= 3; i++ {
		resetAutoDay(t, f)
		f.transcript("aaaaaaaa-0001", fmt.Sprintf("work %d", i))
		require.Contains(t, nightlyFor(f, &fakeModel{okf: fmt.Sprintf("---\ntype: agent\n---\n# n\nversion %d", i)}, "ver2").Run(f.ctx, "ver2").Reason, "applied")
		require.NoError(t, SetAutoApply(f.dir, "ver2", true))
	}
	for i := 0; i < 3; i++ {
		require.NoError(t, RevertKnowledge(f.dir, "ver2"))
	}
	assert.Equal(t, "v0 the person's own text", liveFile(f, "lead.md"))
}
