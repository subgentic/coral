package playbook

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const editFile = wfHead + `workflow:
  level: require
  steps:
    - { on: task.create, needs: { task.goal: set } }
    - { on: task.complete, task.approvals: { count: 1 } }
`

// #25149 (design #25133 section 7): workflow_open says who may edit the steps; the default is open in Coral's own folder and locked for a repository's file.
func TestWorkflowOpenDefaultsByWhereTheFileLives(t *testing.T) {
	p, err := Parse("wf", []byte(editFile))
	require.NoError(t, err)
	assert.True(t, p.IsWorkflowOpen(), "a file in Coral's own folder is open by default")
	p.Dir = "/repo"
	assert.False(t, p.IsWorkflowOpen(), "a repository's file is locked by default")

	open, err := Parse("wf", []byte(editFile+"workflow_open: true\n"))
	require.NoError(t, err)
	open.Dir = "/repo"
	assert.True(t, open.IsWorkflowOpen(), "the file can open itself")
	locked, err := Parse("wf", []byte(editFile+"workflow_open: false\n"))
	require.NoError(t, err)
	assert.False(t, locked.IsWorkflowOpen(), "or lock itself")

	tk, err := Parse("wf", []byte(wfHead+"tasks: { level: warn, move: { review: { reviewers: 1 } } }\n"))
	require.NoError(t, err)
	assert.False(t, tk.IsWorkflowOpen(), "a tasks: playbook has no steps to edit")
	_, err = Parse("wf", []byte(wfHead+"tasks: { level: warn }\nworkflow_open: true\n"))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "workflow_open is for a playbook with a workflow")
}

func TestAddingAndRemovingAStepChangesTheRulesAndKeepsTheRest(t *testing.T) {
	p, err := Parse("wf", []byte(editFile))
	require.NoError(t, err)
	require.NotEmpty(t, p.WorkflowText)

	text, rules, _, err := EditWorkflow(p.WorkflowText, "add", "{ on: task.complete, ask: operator.approve }", 0)
	require.NoError(t, err)
	require.NotNil(t, rules.AskOperator, "the new step is enforced")
	assert.Equal(t, 1, rules.Reviewers, "the other steps are as they were")
	wf, _, _, err := ParseWorkflowText(text)
	require.NoError(t, err)
	require.Len(t, wf.Steps, 3)
	assert.Equal(t, "operator.approve", wf.Steps[2].Ask)
	assert.Equal(t, LevelRequire, wf.Level, "the workflow's own level is never edited")

	text, rules, _, err = EditWorkflow(text, "add", "{ on: task.submit_review, needs: { task.evidence.pull_request: link } }", 1)
	require.NoError(t, err)
	wf, _, _, _ = ParseWorkflowText(text)
	require.Len(t, wf.Steps, 4)
	assert.Equal(t, "task.submit_review", wf.Steps[0].On, "at 1 it goes first")
	assert.Equal(t, []string{"pull_request"}, rules.Evidence)

	text, rules, _, err = EditWorkflow(text, "remove", "", 4)
	require.NoError(t, err)
	assert.Nil(t, rules.AskOperator, "the removed step is gone")
	wf, _, _, _ = ParseWorkflowText(text)
	require.Len(t, wf.Steps, 3)
}

func TestAnEditThatBreaksTheWorkflowIsRefusedAndChangesNothing(t *testing.T) {
	p, err := Parse("wf", []byte(editFile))
	require.NoError(t, err)
	for name, c := range map[string]struct {
		op, step string
		at       int
		want     string
	}{
		"not a mapping":      {"add", "just words", 0, "one YAML mapping"},
		"no event":           {"add", "{ needs: { task.goal: set } }", 0, "needs on:"},
		"unknown field":      {"add", "{ on: task.complete, run: rm }", 0, `no field "run"`},
		"bad ask":            {"add", "{ on: task.complete, ask: anyone }", 0, "operator.approve"},
		"place too far":      {"add", "{ on: task.complete, ask: operator.approve }", 9, "outside the 2 steps"},
		"remove none":        {"remove", "", 5, "there is no step 5"},
		"unknown change":     {"swap", "", 1, "unknown step change"},
		"personal tasks too": {"add", "{ on: task.complete, applies_to: { task.scope: personal }, ask: operator.approve }", 0, "applies_to"},
	} {
		_, _, _, err := EditWorkflow(p.WorkflowText, c.op, c.step, c.at)
		require.Error(t, err, name)
		assert.Contains(t, err.Error(), c.want, name)
	}
	text := p.WorkflowText
	for i := 0; i < MaxWorkflowSteps-2; i++ {
		var err error
		text, _, _, err = EditWorkflow(text, "add", "{ on: task.complete, ask: operator.approve }", 0)
		require.NoError(t, err)
	}
	_, _, _, err = EditWorkflow(text, "add", "{ on: task.complete, ask: operator.approve }", 0)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "at most")
	only, _, _, err := EditWorkflow(p.WorkflowText, "remove", "", 1)
	require.NoError(t, err)
	_, _, _, err = EditWorkflow(only, "remove", "", 1)
	require.Error(t, err, "the last step cannot be removed: a workflow with no steps is not a workflow")
	assert.True(t, strings.Contains(err.Error(), "empty"), err.Error())
}
