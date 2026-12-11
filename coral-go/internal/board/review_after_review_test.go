package board

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25916 (another team's #454): a task planned as local work, review, then push was completed by its approval before the push steps ran. A task made with --after-review continue goes
// back to its author, in progress, with the approval recorded; the default still completes it.
func newAfterReviewTask(t *testing.T, afterReview string, reviewers ...string) (*Store, context.Context, *Task) {
	t.Helper()
	ctx := context.Background()
	s, err := NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	_, err = s.Subscribe(ctx, "team", "Lead", "Orchestrator", "lead-session", nil, "all")
	require.NoError(t, err)
	for _, who := range append([]string{"Worker"}, reviewers...) {
		_, err = s.Subscribe(ctx, "team", who, who, who+"-session", nil, "mentions")
		require.NoError(t, err)
	}
	task, err := s.CreateTaskWithOpts(ctx, "team", "Build, review, then push", "", "high", "Lead", &CreateTaskOpts{Workflow: TaskWorkflow{AfterReview: afterReview}}, "Worker")
	require.NoError(t, err)
	return s, ctx, task
}

func submitAndDelegate(t *testing.T, s *Store, ctx context.Context, id int64, reviewers ...string) {
	t.Helper()
	cur, err := s.GetTask(ctx, "team", id)
	require.NoError(t, err)
	if cur.Status == "pending" {
		_, err = s.ClaimTask(ctx, "team", "Worker", id)
		require.NoError(t, err)
		cur, err = s.GetTask(ctx, "team", id)
		require.NoError(t, err)
	}
	rev := cur.Revision
	_, err = s.SubmitCompletionReviewAtRevisionAndCandidate(ctx, "team", id, "Worker", "built it", "success", "review pending", nil, &rev, "")
	require.NoError(t, err)
	_, _, err = s.HandToOrchestrator(ctx, "team", id, "Worker")
	require.NoError(t, err)
	_, _, err = s.DelegateReview(ctx, "team", id, "Lead", reviewers)
	require.NoError(t, err)
}

func TestAnApprovalOfATaskThatContinuesGivesItBackToItsAuthor(t *testing.T) {
	s, ctx, task := newAfterReviewTask(t, AfterReviewContinue, "Security", "QA")
	submitAndDelegate(t, s, ctx, task.ID, "Security", "QA")

	v, err := s.ApproveReview(ctx, "team", task.ID, "Security", "fine", 1)
	require.NoError(t, err)
	assert.False(t, v.Continued, "one of two reviewers: still in review")
	assert.Equal(t, "review_pending", v.Task.Status)

	v, err = s.ApproveReview(ctx, "team", task.ID, "QA", "fine too", 1)
	require.NoError(t, err)
	assert.False(t, v.Complete, "approval means continue, not done")
	assert.True(t, v.Continued)
	assert.Equal(t, "Worker", v.Author)
	got := v.Task
	assert.Equal(t, "in_progress", got.Status)
	require.NotNil(t, got.AssignedTo)
	assert.Equal(t, "Worker", *got.AssignedTo)
	require.NotNil(t, got.Workflow)
	last := got.Workflow.ReviewRounds[len(got.Workflow.ReviewRounds)-1]
	assert.Equal(t, "approved", last.Result, "the approval is recorded")
	assert.True(t, last.Continued)
	assert.NotEmpty(t, last.ConcludedAt)
	assert.Nil(t, got.Workflow.CompletionReview, "the author can complete it or submit again")
	assert.Empty(t, got.Workflow.AfterReview, "used once")

	// The author finishes the steps planned after review and completes it.
	msg := "pushed and stacked"
	done, err := s.CompleteTaskWithArtifacts(ctx, "team", task.ID, "Worker", &msg, "success", nil)
	require.NoError(t, err)
	assert.Equal(t, "completed", done.Status)
}

func TestASecondReviewOfAContinuedTaskCompletesIt(t *testing.T) {
	s, ctx, task := newAfterReviewTask(t, AfterReviewContinue, "Security")
	submitAndDelegate(t, s, ctx, task.ID, "Security")
	v, err := s.ApproveReview(ctx, "team", task.ID, "Security", "fine", 1)
	require.NoError(t, err)
	require.True(t, v.Continued)

	submitAndDelegate(t, s, ctx, task.ID, "Security")
	v, err = s.ApproveReview(ctx, "team", task.ID, "Security", "pushed fine", 2)
	require.NoError(t, err)
	assert.True(t, v.Complete, "continue is used once: the next approval completes, as by default")
	assert.False(t, v.Continued)
}

func TestByDefaultAnApprovalStillCompletes(t *testing.T) {
	s, ctx, task := newAfterReviewTask(t, "", "Security")
	submitAndDelegate(t, s, ctx, task.ID, "Security")
	v, err := s.ApproveReview(ctx, "team", task.ID, "Security", "fine", 1)
	require.NoError(t, err)
	assert.True(t, v.Complete)
	assert.False(t, v.Continued)
	assert.Equal(t, "review_pending", v.Task.Status, "the route completes it as the orchestrator, as before")
}

func TestATaskCanBeAmendedToContinueAfterReviewAndBack(t *testing.T) {
	s, ctx, task := newAfterReviewTask(t, "", "Security")
	got, err := s.AmendTask(ctx, "team", task.ID, "Lead", task.Revision, "push after review", map[string]interface{}{"after_review": "continue"})
	require.NoError(t, err)
	assert.Equal(t, AfterReviewContinue, got.Workflow.AfterReview)
	amends, err := s.loadTaskAmendments(ctx, task.ID)
	require.NoError(t, err)
	require.Len(t, amends, 1)
	assert.Equal(t, "done", amends[0].PreviousSnapshot["after_review"])
	assert.Equal(t, "continue", amends[0].EffectiveSnapshot["after_review"])

	submitAndDelegate(t, s, ctx, task.ID, "Security")
	v, err := s.ApproveReview(ctx, "team", task.ID, "Security", "fine", 1)
	require.NoError(t, err)
	assert.True(t, v.Continued)

	got, err = s.AmendTask(ctx, "team", task.ID, "Lead", v.Task.Revision, "no", map[string]interface{}{"after_review": "sideways"})
	assert.Error(t, err)
	assert.Nil(t, got)
	_, err = s.AmendTask(ctx, "team", task.ID, "Lead", v.Task.Revision, "back to done", map[string]interface{}{"after_review": "done"})
	require.NoError(t, err)
}

func TestNormalizeAfterReview(t *testing.T) {
	for in, want := range map[string]string{"": "", "done": "", "DONE": "", " continue ": AfterReviewContinue} {
		got, err := NormalizeAfterReview(in)
		require.NoError(t, err, in)
		assert.Equal(t, want, got, in)
	}
	_, err := NormalizeAfterReview("later")
	assert.Error(t, err)
}
