package board

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Slice 1b (#24681): the task rules of a playbook, at level warn.

// ruleTeam is the "team" board of perfStore with its members, a goal that a playbook started (its intake carries rules) and the ids of what it made.
type ruleTeam struct {
	s    *Store
	goal int64
}

func newRuleTeam(t *testing.T, rules *PlaybookRules) ruleTeam {
	t.Helper()
	s, ctx := perfStore(t)
	for _, who := range []struct{ id, title string }{{"lead", "Orchestrator"}, {"Dev", "Backend Dev"}, {"QA", "QA Engineer"}, {"Sec", "Security Reviewer"}} {
		_, err := s.Subscribe(ctx, "team", who.id, who.title, who.id+"-session", nil, "all")
		require.NoError(t, err)
	}
	g, err := s.CreateGoal(ctx, "team", GoalInput{Title: "an ask", Outcome: "o", DoneWhen: "d", CreatedBy: "intake:test"})
	require.NoError(t, err)
	in := Intake{Source: "test", ExtID: "1", Title: "an ask", Playbook: "feature", PlaybookFile: ".coral/playbooks/feature.yaml"}
	if rules != nil {
		b, err := json.Marshal(rules)
		require.NoError(t, err)
		in.Rules = string(b)
	}
	row, err := s.ReserveIntake(ctx, in)
	require.NoError(t, err)
	require.NoError(t, s.FinishIntake(ctx, row.ID, "team", g.ID))
	return ruleTeam{s: s, goal: g.ID}
}

// task makes a task of the goal (or of none) and takes it to the point of review.
func (rt ruleTeam) task(t *testing.T, inGoal bool, artifacts []TaskArtifact, candidate string) int64 {
	t.Helper()
	ctx := t.Context()
	task, err := rt.s.CreateTask(ctx, "team", "the work", "body", "high", "lead", "Dev")
	require.NoError(t, err)
	if inGoal {
		g := rt.goal
		require.NoError(t, rt.s.SetTaskGoal(ctx, "team", task.ID, &g))
	}
	_, err = rt.s.ClaimTask(ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	_, err = rt.s.SubmitCompletionReviewAtRevisionAndCandidate(ctx, "team", task.ID, "Dev", "built", "", "ready", artifacts, nil, candidate)
	require.NoError(t, err)
	_, _, err = rt.s.HandToOrchestrator(ctx, "team", task.ID, "Dev")
	require.NoError(t, err)
	return task.ID
}

// reviewAndComplete has the named reviewers approve and the Orchestrator complete the task from the approved candidate, as the route does.
func (rt ruleTeam) reviewAndComplete(t *testing.T, id int64, reviewers ...string) *Task {
	t.Helper()
	ctx := t.Context()
	_, _, err := rt.s.DelegateReview(ctx, "team", id, "lead", reviewers)
	require.NoError(t, err)
	var last *ReviewVerdict
	for _, r := range reviewers {
		last, err = rt.s.ApproveReview(ctx, "team", id, r, "ok", 0)
		require.NoError(t, err)
	}
	require.True(t, last.Complete)
	task, err := rt.s.GetTask(ctx, "team", id)
	require.NoError(t, err)
	done, err := rt.s.CompleteApprovedReview(ctx, "team", id, "lead", &task.Revision)
	require.NoError(t, err, "a rule never refuses the completion")
	assert.Equal(t, "completed", done.Status)
	return done
}

func warnings(t *testing.T, s *Store, id int64) map[string]RuleWarning {
	t.Helper()
	ws, err := s.TaskRuleWarnings(context.Background(), "team", id)
	require.NoError(t, err)
	out := map[string]RuleWarning{}
	for _, w := range ws {
		out[w.Rule] = w
	}
	return out
}

var prRow = TaskArtifact{Name: "pr", Kind: "link", URI: "https://github.com/acme/app/pull/17"}

func TestTheReviewersRuleWarnsWhenTooFewApprovedAndIsQuietWhenMet(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Reviewers: 2, Level: "warn"})
	one := rt.task(t, true, nil, "")
	done := rt.reviewAndComplete(t, one, "QA")
	w := warnings(t, rt.s, one)
	require.Contains(t, w, RuleReviewers)
	assert.Equal(t, "open", w[RuleReviewers].State)
	assert.Contains(t, w[RuleReviewers].Missing, "2 distinct approving reviewers")
	assert.Contains(t, w[RuleReviewers].Missing, "1 found")
	assert.Equal(t, "complete", w[RuleReviewers].Event)
	require.Len(t, done.RuleWarnings, 1, "the task shows its warning")

	two := rt.task(t, true, nil, "")
	rt.reviewAndComplete(t, two, "QA", "Sec")
	assert.Empty(t, warnings(t, rt.s, two), "two distinct approvers meet a rule of two")
}

func TestTheEvidenceRulesWarnWhenNothingIsRecordedAndAreQuietWhenMet(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"pull_request", "commit"}, Level: "warn"})
	bare := rt.task(t, true, nil, "")
	rt.reviewAndComplete(t, bare, "QA")
	w := warnings(t, rt.s, bare)
	assert.Contains(t, w[RuleEvidencePR].Missing, "no pull request link")
	assert.Contains(t, w[RuleEvidenceCommit].Missing, "no commit")
	assert.Len(t, w, 2)

	met := rt.task(t, true, []TaskArtifact{prRow}, "b17f3a560ff7")
	rt.reviewAndComplete(t, met, "QA")
	assert.Empty(t, warnings(t, rt.s, met), "a PR link and a commit meet both")

	onlyCommit := rt.task(t, true, nil, "b17f3a560ff7")
	rt.reviewAndComplete(t, onlyCommit, "QA")
	w = warnings(t, rt.s, onlyCommit)
	assert.Contains(t, w, RuleEvidencePR)
	assert.NotContains(t, w, RuleEvidenceCommit)
}

func TestAPullRequestLinkInTheMessageOrAPatchRowCounts(t *testing.T) {
	rows := func(a ...TaskArtifact) TaskWorkflow { return TaskWorkflow{Artifacts: a} }
	assert.True(t, hasPRLink(nil, TaskWorkflow{}, "see https://gitlab.com/g/p/-/merge_requests/9 please"))
	assert.False(t, hasPRLink(nil, TaskWorkflow{}, "see https://github.com/acme/app/issues/9"))
	assert.True(t, hasPRLink(rows(TaskArtifact{Name: "x", Kind: "pull_request"}).Artifacts, TaskWorkflow{}, ""))
	assert.True(t, hasCommit(rows(TaskArtifact{Name: "p", Kind: PatchKind, Revision: "d593562e1d30"}).Artifacts, TaskWorkflow{}))
	assert.False(t, hasCommit(rows(TaskArtifact{Name: "p", Kind: PatchKind, Revision: "main"}).Artifacts, TaskWorkflow{}))
}

func TestARuleWarningNeverRefusesAndTheApprovalIsCheckedToo(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Reviewers: 3, Evidence: []string{"pull_request"}, Level: "warn"})
	id := rt.task(t, true, nil, "")
	ctx := t.Context()
	_, _, err := rt.s.DelegateReview(ctx, "team", id, "lead", []string{"QA"})
	require.NoError(t, err)
	v, err := rt.s.ApproveReview(ctx, "team", id, "QA", "ok", 0)
	require.NoError(t, err, "the approval is not refused")
	require.True(t, v.Complete)
	w := warnings(t, rt.s, id)
	require.Contains(t, w, RuleReviewers)
	assert.Equal(t, "approve", w[RuleReviewers].Event, "it was checked when the last reviewer approved")
	assert.Contains(t, w, RuleEvidencePR)
}

func TestAWarningClosesWhenTheRuleIsMetByTheCompletionAndTheGoalCountsOpenOnes(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"pull_request"}, Level: "warn"})
	id := rt.task(t, true, nil, "")
	ctx := t.Context()
	_, _, err := rt.s.DelegateReview(ctx, "team", id, "lead", []string{"QA"})
	require.NoError(t, err)
	_, err = rt.s.ApproveReview(ctx, "team", id, "QA", "ok", 0)
	require.NoError(t, err)
	g, err := rt.s.GetGoal(ctx, "team", rt.goal)
	require.NoError(t, err)
	assert.Equal(t, 1, g.RuleWarningCount, "the goal counts the open warning")
	require.Len(t, g.RuleWarnings, 1)
	assert.Equal(t, id, g.RuleWarnings[0].TaskID)

	// The task completes with a PR link in the message: the rule is met now.
	task, err := rt.s.GetTask(ctx, "team", id)
	require.NoError(t, err)
	msg := "merged: https://github.com/acme/app/pull/3"
	_, err = rt.s.CompleteTaskWithArtifactsAtRevisionAndCandidate(ctx, "team", id, "lead", &msg, "success", nil, &task.Revision, "")
	require.NoError(t, err)
	w := warnings(t, rt.s, id)
	assert.Equal(t, "met", w[RuleEvidencePR].State)
	g, err = rt.s.GetGoal(ctx, "team", rt.goal)
	require.NoError(t, err)
	assert.Zero(t, g.RuleWarningCount)
}

func TestTasksOutsideAPlaybookGoalAndGoalsWithoutRulesAreUntouched(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Reviewers: 2, Evidence: []string{"pull_request"}, Level: "warn"})
	outside := rt.task(t, false, nil, "")
	rt.reviewAndComplete(t, outside, "QA")
	assert.Empty(t, warnings(t, rt.s, outside), "a task of no goal is not checked")
	task, err := rt.s.GetTask(t.Context(), "team", outside)
	require.NoError(t, err)
	assert.Empty(t, task.RuleWarnings)

	none := newRuleTeam(t, nil)
	id := none.task(t, true, nil, "")
	none.reviewAndComplete(t, id, "QA")
	assert.Empty(t, warnings(t, none.s, id), "a playbook that asked for no rule checks none")

	off := newRuleTeam(t, &PlaybookRules{Reviewers: 2, Level: "off"})
	id = off.task(t, true, nil, "")
	off.reviewAndComplete(t, id, "QA")
	assert.Empty(t, warnings(t, off.s, id), "level off checks none")
}

func TestOnlyApprovalsOfTheHeadCountAndTheAuthorNeverDoes(t *testing.T) {
	patch := TaskArtifact{Name: "fix.patch", Kind: PatchKind, Digest: "sha256:aa", Revision: "b17f3a560ff7", URI: "coral://artifacts/aa"}
	w := TaskWorkflow{OriginalAuthor: "Dev", CompletionReview: &CompletionReview{Artifacts: []TaskArtifact{patch}}, ReviewRounds: []ReviewRound{
		{Round: 1, Result: "approved", ApprovedDigests: []string{"sha256:aa"}, Reviewers: []ReviewerState{{Reviewer: "QA", State: "approved"}, {Reviewer: "qa", State: "approved"}, {Reviewer: "Dev", State: "approved"}, {Reviewer: "Sec", State: "pending"}}},
	}}
	assert.Equal(t, 1, approvingReviewersOnHead(w, nil, nil), "QA twice is one, the author is none, a pending one is none")
	w.CompletionReview.Artifacts[0].Digest = "sha256:bb" // a patch joined after the approval
	assert.Zero(t, approvingReviewersOnHead(w, nil, nil), "approvals of other bytes are not approvals of the head")
	assert.Zero(t, approvingReviewersOnHead(TaskWorkflow{}, nil, nil), "no round, no approval")
}

func TestAnIntakeTableWithoutTheRuleColumnsIsUpgraded(t *testing.T) {
	s := testStore(t)
	ctx := t.Context()
	for _, ddl := range []string{`DROP TABLE board_intakes`, `DROP TABLE board_rule_warnings`, `CREATE TABLE board_intakes (
			id TEXT PRIMARY KEY, source TEXT NOT NULL, ext_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', playbook TEXT NOT NULL, playbook_hash TEXT NOT NULL DEFAULT '',
			board_id TEXT NOT NULL DEFAULT '', goal_id INTEGER NOT NULL DEFAULT 0, callback_url TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'starting',
			created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`INSERT INTO board_intakes (id, source, playbook, board_id, goal_id, state, created_at, updated_at) VALUES ('in-old', 's', 'p', 'team', 5, 'started', 'x', 'x')`} {
		_, err := s.db.ExecContext(ctx, ddl)
		require.NoError(t, err)
	}
	require.NoError(t, s.initIntakes(ctx), "an old install starts")
	require.NoError(t, s.initIntakes(ctx), "and starts again")
	old, err := s.GetIntake(ctx, "in-old")
	require.NoError(t, err)
	require.NotNil(t, old)
	assert.Empty(t, old.Rules, "an old ask has no rules: nothing is checked on its goal")
	assert.Empty(t, old.Secret, "and no secret")
	assert.Empty(t, old.ClosedAt, "nor a close-out")
	due, err := s.PendingCloseouts(ctx, nowUTC())
	require.NoError(t, err)
	assert.Empty(t, due, "an ask from before slice 1c is never closed out")
	_, ok := s.goalRules(ctx, "team", 5)
	assert.False(t, ok)
}

func TestDeletingTheTeamTakesItsWarningsAndTheRulesOfItsIntake(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Evidence: []string{"pull_request"}, Level: "warn"})
	id := rt.task(t, true, nil, "")
	rt.reviewAndComplete(t, id, "QA")
	require.NotEmpty(t, warnings(t, rt.s, id))
	ctx := t.Context()
	require.NoError(t, rt.s.DeleteProject(ctx, "team"))
	assert.Equal(t, 0, countRows(t, rt.s, "board_rule_warnings", "board_id = ?", "team"))
	_, ok := rt.s.goalRules(ctx, "team", rt.goal)
	assert.False(t, ok, "a board made again under the name does not inherit the rules")
	assert.Equal(t, 1, countRows(t, rt.s, "board_intakes", "source = ?", "test"), "the record of the ask stays")
}

// #24815: a team an ask started requires every task to be on a goal, and a task made with none goes on the ask's goal while it is open. Any other board refuses it as before.
func TestATaskMadeWithNoGoalGoesOnTheAsksGoalWhileItIsOpen(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Reviewers: 1})
	s, ctx := rt.s, t.Context()

	// The board does not require a goal yet: a task with none stays outside every rule (the old behaviour, and every other board's).
	loose, err := s.CreateTask(ctx, "team", "loose", "body", "high", "lead", "Dev")
	require.NoError(t, err)
	assert.Nil(t, loose.GoalID, "require_goal is off: no goal is chosen")

	on := true
	_, err = s.UpdateBoardSettings(ctx, "team", BoardSettingsUpdate{RequireGoal: &on})
	require.NoError(t, err)
	task, err := s.CreateTask(ctx, "team", "made with no goal", "body", "high", "lead", "Dev")
	require.NoError(t, err)
	require.NotNil(t, task.GoalID, "the ask's goal is the default")
	assert.Equal(t, rt.goal, *task.GoalID)

	// A goal named by the caller still wins, and the goal closed means the board's rule asks for one.
	_, _, err = s.CloseGoalBy(ctx, "team", rt.goal, "not needed", GoalDropped, "Operator")
	require.NoError(t, err)
	_, err = s.CreateTask(ctx, "team", "after the close", "body", "high", "lead", "Dev")
	require.ErrorIs(t, err, ErrGoalRequired)
}

func TestABoardNoAskStartedStillRefusesATaskWithNoGoal(t *testing.T) {
	s, ctx := perfStore(t)
	on := true
	_, err := s.UpdateBoardSettings(ctx, "plain", BoardSettingsUpdate{RequireGoal: &on})
	require.NoError(t, err)
	_, err = s.CreateTask(ctx, "plain", "no goal", "body", "high", "lead", "Dev")
	require.ErrorIs(t, err, ErrGoalRequired)
}
