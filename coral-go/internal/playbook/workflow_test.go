package playbook

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const wfHead = "name: wf\nintake: { any: true }\nteam: { template: coding-team }\n"

// #25145 (design #25133 section 5a): workflow.steps parse, and what Coral enforces today (evidence, approvals count, goal) lands on the same Rules tasks: would give.
func TestAWorkflowMapsOntoTodaysRules(t *testing.T) {
	wf := wfHead + `workflow:
  level: require
  steps:
    - { on: task.create,   needs: { task.goal: set } }
    - { name: change, on: task.submit_review, needs: { task.evidence.pull_request: link, task.evidence.commit: sha } }
    - { on: task.complete, task.approvals: { count: 2 } }
`
	tk := wfHead + `tasks:
  level: require
  move:
    review: { reviewers: 2 }
    evidence: [pull_request, commit]
`
	a, err := Parse("wf", []byte(wf))
	require.NoError(t, err)
	b, err := Parse("wf", []byte(tk))
	require.NoError(t, err)
	assert.Equal(t, b.Rules, a.Rules, "the workflow spelling is the tasks: spelling")
	assert.Equal(t, 2, a.Rules.Reviewers)
	assert.Equal(t, []string{"pull_request", "commit"}, a.Rules.Evidence)
	assert.Equal(t, LevelRequire, a.Rules.EvidenceAt())
	assert.Empty(t, a.Notes, "everything in it is enforced today")
	require.NotNil(t, a.Workflow)
	require.Len(t, a.Workflow.Steps, 3)
	assert.Equal(t, "change", a.Workflow.Steps[1].Name)
	assert.Equal(t, "sha", a.Workflow.Steps[1].Needs["task.evidence.commit"])
	assert.Equal(t, 2, a.Workflow.Steps[2].Approvals.Count)
}

func TestAStepsOwnLevelSetsItsRule(t *testing.T) {
	p, err := Parse("wf", []byte(wfHead+`workflow:
  steps:
    - { on: task.submit_review, level: require, needs: { task.evidence.pull_request: link } }
    - { on: task.complete, level: off, task.approvals: { count: 1 } }
`))
	require.NoError(t, err)
	assert.Equal(t, LevelWarn, p.Workflow.Level, "the default level is warn")
	assert.Equal(t, LevelRequire, p.Rules.EvidenceKindAt("pull_request"))
	assert.Equal(t, LevelOff, p.Rules.ReviewersAt())
}

// What is not enforced yet is read, checked and noted; it enforces nothing.
func TestWorkflowPrimitivesNotEnforcedYetAreNotedAndEnforceNothing(t *testing.T) {
	p, err := Parse("wf", []byte(wfHead+`workflow:
  steps:
    - { on: task.create, needs: { task.body: { min_chars: 40 }, task.acceptance: present } }
    - { on: task.submit_review, level: require, needs: { task.worktree: recorded } }
    - { on: task.complete, task.approvals: { count: 1, from: [QA Engineer] }, by: [QA Engineer] } # enforced from slice 5c
    - { on: task.complete, ask: operator.approve }
    - { on: goal.all_tasks_done, do: goal.close }
`))
	require.NoError(t, err)
	assert.Empty(t, p.Rules.Evidence, "no evidence rule")
	require.Len(t, p.Rules.Needs, 3, "body, acceptance and worktree are enforced from slice 5b")
	assert.Contains(t, p.Rules.Needs, Need{Field: "task.body", Check: "min_chars: 40", On: "task.create"})
	assert.Contains(t, p.Rules.Needs, Need{Field: "task.worktree", Check: "recorded", On: "task.submit_review", Level: "require"})
	assert.Equal(t, 1, p.Rules.Reviewers, "the count is enforced")
	joined := strings.Join(p.Notes, "\n")
	assert.NotContains(t, joined, "not enforced yet", "everything in this file is enforced from slice 5d")
	require.NotNil(t, p.Rules.AskOperator, "ask: operator.approve on task.complete")
	assert.True(t, p.Rules.CloseOnDone, "on goal.all_tasks_done do goal.close")
	assert.Equal(t, "min_chars: 40", p.Workflow.Steps[0].Needs["task.body"])
}

// An unknown field, check or event is a note, never a refusal: an upgrade does not refuse a file.
func TestAnUnknownNeedsFieldCheckOrEventIsANote(t *testing.T) {
	p, err := Parse("wf", []byte(wfHead+`workflow:
  steps:
    - { on: task.teleport, needs: { task.goal: set } }
    - { on: task.create, needs: { task.mood: happy, task.goal: maybe } }
    - { on: task.submit_review, needs: { task.evidence.commit: sha } }
    - { on: task.create, needs: { task.evidence.commit: sha } }
`))
	require.NoError(t, err)
	joined := strings.Join(p.Notes, "\n")
	assert.Contains(t, joined, `on "task.teleport" is not an event Coral knows`)
	assert.Contains(t, joined, `needs "task.mood" is not a field Coral knows`)
	assert.Contains(t, joined, `needs task.goal: "maybe" is not a check it takes (set)`)
	assert.Contains(t, joined, "needs task.evidence.commit on task.create")
	assert.Equal(t, []string{"commit"}, p.Rules.Evidence, "the one valid evidence need is the rule")
}

func TestABadWorkflowSaysWhy(t *testing.T) {
	cases := map[string]struct{ body, want string }{
		"no steps":       {"workflow: { level: warn }", "workflow.steps is empty"},
		"extra field":    {"workflow: { steps: [{on: task.complete, ask: operator.approve}], loop: 3 }", `workflow has no field "loop"`},
		"no on":          {"workflow: { steps: [{needs: {task.goal: set}}] }", "needs on:"},
		"bad event form": {"workflow: { steps: [{on: complete, needs: {task.goal: set}}] }", "not written <object>.<event>"},
		"bad level":      {"workflow: { level: strict, steps: [{on: task.complete, task.approvals: {count: 1}}] }", "not warn, require or off"},
		"bad step field": {"workflow: { steps: [{on: task.complete, when: now}] }", `no field "when"`},
		"personal scope": {"workflow: { steps: [{on: task.complete, applies_to: { task.scope: personal }, task.approvals: {count: 1}}] }", "task.scope: shared"},
		"approvals zero": {"workflow: { steps: [{on: task.complete, task.approvals: {count: 0}}] }", "count must be 1 to 5"},
		"approvals many": {"workflow: { steps: [{on: task.complete, task.approvals: {count: 9}}] }", "count must be 1 to 5"},
		"approvals key":  {"workflow: { steps: [{on: task.complete, task.approvals: {count: 1, who: x}}] }", `no field "who"`},
		"ask other":      {"workflow: { steps: [{on: task.complete, ask: anyone}] }", "not operator.approve"},
		"do other":       {"workflow: { steps: [{on: goal.all_tasks_done, do: goal.delete}] }", "not goal.close"},
		"do wrong event": {"workflow: { steps: [{on: task.complete, do: goal.close}] }", "runs on goal.all_tasks_done"},
		"min_chars":      {"workflow: { steps: [{on: task.create, needs: {task.body: {min_chars: 0}}}] }", "min_chars is a number"},
		"both":           {"tasks: { level: warn }\nworkflow: { steps: [{on: task.complete, task.approvals: {count: 1}}] }", "tasks or workflow, not both"},
		"too many":       {"workflow:\n  steps:\n" + strings.Repeat("    - { on: task.complete, task.approvals: { count: 1 } }\n", MaxWorkflowSteps+1), "at most 20"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := Parse("wf", []byte(wfHead+c.body+"\n"))
			require.Error(t, err)
			assert.Contains(t, err.Error(), c.want)
		})
	}
}

func TestAppliesToSharedIsAccepted(t *testing.T) {
	_, err := Parse("wf", []byte(wfHead+"workflow: { steps: [{on: task.complete, applies_to: { task.scope: shared }, task.approvals: {count: 1}}] }\n"))
	require.NoError(t, err)
}

func TestAWorktreeNeedOnCreateIsANoteAndALevelRidesTheNeed(t *testing.T) {
	p, err := Parse("wf", []byte(wfHead+`workflow:
  steps:
    - { on: task.create, needs: { task.worktree: recorded } }
    - { on: task.submit_review, level: require, needs: { task.worktree: recorded } }
`))
	require.NoError(t, err)
	assert.Contains(t, strings.Join(p.Notes, "\n"), "task.worktree on task.create is not enforced")
	require.Len(t, p.Rules.Needs, 1)
	assert.Equal(t, LevelRequire, p.Rules.NeedAt(p.Rules.Needs[0]))
	assert.True(t, p.Rules.Active(), "a needs-only workflow has rules to apply")
}

func TestApprovalsFromAndByAreEnforcedAndOnlyAMisplacedByIsANote(t *testing.T) {
	p, err := Parse("wf", []byte(wfHead+`workflow:
  level: require
  steps:
    - { name: submit, on: task.submit_review, by: [Developer] }
    - { name: review, on: task.complete, task.approvals: { count: 1, from: [QA Engineer] }, by: [Orchestrator, Lead Developer] }
    - { name: odd, on: task.create, by: [Boss], needs: { task.goal: set } }
`))
	require.NoError(t, err)
	assert.Equal(t, []string{"QA Engineer"}, p.Rules.ReviewersFrom)
	assert.Equal(t, []By{{On: "task.submit_review", Who: []string{"Developer"}}, {On: "task.complete", Who: []string{"Orchestrator", "Lead Developer"}}}, p.Rules.By)
	assert.True(t, p.Rules.Active())
	joined := strings.Join(p.Notes, "\n")
	assert.NotContains(t, joined, "from is read but not enforced")
	assert.Contains(t, joined, "by on task.create is not enforced")
}

func TestAnAskOnAnotherEventIsANote(t *testing.T) {
	p, err := Parse("wf", []byte(wfHead+`workflow:
  steps:
    - { on: task.submit_review, ask: operator.approve }
`))
	require.NoError(t, err)
	assert.Nil(t, p.Rules.AskOperator)
	assert.Contains(t, strings.Join(p.Notes, "\n"), "ask: operator.approve on task.submit_review is not enforced")
}
