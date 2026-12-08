package board

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25146 (design #25133 section 7): the task.body, task.acceptance and task.worktree checks of a workflow: step.

func (rt ruleTeam) create(t *testing.T, body string) (*Task, error) {
	g := rt.goal
	return rt.s.CreateTaskWithOpts(t.Context(), "team", "the work", body, "high", "lead", &CreateTaskOpts{GoalID: &g}, "Dev")
}

func TestARequiredBodyOrAcceptanceRefusesTheNewTaskWithTheDesignsWords(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", Needs: []NeedRule{
		{Field: "task.body", Check: "min_chars: 20", On: "task.create"},
		{Field: "task.acceptance", Check: "present", On: "task.create"}}})
	_, err := rt.create(t, "")
	require.Error(t, err)
	var ge *GoalError
	require.ErrorAs(t, err, &ge)
	assert.Equal(t, "needs_failed", ge.Code)
	assert.Contains(t, err.Error(), "needs_failed: task.body must be min_chars: 20")
	assert.Contains(t, err.Error(), "needs_failed: task.acceptance must be present")
	tasks, lerr := rt.s.ListTasks(t.Context(), "team")
	require.NoError(t, lerr)
	assert.Empty(t, tasks, "a refused task is not stored")

	_, err = rt.create(t, "Export the list as CSV with a header row.\n\nAcceptance:\n- the file opens in a spreadsheet")
	require.NoError(t, err)
	_, err = rt.create(t, "Export the list as CSV with a header row.\n- [ ] the file opens")
	require.NoError(t, err, "a checklist line is an acceptance")
	_, err = rt.create(t, "a long enough body but no criteria at all")
	require.ErrorContains(t, err, "task.acceptance must be present")
}

func TestANonEmptyBodyCheckAcceptsAnyText(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", Needs: []NeedRule{{Field: "task.body", Check: "non_empty", On: "task.create"}}})
	_, err := rt.create(t, "   ")
	require.ErrorContains(t, err, "needs_failed: task.body must be non_empty")
	_, err = rt.create(t, "x")
	require.NoError(t, err)
}

func TestAWarnBodyCheckMakesTheTaskAndRecordsTheMiss(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "warn", Needs: []NeedRule{{Field: "task.body", Check: "non_empty", On: "task.create"}}})
	task, err := rt.create(t, "")
	require.NoError(t, err, "warn never refuses")
	ws, err := rt.s.TaskRuleWarnings(t.Context(), "team", task.ID)
	require.NoError(t, err)
	require.Len(t, ws, 1)
	assert.Equal(t, "task.body", ws[0].Rule)
	assert.Equal(t, "open", ws[0].State)
	assert.Contains(t, ws[0].Missing, "needs_failed: task.body must be non_empty")
}

func TestARuleAtOffAndATaskOutsideTheGoalAreNeverChecked(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "off", Needs: []NeedRule{{Field: "task.body", Check: "non_empty", On: "task.create"}}})
	_, err := rt.create(t, "")
	require.NoError(t, err)
	rt = newRuleTeam(t, &PlaybookRules{Level: "require", Needs: []NeedRule{{Field: "task.body", Check: "non_empty", On: "task.create"}}})
	_, err = rt.s.CreateTask(t.Context(), "team", "no goal", "", "high", "lead", "Dev")
	require.NoError(t, err, "a task of no goal is not the playbook's")
}

func TestTheWorktreeCheckRefusesASubmitUntilAWorktreeIsRecordedForTheTask(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", Needs: []NeedRule{{Field: "task.worktree", Check: "recorded", On: "task.submit_review"}}})
	id := rt.started(t)
	err := rt.submit(id, nil, "")
	var rr *RuleRequiredError
	require.ErrorAs(t, err, &rr)
	assert.Contains(t, err.Error(), "needs_failed: task.worktree must be recorded")
	assert.Contains(t, err.Error(), "--worktree")
	task, gerr := rt.s.GetTask(t.Context(), "team", id)
	require.NoError(t, gerr)
	assert.Equal(t, "in_progress", task.Status)

	require.NoError(t, rt.s.RecordTaskWorktree(t.Context(), "team", id, "task-1"))
	require.NoError(t, rt.submit(id, nil, ""))
}

func TestTheOperatorCanWaiveAFieldCheckAndTheTaskShowsIt(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", Needs: []NeedRule{{Field: "task.worktree", Check: "recorded", On: "task.submit_review"}}})
	id := rt.started(t)
	require.Error(t, rt.submit(id, nil, ""))
	task, err := rt.s.GetTask(t.Context(), "team", id)
	require.NoError(t, err)
	require.Len(t, task.Rules, 1)
	assert.Equal(t, "task.worktree", task.Rules[0].Rule)
	assert.Equal(t, "missing", task.Rules[0].State)
	assert.Contains(t, task.Rules[0].Next, "--worktree")
	_, err = rt.s.WaiveRule(t.Context(), "team", id, "task.worktree", "no repo for this one", "Operator")
	require.NoError(t, err)
	require.NoError(t, rt.submit(id, nil, ""))
}
