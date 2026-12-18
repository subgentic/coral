package board

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A resubmit that names the commit a reviewer rejected is refused (#18135): #17069 went to round 4 at the commit round 3 had rejected, and
// a reviewer spent a round finding out nothing had changed.
func TestAResubmitAtTheRejectedCommitIsRefused(t *testing.T) {
	e := newPoolEnv(t, map[string][]string{"RevA": {}})
	task, err := e.s.CreateTask(e.ctx, "team", "Head check", "", "medium", "Lead", "Dev")
	require.NoError(t, err)
	_, err = e.s.ClaimTask(e.ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	arts := []TaskArtifact{{Name: "out", Content: "x", Revision: "r1"}}
	submit := func(head string) error {
		_, err := e.s.SubmitCompletionReviewAtHead(e.ctx, "team", task.ID, "Dev", "c", "success", "ready", arts, nil, "", head)
		return err
	}
	require.NoError(t, submit("3922878e7c1f"))
	_, _, err = e.s.HandToOrchestrator(e.ctx, "team", task.ID, "Dev")
	require.NoError(t, err)
	_, _, err = e.s.DelegateReview(e.ctx, "team", task.ID, "Lead", []string{"RevA"})
	require.NoError(t, err)
	_, err = e.s.RejectReview(e.ctx, "team", task.ID, "RevA", "fix it", 1)
	require.NoError(t, err)

	err = submit("3922878e7c")
	require.Error(t, err, "the same commit, short form")
	assert.Contains(t, err.Error(), "this is the commit that was rejected")
	assert.Contains(t, err.Error(), "push the fix first")
	err = submit("")
	require.Error(t, err, "no head named")
	assert.Contains(t, err.Error(), "name the commit you are submitting")
	require.NoError(t, submit("aaaaaaaaaaaa"), "a new commit goes through")
}

// A task whose first submit named no head is never checked: nothing older than this rule is refused.
func TestAResubmitIsNotCheckedWhenNoHeadWasRecorded(t *testing.T) {
	e := newPoolEnv(t, map[string][]string{"RevA": {}})
	id, _ := e.submit("Dev", "No head", nil, 1)
	e.claim("RevA")
	_, err := e.s.RejectReview(e.ctx, "team", id, "RevA", "fix it", 1)
	require.NoError(t, err)
	_, err = e.s.SubmitCompletionReviewAtHead(e.ctx, "team", id, "Dev", "c", "success", "again", []TaskArtifact{{Name: "out", Content: "y", Revision: "r2"}}, nil, "", "")
	require.NoError(t, err)
}

// A head that is not a commit id (7 to 64 hex characters) is refused at the first submit (#18457): a stored word would make a later unchanged resubmit pass or fail for the wrong reason.
func TestASubmitHeadMustBeACommitId(t *testing.T) {
	e := newPoolEnv(t, map[string][]string{"RevA": {}})
	task, err := e.s.CreateTask(e.ctx, "team", "Head shape", "", "medium", "Lead", "Dev")
	require.NoError(t, err)
	_, err = e.s.ClaimTask(e.ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	arts := []TaskArtifact{{Name: "out", Content: "x", Revision: "r1"}}
	submit := func(head string) error {
		_, err := e.s.SubmitCompletionReviewAtHead(e.ctx, "team", task.ID, "Dev", "c", "success", "ready", arts, nil, "", head)
		return err
	}
	for _, bad := range []string{"main", "abc123", "3922878e7c1g", "HEAD~1", "3922878e 7c1f", strings.Repeat("a", 65)} {
		err := submit(bad)
		require.Error(t, err, bad)
		assert.Contains(t, err.Error(), "7 to 64 hex characters", bad)
	}
	require.NoError(t, submit(strings.Repeat("A", 64)), "a full 64-hex id, upper case")
}

// #27363: a submit whose request ended after the evidence was recorded and before the task was handed on (a client timeout) left the task unable to be submitted again: "evidence is already recorded and immutable".
// The author's own un-handed-on evidence can be sent again or replaced; the commit the last round rejected is still refused; a stranger's submit and evidence that was handed on stay immutable.
func TestAnAuthorCanSubmitAgainWhenTheLastSubmitWasNeverHandedOn(t *testing.T) {
	e := newPoolEnv(t, map[string][]string{"RevA": {}})
	task, err := e.s.CreateTask(e.ctx, "team", "Timed out", "", "medium", "Lead", "Dev")
	require.NoError(t, err)
	_, err = e.s.ClaimTask(e.ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	arts := []TaskArtifact{{Name: "out", Content: "x", Revision: "r1"}}
	submit := func(who, head string) error {
		_, err := e.s.SubmitCompletionReviewAtHead(e.ctx, "team", task.ID, who, "c", "success", "ready", arts, nil, "", head)
		return err
	}
	require.NoError(t, submit("Dev", "3922878e7c1f"))
	_, _, err = e.s.HandToOrchestrator(e.ctx, "team", task.ID, "Dev")
	require.NoError(t, err)
	_, _, err = e.s.DelegateReview(e.ctx, "team", task.ID, "Lead", []string{"RevA"})
	require.NoError(t, err)
	_, err = e.s.RejectReview(e.ctx, "team", task.ID, "RevA", "fix it", 1)
	require.NoError(t, err)

	// the resubmit's request ends after the evidence is recorded: no hand-over
	require.NoError(t, submit("Dev", "bbbbbbbbbbbb"))
	// the same sent again: it is the same candidate, not a second one
	require.NoError(t, submit("Dev", "bbbbbbbbbbbb"), "the same submit again, never handed on")
	// release and delegate say the same thing of this state
	_, err = e.s.ReleaseTask(e.ctx, "team", task.ID, true)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "so it is not in review")
	_, _, err = e.s.DelegateReview(e.ctx, "team", task.ID, "Lead", []string{"RevA"})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "so it is not in review")
	// a task that is neither in progress nor pending is not told to submit again
	setStatus := func(status string) {
		_, err := e.s.db.ExecContext(e.ctx, "UPDATE board_tasks SET status = ? WHERE id = ?", status, task.ID)
		require.NoError(t, err)
	}
	var was string
	require.NoError(t, e.s.db.GetContext(e.ctx, &was, "SELECT status FROM board_tasks WHERE id = ?", task.ID))
	for _, status := range []string{"blocked", "completed"} {
		setStatus(status)
		_, err = e.s.ReleaseTask(e.ctx, "team", task.ID, true)
		require.Error(t, err)
		assert.NotContains(t, err.Error(), "so it is not in review", status)
		_, _, err = e.s.DelegateReview(e.ctx, "team", task.ID, "Lead", []string{"RevA"})
		require.Error(t, err)
		assert.NotContains(t, err.Error(), "so it is not in review", status)
	}
	setStatus(was)
	// the commit the round rejected is still refused, as is naming none
	err = submit("Dev", "3922878e7c1f")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "this is the commit that was rejected")
	require.Error(t, submit("Dev", ""))
	// a new commit replaces it
	require.NoError(t, submit("Dev", "cccccccccccc"))
	// someone else's submit does not replace the author's evidence
	err = submit("RevA", "dddddddddddd")
	require.Error(t, err)
	// and the hand-over then works and reopens the reviewers' round
	_, reopened, err := e.s.HandToOrchestrator(e.ctx, "team", task.ID, "Dev")
	require.NoError(t, err)
	require.NotNil(t, reopened, "the same reviewers have the next round")
	assert.Equal(t, 2, reopened.Round)
	// once handed on the evidence is immutable again
	err = submit("Dev", "eeeeeeeeeeee")
	require.Error(t, err)
}

// #27363: without a commit named, only the very same submission goes through again; other words stay refused, so of concurrent submits one records the candidate.
func TestAHeadlessSubmitAgainIsOnlyTheSameSubmission(t *testing.T) {
	e := newPoolEnv(t, map[string][]string{"RevA": {}})
	task, err := e.s.CreateTask(e.ctx, "team", "Headless", "", "medium", "Lead", "Dev")
	require.NoError(t, err)
	_, err = e.s.ClaimTask(e.ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	submit := func(message string) error {
		_, err := e.s.SubmitCompletionReview(e.ctx, "team", task.ID, "Dev", message, "success", "ready", []TaskArtifact{{Name: "out", Content: "x", Revision: "r1"}})
		return err
	}
	require.NoError(t, submit("done"))
	require.NoError(t, submit("done"), "the same submission again")
	err = submit("done differently")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "immutable")
}
