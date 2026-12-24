package store

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #28931: a run left pending or running by an unclean stop is settled at startup: failed with the fixed words, finished, its open steps skipped. Runs that had ended are left as they were.
func TestSettleInterruptedRunsEndsWhatAStoppedCorallLeftRunning(t *testing.T) {
	db := openTestDB(t)
	ws := NewWorkflowStore(db)
	ctx := context.Background()
	wf, err := ws.CreateWorkflow(ctx, &Workflow{Name: "settle", StepsJSON: `[]`, RepoPath: t.TempDir(), MaxDurationS: 60, Enabled: 1})
	require.NoError(t, err)

	running, err := ws.CreateWorkflowRun(ctx, wf.ID, "api", nil)
	require.NoError(t, err)
	require.NoError(t, ws.SetRunStatus(ctx, running.ID, "running", nil))
	require.NoError(t, ws.UpdateStepResults(ctx, running.ID, 1, `[{"index":0,"name":"a","status":"completed"},{"index":1,"name":"b","status":"running"},{"index":2,"name":"c","status":"pending"}]`))
	pending, err := ws.CreateWorkflowRun(ctx, wf.ID, "api", nil)
	require.NoError(t, err)
	done, err := ws.CreateWorkflowRun(ctx, wf.ID, "api", nil)
	require.NoError(t, err)
	require.NoError(t, ws.SetRunStatus(ctx, done.ID, "completed", nil))

	active, err := ws.GetActiveRunsForWorkflow(ctx, wf.ID)
	require.NoError(t, err)
	require.Len(t, active, 2, "two runs look active before the settle")

	n, err := ws.SettleInterruptedRuns(ctx)
	require.NoError(t, err)
	assert.Equal(t, 2, n)

	active, err = ws.GetActiveRunsForWorkflow(ctx, wf.ID)
	require.NoError(t, err)
	assert.Empty(t, active, "nothing is left running: a new run of the workflow is no longer refused")
	for _, id := range []int64{running.ID, pending.ID} {
		r, err := ws.GetWorkflowRunDirect(ctx, id)
		require.NoError(t, err)
		assert.Equal(t, "failed", r.Status)
		require.NotNil(t, r.ErrorMsg)
		assert.Equal(t, InterruptedRunMessage, *r.ErrorMsg)
		assert.NotNil(t, r.FinishedAt)
	}
	r, err := ws.GetWorkflowRunDirect(ctx, running.ID)
	require.NoError(t, err)
	assert.JSONEq(t, `[{"index":0,"name":"a","status":"completed"},{"index":1,"name":"b","status":"skipped","finished_at":"`+jsonField(t, r.StepResults, 1, "finished_at")+`"},{"index":2,"name":"c","status":"skipped","finished_at":"`+jsonField(t, r.StepResults, 2, "finished_at")+`"}]`, r.StepResults, "the steps that had not finished are skipped; the one that had stays")
	d, err := ws.GetWorkflowRunDirect(ctx, done.ID)
	require.NoError(t, err)
	assert.Equal(t, "completed", d.Status, "an ended run is left alone")

	again, err := ws.SettleInterruptedRuns(ctx)
	require.NoError(t, err)
	assert.Equal(t, 0, again, "a second settle finds nothing")
}

// jsonField is the string field of the step at index i of a step_results array.
func jsonField(t *testing.T, raw string, i int, key string) string {
	t.Helper()
	var steps []map[string]any
	require.NoError(t, json.Unmarshal([]byte(raw), &steps))
	v, _ := steps[i][key].(string)
	return v
}
