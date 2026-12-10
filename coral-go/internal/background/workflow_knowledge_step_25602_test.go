package background

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #25602: a team's daily distilling is a workflow with one "knowledge" step: the server distills the team (no agent, no shell), the step's output is the result, a failed distilling fails the step, and a step with
// no body, a bad team or a team's proposed workflow does not run.
func runKnowledgeWorkflow(t *testing.T, fn func(ctx context.Context, team string) AutoResult, team string) (status string, out string) {
	t.Helper()
	db := setupTestDB(t)
	wfStore := store.NewWorkflowStore(db)
	rt := newWfMockRuntime()
	runner := NewWorkflowRunner(wfStore, &AgentLauncher{runtime: rt}, rt, nil, nil, t.TempDir(), "localhost", 8420)
	if fn != nil {
		runner.SetKnowledgeRunFn(fn)
	}
	stepsJSON, _ := json.Marshal([]StepDef{{Name: "distill", Type: "knowledge", Team: team}})
	wf := createTestWorkflow(t, wfStore, t.TempDir(), string(stepsJSON))
	run, err := runner.TriggerWorkflow(context.Background(), wf, "api", nil)
	require.NoError(t, err)
	assert.Eventually(t, func() bool {
		r, _ := wfStore.GetWorkflowRunDirect(context.Background(), run.ID)
		return r != nil && (r.Status == "completed" || r.Status == "failed")
	}, 10*time.Second, 50*time.Millisecond)
	r, _ := wfStore.GetWorkflowRunDirect(context.Background(), run.ID)
	var results []StepResult
	_ = json.Unmarshal([]byte(r.StepResults), &results)
	require.Len(t, results, 1)
	return r.Status, results[0].OutputTail
}

func TestAKnowledgeStepDistillsTheTeamInTheServer(t *testing.T) {
	var got string
	status, out := runKnowledgeWorkflow(t, func(_ context.Context, team string) AutoResult {
		got = team
		return AutoResult{State: "completed", Reason: "distilled: nothing new"}
	}, "alpha")
	assert.Equal(t, "completed", status)
	assert.Equal(t, "alpha", got)
	assert.Equal(t, "distilled: nothing new", out)
}

func TestAKnowledgeStepFailsWithTheDistillingsOwnWords(t *testing.T) {
	status, out := runKnowledgeWorkflow(t, func(context.Context, string) AutoResult {
		return AutoResult{State: "failed", Reason: "the team was not found", Code: AutoCodeNoTeam}
	}, "alpha")
	assert.Equal(t, "failed", status)
	assert.Equal(t, "the team was not found", out)
}

func TestAKnowledgeStepWithoutABodyOrWithABadTeamDoesNotRun(t *testing.T) {
	status, out := runKnowledgeWorkflow(t, nil, "alpha")
	assert.Equal(t, "failed", status)
	assert.Equal(t, "distilling is unavailable", out)
	called := false
	status, _ = runKnowledgeWorkflow(t, func(context.Context, string) AutoResult { called = true; return AutoResult{State: "completed"} }, "../etc")
	assert.Equal(t, "failed", status)
	assert.False(t, called, "a team name that is not one never reaches the distilling")
}
