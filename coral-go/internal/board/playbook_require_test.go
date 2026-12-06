package board

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Slice 2 (#24790): task rules at level require, per-rule levels and the Operator's waiver.

// started makes a task of the rule team's goal and has Dev claim it, ready to submit.
func (rt ruleTeam) started(t *testing.T) int64 { return rt.startedBy(t, "Dev") }

// startedBy is started with another member doing the work (a member holds one task in progress at a time).
func (rt ruleTeam) startedBy(t *testing.T, who string) int64 {
	t.Helper()
	ctx := t.Context()
	task, err := rt.s.CreateTask(ctx, "team", "the work", "body", "high", "lead", who)
	require.NoError(t, err)
	g := rt.goal
	require.NoError(t, rt.s.SetTaskGoal(ctx, "team", task.ID, &g))
	_, err = rt.s.ClaimTask(ctx, "team", who, task.ID)
	require.NoError(t, err)
	return task.ID
}

func (rt ruleTeam) submit(id int64, artifacts []TaskArtifact, candidate string) error {
	return rt.submitAs("Dev", id, artifacts, candidate)
}

func (rt ruleTeam) submitAs(who string, id int64, artifacts []TaskArtifact, candidate string) error {
	_, err := rt.s.SubmitCompletionReviewAtRevisionAndCandidate(context.Background(), "team", id, who, "built", "", "ready", artifacts, nil, candidate)
	return err
}

func TestRequireRefusesASubmitThatLacksTheEvidenceAndSaysWhatIsMissingAndWhatToDo(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"pull_request", "commit"}, Level: "require"})
	id := rt.started(t)
	err := rt.submit(id, nil, "")
	require.Error(t, err)
	var rr *RuleRequiredError
	require.ErrorAs(t, err, &rr)
	assert.Contains(t, err.Error(), "evidence:commit: no commit is recorded on the task")
	assert.Contains(t, err.Error(), "evidence:pull_request: no pull request link is recorded on the task")
	assert.Contains(t, err.Error(), "Next: ")
	assert.Contains(t, err.Error(), "coral-board task waive")
	task, gerr := rt.s.GetTask(t.Context(), "team", id)
	require.NoError(t, gerr)
	assert.Equal(t, "in_progress", task.Status, "a refused submit leaves the task as it was")
	assert.Nil(t, task.Workflow.CompletionReview)
	require.Len(t, task.Rules, 2, "the task shows its rules and where it stands")
	assert.Equal(t, "missing", task.Rules[0].State)
	assert.Equal(t, "require", task.Rules[0].Level)
	assert.NotEmpty(t, task.Rules[0].Next)

	require.Error(t, rt.submit(id, []TaskArtifact{prRow}, ""), "the pull request alone is not enough")
	require.NoError(t, rt.submit(id, []TaskArtifact{prRow}, "0123456789abcdef0123456789abcdef01234567"))
	task, gerr = rt.s.GetTask(t.Context(), "team", id)
	require.NoError(t, gerr)
	for _, r := range task.Rules {
		assert.Equal(t, "met", r.State)
	}
}

func TestRequireRefusesACompletionThatLacksTheEvidence(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"commit"}, Level: "require"})
	id := rt.started(t)
	_, err := rt.s.CompleteTask(t.Context(), "team", id, "Dev", nil)
	var rr *RuleRequiredError
	require.ErrorAs(t, err, &rr)
	assert.Equal(t, "complete", rr.Move)
	task, gerr := rt.s.GetTask(t.Context(), "team", id)
	require.NoError(t, gerr)
	assert.Equal(t, "in_progress", task.Status)

	msg := "done"
	_, err = rt.s.CompleteTaskWithArtifactsAtRevisionAndCandidate(t.Context(), "team", id, "Dev", &msg, "success", nil, nil, "0123456789abcdef0123456789abcdef01234567")
	require.NoError(t, err, "the commit the completion names meets the rule")

	failed := rt.startedBy(t, "Sec")
	_, err = rt.s.CompleteTaskWithArtifacts(t.Context(), "team", failed, "Sec", &msg, "failed", nil)
	require.NoError(t, err, "a failed completion is never held to the evidence rules")
}

func TestRequireRefusesTheApprovalThatWouldCompleteWithTooFewReviewersUntilAnotherJoins(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Reviewers: 2, Level: "require"})
	id := rt.started(t)
	require.NoError(t, rt.submit(id, nil, ""), "the reviewers rule cannot be met before a review: the submit goes through")
	_, _, err := rt.s.HandToOrchestrator(t.Context(), "team", id, "Dev")
	require.NoError(t, err)
	_, _, err = rt.s.DelegateReview(t.Context(), "team", id, "lead", []string{"QA"})
	require.NoError(t, err)

	_, err = rt.s.ApproveReview(t.Context(), "team", id, "QA", "ok", 0)
	var rr *RuleRequiredError
	require.ErrorAs(t, err, &rr)
	assert.Equal(t, "approve", rr.Move)
	assert.Contains(t, err.Error(), "reviewers: 2 distinct approving reviewers on the head were asked for, 1 found")
	assert.Contains(t, err.Error(), "task review --to")
	task, gerr := rt.s.GetTask(t.Context(), "team", id)
	require.NoError(t, gerr)
	assert.NotEqual(t, "completed", task.Status)

	_, _, err = rt.s.DelegateReview(t.Context(), "team", id, "lead", []string{"Sec"})
	require.NoError(t, err)
	v, err := rt.s.ApproveReview(t.Context(), "team", id, "QA", "ok", 0)
	require.NoError(t, err)
	assert.False(t, v.Complete, "one of two reviewers has approved")
	v, err = rt.s.ApproveReview(t.Context(), "team", id, "Sec", "ok", 0)
	require.NoError(t, err)
	assert.True(t, v.Complete)
}

func TestWarnAndOffAreUnchangedAndEachRuleCanHaveItsOwnLevel(t *testing.T) {
	for name, rules := range map[string]*PlaybookRules{
		"warn":        {Reviewers: 2, Evidence: []string{"commit"}, Level: "warn"},
		"off":         {Reviewers: 2, Evidence: []string{"commit"}, Level: "off"},
		"no level":    {Reviewers: 2, Evidence: []string{"commit"}},
		"own off":     {Reviewers: 2, Evidence: []string{"commit"}, Level: "require", ReviewersLevel: "off", EvidenceLevel: "warn"},
		"own warn":    {Evidence: []string{"commit"}, Level: "require", EvidenceLevel: "warn"},
		"reviewers w": {Reviewers: 2, Level: "require", ReviewersLevel: "warn"},
	} {
		t.Run(name, func(t *testing.T) {
			rt := newRuleTeam(t, rules)
			id := rt.started(t)
			require.NoError(t, rt.submit(id, nil, ""), "nothing is refused")
			_, _, err := rt.s.HandToOrchestrator(t.Context(), "team", id, "Dev")
			require.NoError(t, err)
			rt.reviewAndComplete(t, id, "QA")
		})
	}
	rt := newRuleTeam(t, &PlaybookRules{Reviewers: 2, Evidence: []string{"commit"}, Level: "warn", EvidenceLevel: "require"})
	require.Error(t, rt.submit(rt.started(t), nil, ""), "one rule at require is held while the other warns")
	assert.Equal(t, RuleLevelRequire, (&PlaybookRules{Level: "warn", EvidenceLevel: "require"}).LevelOf(RuleEvidenceCommit))
	assert.Equal(t, RuleLevelWarn, (&PlaybookRules{Level: "warn", EvidenceLevel: "require"}).LevelOf(RuleReviewers))
	// One evidence kind has its own level (pull_request required, commit warn), else the move's evidence_level.
	per := &PlaybookRules{Evidence: []string{"pull_request", "commit"}, EvidenceLevel: "warn", EvidenceLevels: map[string]string{"pull_request": "require"}}
	assert.Equal(t, RuleLevelRequire, per.LevelOf(RuleEvidencePR))
	assert.Equal(t, RuleLevelWarn, per.LevelOf(RuleEvidenceCommit))
	assert.Equal(t, RuleLevelOff, (&PlaybookRules{Evidence: []string{"commit"}, Level: "require", EvidenceLevels: map[string]string{"commit": "off"}}).LevelOf(RuleEvidenceCommit))
	assert.False(t, evidenceOn(PlaybookRules{Evidence: []string{"commit"}, EvidenceLevels: map[string]string{"commit": "off"}}))
}

func TestTheOperatorWaivesOneRuleOnOneTaskWithAReasonAndItIsRecorded(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"commit"}, Level: "require"})
	a, b := rt.started(t), rt.startedBy(t, "Sec")
	require.Error(t, rt.submit(a, nil, ""))

	_, err := rt.s.WaiveRule(t.Context(), "team", a, RuleEvidenceCommit, "  ", "Operator")
	require.Error(t, err, "a waiver needs a reason")
	_, err = rt.s.WaiveRule(t.Context(), "team", a, RuleReviewers, "no reviewers rule here", "Operator")
	require.ErrorIs(t, err, ErrNoSuchRule, "only a rule the playbook asks for can be waived")
	_, err = rt.s.WaiveRule(t.Context(), "team", a, "nonsense", "x", "Operator")
	require.ErrorIs(t, err, ErrNoSuchRule)

	w, err := rt.s.WaiveRule(t.Context(), "team", a, RuleEvidenceCommit, "a docs-only change has no commit to name", "Operator")
	require.NoError(t, err)
	assert.Equal(t, "Operator", w.WaivedBy)
	assert.NotEmpty(t, w.IntakeID, "kept with the ask")
	again, err := rt.s.WaiveRule(t.Context(), "team", a, RuleEvidenceCommit, "another reason", "Operator")
	require.NoError(t, err)
	assert.Equal(t, w.Reason, again.Reason, "waiving again changes nothing")

	require.NoError(t, rt.submit(a, nil, ""), "the waived rule no longer refuses")
	require.Error(t, rt.submitAs("Sec", b, nil, ""), "the waiver is for one task only")
	ta, err := rt.s.GetTask(t.Context(), "team", a)
	require.NoError(t, err)
	require.Len(t, ta.RuleWaivers, 1)
	assert.Equal(t, "waived", ta.Rules[0].State)
	wv, err := rt.s.GoalRuleWaivers(t.Context(), "team", rt.goal)
	require.NoError(t, err)
	require.Len(t, wv, 1)
	g, err := rt.s.GetGoal(t.Context(), "team", rt.goal)
	require.NoError(t, err)
	require.Len(t, g.RuleWaivers, 1, "the goal's record carries it")

	msgs, err := rt.s.ListMessages(t.Context(), "team", 50, 0, 0)
	require.NoError(t, err)
	found := false
	for _, m := range msgs {
		found = found || (strings.Contains(m.Content, "waived the rule evidence:commit on task #"))
	}
	assert.True(t, found, "the board is told")
}

func TestAGoalDoesNotCloseDoneOverAnUnmetRequireRuleNobodyWaivedButCanBeDropped(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"commit"}, Level: "require"})
	id := rt.started(t)
	_, err := rt.s.db.ExecContext(t.Context(), `INSERT INTO board_rule_warnings (task_id, board_id, goal_id, rule, missing, state, event, created_at, updated_at) VALUES (?, 'team', ?, ?, 'no commit is recorded on the task', 'open', 'complete', 'x', 'x')`, id, rt.goal, RuleEvidenceCommit)
	require.NoError(t, err)

	_, _, err = rt.s.CloseGoalBy(t.Context(), "team", rt.goal, "finished", GoalDone, "Operator")
	var ge *GoalError
	require.ErrorAs(t, err, &ge)
	assert.Equal(t, "rule_required", ge.Code)
	assert.Contains(t, ge.Message, "task #")
	assert.Contains(t, ge.Message, "evidence:commit")
	g, gerr := rt.s.GetGoal(t.Context(), "team", rt.goal)
	require.NoError(t, gerr)
	assert.NotEqual(t, GoalDone, g.State, "a refused close leaves the goal open")

	_, err = rt.s.WaiveRule(t.Context(), "team", id, RuleEvidenceCommit, "shipped by hand", "Operator")
	require.NoError(t, err)
	_, _, err = rt.s.CloseGoalBy(t.Context(), "team", rt.goal, "finished", GoalDone, "Operator")
	require.NoError(t, err, "a waived rule no longer holds the goal")
}

func TestADroppedGoalIsNeverHeldByARequireRule(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"commit"}, Level: "require"})
	id := rt.started(t)
	_, err := rt.s.db.ExecContext(t.Context(), `INSERT INTO board_rule_warnings (task_id, board_id, goal_id, rule, missing, state, event, created_at, updated_at) VALUES (?, 'team', ?, ?, 'x', 'open', 'complete', 'x', 'x')`, id, rt.goal, RuleEvidenceCommit)
	require.NoError(t, err)
	_, _, err = rt.s.CloseGoalBy(t.Context(), "team", rt.goal, "not needed", GoalDropped, "Operator")
	require.NoError(t, err)
}

func TestTasksOutsideAPlaybookAndAWarnTeamAreNeverHeld(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"commit"}, Level: "require"})
	ctx := t.Context()
	task, err := rt.s.CreateTask(ctx, "team", "outside", "body", "high", "lead", "Dev")
	require.NoError(t, err)
	_, err = rt.s.ClaimTask(ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	require.NoError(t, rt.submit(task.ID, nil, ""), "a task of no playbook's goal answers to no rule")
	assert.Empty(t, mustTask(t, rt.s, task.ID).Rules)

	none := newRuleTeam(t, nil)
	require.NoError(t, none.submit(none.started(t), nil, ""), "a goal with no rules holds nothing")
}

func mustTask(t *testing.T, s *Store, id int64) *Task {
	t.Helper()
	task, err := s.GetTask(t.Context(), "team", id)
	require.NoError(t, err)
	return task
}

func TestRulesAsV2130KeptThemNeverBlockAndTheWaiverTableIsAddedToAnOlderFolder(t *testing.T) {
	// A folder v2.1.30 shaped: the rules JSON has level and no per-rule levels, and a file that said require was stored as warn.
	rt := newRuleTeam(t, &PlaybookRules{Reviewers: 2, Evidence: []string{"commit", "pull_request"}, Level: "warn"})
	id := rt.started(t)
	require.NoError(t, rt.submit(id, nil, ""), "no refusal")
	_, _, err := rt.s.HandToOrchestrator(t.Context(), "team", id, "Dev")
	require.NoError(t, err)
	rt.reviewAndComplete(t, id, "QA")
	assert.NotEmpty(t, warnings(t, rt.s, id), "it only warns, as it did")

	// The folder has no waiver table yet: the upgrade makes it, and nothing already kept changes.
	_, err = rt.s.db.ExecContext(t.Context(), `DROP TABLE board_rule_waivers`)
	require.NoError(t, err)
	require.NoError(t, rt.s.initRuleWarnings(t.Context()))
	ws, err := rt.s.TaskRuleWaivers(t.Context(), "team", id)
	require.NoError(t, err)
	assert.Empty(t, ws)
	assert.NotEmpty(t, warnings(t, rt.s, id))
}
