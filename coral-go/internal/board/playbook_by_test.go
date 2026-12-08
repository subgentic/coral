package board

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25147 (design #25133 section 7): task.approvals from and by.

func TestByRefusesAMoveByAnyoneNotNamedAndTheOperatorAlwaysMay(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", By: []ByRule{{On: "task.submit_review", Who: []string{"Dev"}}}})
	id := rt.startedBy(t, "Dev2")
	err := rt.submitAs("Dev2", id, nil, "")
	var rr *RuleRequiredError
	require.ErrorAs(t, err, &rr)
	assert.Contains(t, err.Error(), "by: only Dev may do task.submit_review, not Dev2")
	task, gerr := rt.s.GetTask(t.Context(), "team", id)
	require.NoError(t, gerr)
	assert.Equal(t, "in_progress", task.Status, "a refused move changes nothing")
}

func TestByNamesARoleAndAnAgentLaunchedFromItPasses(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", By: []ByRule{{On: "task.submit_review", Who: []string{"Developer"}}}})
	id := rt.startedBy(t, "Dev2")
	require.Error(t, rt.submitAs("Dev2", id, nil, ""), "Dev2 is not yet known as a Developer")
	require.NoError(t, rt.s.RecordWorkerLaunch(t.Context(), "team", "Dev2", "Developer", id))
	require.NoError(t, rt.submitAs("Dev2", id, nil, ""))
}

func TestByAtWarnRefusesNothing(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "warn", By: []ByRule{{On: "task.submit_review", Who: []string{"Dev"}}}})
	id := rt.startedBy(t, "Dev2")
	require.NoError(t, rt.submitAs("Dev2", id, nil, ""))
}

func TestApprovalsFromCountsOnlyTheNamedMembersAndRoles(t *testing.T) {
	w := TaskWorkflow{OriginalAuthor: "Dev", ReviewRounds: []ReviewRound{{Round: 1, Result: "approved",
		Reviewers: []ReviewerState{{Reviewer: "Sec", State: "approved"}, {Reviewer: "QA2", State: "approved"}}}}}
	assert.Equal(t, 2, approvingReviewersOnHead(w, nil, nil))
	assert.Zero(t, approvingReviewersOnHead(w, []string{"QA Engineer"}, nil), "nobody is a QA Engineer yet")
	assert.Equal(t, 1, approvingReviewersOnHead(w, []string{"QA Engineer"}, map[string]string{"qa2": "qa engineer"}), "QA2 was launched from the QA Engineer role")
	assert.Equal(t, 1, approvingReviewersOnHead(w, []string{"sec"}, nil), "a member's name, any case")
}

func TestAnApprovalFromSomeoneElseDoesNotMeetARequiredFromAndTheMessageSaysWho(t *testing.T) {
	rt := newRuleTeam(t, &PlaybookRules{Level: "require", Reviewers: 1, ReviewersFrom: []string{"QA"}})
	id := rt.started(t)
	require.NoError(t, rt.submit(id, nil, ""))
	_, _, err := rt.s.HandToOrchestrator(t.Context(), "team", id, "Dev")
	require.NoError(t, err)
	_, _, err = rt.s.DelegateReview(t.Context(), "team", id, "lead", []string{"Sec"})
	require.NoError(t, err)
	_, err = rt.s.ApproveReview(t.Context(), "team", id, "Sec", "ok", 0)
	var rr *RuleRequiredError
	require.ErrorAs(t, err, &rr)
	assert.Contains(t, err.Error(), "1 distinct approving reviewers from QA on the head were asked for, 0 found")
}

func TestByOnCompleteNeverRefusesAReviewersApproval(t *testing.T) {
	rules := PlaybookRules{Level: "require", By: []ByRule{{On: "task.complete", Who: []string{"lead"}}}}
	rt := newRuleTeam(t, &rules)
	assert.Empty(t, rules.byMiss("approve", "Sec", nil), "a reviewer approves; only the move that completes is limited")
	assert.Contains(t, rules.byMiss("complete", "Sec", nil), "by: only lead may do task.complete, not Sec")
	assert.Empty(t, rules.byMiss("complete", "lead", nil))
	id := rt.started(t)
	require.NoError(t, rt.submit(id, nil, ""))
	_, _, err := rt.s.HandToOrchestrator(t.Context(), "team", id, "Dev")
	require.NoError(t, err)
	_, _, err = rt.s.DelegateReview(t.Context(), "team", id, "lead", []string{"Sec"})
	require.NoError(t, err)
	v, err := rt.s.ApproveReview(t.Context(), "team", id, "Sec", "ok", 0)
	require.NoError(t, err, "the last reviewer's approval is not refused by a by rule on task.complete")
	assert.True(t, v.Complete)
}
