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
	defer close(hang)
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
