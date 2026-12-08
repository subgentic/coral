package resources

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #24838: a slot whose cleanup was running when Coral stopped stays closed, and the line runs again when Coral starts; a good run opens it.
func TestACleanupInTheMiddleOfARestartRunsAgainAndOpensTheSlot(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	hang := make(chan struct{})
	m, err := Open(Options{Path: path, AgeStep: -1, Cleanup: func(ctx context.Context, j resourcequeue.CleanupJob) error { <-hang; return nil }})
	require.NoError(t, err)
	defer func() { // let the first manager's cleanup end and write its state before the folder goes
		close(hang)
		require.Eventually(t, func() bool {
			st, _ := m.Queue().Status("ts")
			return len(st.Resource.Dirty) == 0
		}, 5*time.Second, 5*time.Millisecond)
	}()
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "ts", Slots: 1, Cleanup: "rm -rf {folder}", Handouts: []resourcequeue.Handout{{Name: "folder", Kind: resourcequeue.HandoutTemplate, Template: "/tmp/ts-{slot}"}}}))
	_, err = m.Claim(t.Context(), "ts", "a1", "")
	require.NoError(t, err)
	require.NoError(t, m.Queue().Release("ts", "a1"))

	var mu sync.Mutex
	var lines []string
	again, err := Open(Options{Path: path, AgeStep: -1, Cleanup: func(ctx context.Context, j resourcequeue.CleanupJob) error {
		mu.Lock()
		lines = append(lines, resourcequeue.CleanupText(j.Text, j.Values))
		mu.Unlock()
		return nil
	}})
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		st, _ := again.Queue().Status("ts")
		return len(st.Resource.Dirty) == 0
	}, 3*time.Second, 10*time.Millisecond)
	mu.Lock()
	assert.Equal(t, []string{"rm -rf /tmp/ts-1"}, lines)
	mu.Unlock()
	r, err := again.Claim(t.Context(), "ts", "a2", "")
	require.NoError(t, err)
	assert.True(t, r.Granted, "the cleaned slot is handed out again")
}

func TestARealCleanupLineRunsWithItsHandoutsAndATimeoutCountsAsFailed(t *testing.T) {
	dir := t.TempDir()
	j := resourcequeue.CleanupJob{Box: "ts", Slot: 1, Text: "echo $CORAL_HANDOUT_FOLDER > " + filepath.Join(dir, "out") + " && test {folder} = " + filepath.Join(dir, "x"),
		Values: []resourcequeue.HandoutValue{{Name: "folder", Kind: resourcequeue.HandoutTemplate, Value: filepath.Join(dir, "x")}}}
	require.NoError(t, RunCleanup(t.Context(), j))
	j.Text = "exit 3"
	err := RunCleanup(t.Context(), j)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "exit status 3")
	old := CleanupTimeout
	CleanupTimeout = 200 * time.Millisecond
	defer func() { CleanupTimeout = old }()
	j.Text = "sleep 5"
	err = RunCleanup(t.Context(), j)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "ran past")
}

// Task #24838 (Security): a retry starts only the slots whose cleanup failed. One that is running is left alone, or a second copy of the line would delete the next holder's folder.
func TestCleanStartsOnlyAFailedSlotAndNeverASecondCopyOfARunningOne(t *testing.T) {
	var mu sync.Mutex
	runs := 0
	release := make(chan struct{})
	m, err := Open(Options{Path: filepath.Join(t.TempDir(), "state.json"), AgeStep: -1, Cleanup: func(ctx context.Context, j resourcequeue.CleanupJob) error {
		mu.Lock()
		runs++
		n := runs
		mu.Unlock()
		if n == 1 {
			return assert.AnError
		}
		<-release
		return nil
	}})
	require.NoError(t, err)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "ts", Slots: 1, Cleanup: "rm -rf /tmp/x"}))
	_, err = m.Claim(t.Context(), "ts", "a1", "")
	require.NoError(t, err)
	require.NoError(t, m.Queue().Release("ts", "a1"))
	require.Eventually(t, func() bool {
		st, _ := m.Queue().Status("ts")
		return len(st.Resource.Dirty) == 1 && st.Resource.Dirty[0].Failed
	}, 3*time.Second, 5*time.Millisecond)

	assert.Equal(t, 1, m.Clean("ts"), "the failed slot starts again")
	assert.Equal(t, 0, m.Clean("ts"), "a second Clean while it runs starts nothing")
	assert.Equal(t, 0, m.Clean(""), "so does one for every resource")
	close(release)
	require.Eventually(t, func() bool {
		st, _ := m.Queue().Status("ts")
		return len(st.Resource.Dirty) == 0
	}, 3*time.Second, 5*time.Millisecond)
	mu.Lock()
	assert.Equal(t, 2, runs, "one failed run and exactly one retry")
	mu.Unlock()
}

// Task #24983: a cleanup that panics (recovered by safego) ends as a failed cleanup: the slot is not left running, and its holder's team is told.
func TestACleanupThatPanicsIsAFailedCleanupNotARunningOne(t *testing.T) {
	told := make(chan string, 1)
	m, err := Open(Options{Path: filepath.Join(t.TempDir(), "state.json"), AgeStep: -1,
		Tell:    func(agent, text string) { told <- text },
		Cleanup: func(ctx context.Context, j resourcequeue.CleanupJob) error { panic("cleanup blew up") }})
	require.NoError(t, err)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "ts", Slots: 1, Cleanup: "rm -rf {folder}", Handouts: []resourcequeue.Handout{{Name: "folder", Kind: resourcequeue.HandoutTemplate, Template: "/tmp/ts-{slot}"}}}))
	_, err = m.Claim(t.Context(), "ts", "a1", "")
	require.NoError(t, err)
	require.NoError(t, m.Queue().Release("ts", "a1"))
	select {
	case text := <-told:
		assert.Contains(t, text, "failed")
	case <-time.After(3 * time.Second):
		t.Fatal("the holder's team was never told the cleanup failed")
	}
	// the team is told before the slot is closed as failed and the state saved: end the test only after that, or the state file's write races the removal of its folder (task #25085)
	require.Eventually(t, func() bool {
		st, _ := m.Queue().Status("ts")
		return len(st.Resource.Dirty) == 1 && st.Resource.Dirty[0].Failed
	}, 3*time.Second, 5*time.Millisecond, "the slot was left running, not closed as failed")
}
