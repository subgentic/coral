package board

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25148 (design #25133 section 7): ask: operator.approve and on goal.all_tasks_done do goal.close.

func TestOperatorAnswerReadsTheFirstWord(t *testing.T) {
	for text, want := range map[string]string{"Yes": operatorApproved, "yes, go": operatorApproved, "Approve": operatorApproved, "No": operatorDenied, "Deny.": operatorDenied, "maybe later": "", "": ""} {
		assert.Equal(t, want, operatorAnswerOf(text), text)
	}
}

func TestTheOperatorsSignOffHoldsTheCompletionNotTheApprovalAndOnlyTheOperatorsReplyReleasesIt(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", AskOperator: &AskOperatorRule{}})
	ctx := t.Context()
	id := rt.task(t, true, nil, "")
	_, _, err := rt.s.DelegateReview(ctx, "team", id, "lead", []string{"Sec"})
	require.NoError(t, err)
	v, err := rt.s.ApproveReview(ctx, "team", id, "Sec", "ok", 0)
	require.NoError(t, err, "the reviewer's approval is never held by the sign-off")
	require.True(t, v.Complete)

	var msgID int64
	require.NoError(t, rt.s.db.GetContext(ctx, &msgID, `SELECT message_id FROM task_operator_asks WHERE board_id = 'team' AND task_id = ?`, id))
	require.NotZero(t, msgID, "the question is asked once the last reviewer approved")
	buttons := 0
	require.NoError(t, rt.s.db.GetContext(ctx, &buttons, `SELECT COUNT(*) FROM board_ask_buttons WHERE message_id = ?`, msgID))
	assert.Equal(t, 2, buttons, "Yes and No")

	task, err := rt.s.GetTask(ctx, "team", id)
	require.NoError(t, err)
	_, err = rt.s.CompleteApprovedReview(ctx, "team", id, "lead", &task.Revision)
	var rr *RuleRequiredError
	require.ErrorAs(t, err, &rr)
	assert.Contains(t, err.Error(), "waiting for the Operator's approval")

	say := func(who, text string, person bool) {
		m, perr := rt.s.PostMessage(ctx, "team", who, text, nil)
		require.NoError(t, perr)
		require.NoError(t, rt.s.RecordReply(ctx, "team", m.ID, msgID))
		if person { // what the route does for a reply a person sent
			rt.s.RecordOperatorAnswer(ctx, "team", msgID, text)
		}
	}
	say("Dev", "Yes", false)      // an agent's Yes is no answer
	say("Operator", "Yes", false) // nor is one posted as the Operator by anything but a person
	_, err = rt.s.CompleteApprovedReview(ctx, "team", id, "lead", &task.Revision)
	require.ErrorContains(t, err, "waiting for the Operator's approval")
	say("Operator", "maybe", true) // neither yes nor no
	_, err = rt.s.CompleteApprovedReview(ctx, "team", id, "lead", &task.Revision)
	require.ErrorContains(t, err, "waiting for the Operator's approval")
	say("Operator", "No", true)
	_, err = rt.s.CompleteApprovedReview(ctx, "team", id, "lead", &task.Revision)
	require.ErrorContains(t, err, "did not approve")
	say("Operator", "Yes", true)
	done, err := rt.s.CompleteApprovedReview(ctx, "team", id, "lead", &task.Revision)
	require.NoError(t, err)
	assert.Equal(t, "completed", done.Status)
	var asks int
	require.NoError(t, rt.s.db.GetContext(ctx, &asks, `SELECT COUNT(*) FROM task_operator_asks WHERE task_id = ?`, id))
	assert.Equal(t, 1, asks, "asked once")
}

func TestTheOperatorCanWaiveTheSignOffAndWarnAsksNobody(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", AskOperator: &AskOperatorRule{}})
	ctx := t.Context()
	id := rt.task(t, true, nil, "")
	_, err := rt.s.WaiveRule(ctx, "team", id, RuleAskOperator, "the Operator is away", "Operator")
	require.NoError(t, err)
	rt.reviewAndComplete(t, id, "Sec")

	wt := newRuleTeam(t, &PlaybookRules{Level: "warn", AskOperator: &AskOperatorRule{}})
	id = wt.task(t, true, nil, "")
	wt.reviewAndComplete(t, id, "Sec")
	var asks int
	require.NoError(t, wt.s.db.GetContext(ctx, &asks, `SELECT COUNT(*) FROM task_operator_asks`))
	assert.Zero(t, asks, "a rule at warn never holds a task, so it asks nobody")
	assert.Contains(t, warnings(t, wt.s, id), RuleAskOperator)
}

func TestTheGoalClosesWhenEveryTaskOfItIsComplete(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "warn", CloseOnDone: true})
	ctx := t.Context()
	first := rt.task(t, true, nil, "")
	second := rt.startedBy(t, "QA")
	state := func() (string, string) {
		g, err := rt.s.GetGoal(ctx, "team", rt.goal)
		require.NoError(t, err)
		return g.State, g.ClosedBy
	}
	rt.reviewAndComplete(t, first, "Sec")
	st, _ := state()
	assert.NotEqual(t, GoalDone, st, "a task of the goal is still open")
	require.NoError(t, rt.submitAs("QA", second, nil, ""))
	_, _, err := rt.s.HandToOrchestrator(ctx, "team", second, "QA")
	require.NoError(t, err)
	rt.reviewAndComplete(t, second, "Sec")
	st, by := state()
	assert.Equal(t, GoalDone, st)
	assert.Equal(t, "Coral", by)
}
