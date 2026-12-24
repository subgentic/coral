//go:build !windows

package background

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// #28931: killing a scheduled workflow run stops the workflow (its step's process is gone, its run ends killed) and the scheduled run stays killed, not failed "cancelled".
func TestKillingAScheduledWorkflowRunStopsTheWorkflowAndStaysKilled(t *testing.T) {
	db := setupTestDB(t)
	e := newExitEnv(t, "sess-wf-kill")
	wfStore := store.NewWorkflowStore(db)
	runner := NewWorkflowRunner(wfStore, nil, nil, nil, nil, t.TempDir(), "localhost", 8420)
	e.s.SetWorkflowRunner(runner, wfStore)
	pidFile := filepath.Join(t.TempDir(), "step.pid")
	wf := signInWorkflow(t, wfStore, []StepDef{{Name: "hang", Type: "shell", TimeoutS: 120, Command: "echo $$ > '" + pidFile + "'; exec sleep 600"}})

	done := make(chan struct{})
	go func() {
		defer close(done)
		e.s.triggerWorkflowForJob(e.runID, store.ScheduledJob{Name: "wf", JobType: "workflow", WorkflowID: &wf.ID}, store.TriggerCron)
	}()
	pid := readPID(t, pidFile)
	require.True(t, alive(pid))

	require.True(t, e.s.KillRun(context.Background(), e.runID), "the scheduled run was running and is killed")
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("the run's watcher did not return after the kill")
	}

	assert.Equal(t, "killed", e.run(t).Status, "a kill stays killed: the watcher does not write failed over it")
	runs, err := wfStore.ListRunsForWorkflow(context.Background(), wf.ID, 10, 0, nil)
	require.NoError(t, err)
	require.Len(t, runs, 1)
	require.Eventually(t, func() bool {
		r, err := wfStore.GetWorkflowRunDirect(context.Background(), runs[0].ID)
		return err == nil && r.Status == "killed"
	}, 10*time.Second, 50*time.Millisecond, "the workflow run itself ends killed")
	require.Eventually(t, func() bool { return !alive(pid) }, 10*time.Second, 50*time.Millisecond, "the step's process is gone")
}
