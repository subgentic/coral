package routes

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25916: a task made with --after-review continue is given back to its author, in progress, when every reviewer approves; the author is told, and the approval is recorded.
func TestAnApprovedTaskThatContinuesGoesBackToItsAuthor(t *testing.T) {
	base, h, first := reviewTeam(t, "team", true)
	ctx := context.Background()
	_, err := h.bs.CompleteTask(ctx, "team", first.ID, "worker", nil) // the author's slot is free for this one
	require.NoError(t, err)
	boardURL := strings.TrimSuffix(base(0, "x"), "/tasks/0/x")

	code, out := postCode(t, boardURL+"/tasks", map[string]any{"title": "Push after review", "subscriber_id": "lead", "assigned_to": "worker", "workflow": map[string]any{"after_review": "sideways"}})
	assert.Equal(t, http.StatusBadRequest, code, "%v", out)
	assert.Equal(t, "bad_after_review", out["code"])

	code, out = postCode(t, boardURL+"/tasks", map[string]any{"title": "Push after review", "subscriber_id": "lead", "assigned_to": "worker", "workflow": map[string]any{"after_review": "continue"}})
	require.Equal(t, http.StatusCreated, code, "%v", out)
	id := int64(out["id"].(float64))
	_, err = h.bs.ClaimTask(ctx, "team", "worker", id)
	require.NoError(t, err)
	submit(t, base, id)
	code, out = postCode(t, base(id, "review"), map[string]any{"subscriber_id": "lead", "reviewers": []string{"Security Reviewer"}})
	require.Equal(t, http.StatusOK, code, "%v", out)

	code, out = postCode(t, base(id, "approve"), map[string]any{"subscriber_id": "Security Reviewer", "note": "fine"})
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, false, out["completed"])
	assert.Equal(t, true, out["continued"])
	got, err := h.bs.GetTask(ctx, "team", id)
	require.NoError(t, err)
	assert.Equal(t, "in_progress", got.Status, "approval means continue, not done")
	assert.Equal(t, "worker", *got.AssignedTo)
	assert.Equal(t, "approved", got.Workflow.ReviewRounds[0].Result)
	require.Eventually(t, func() bool {
		return boardMessagesContain(t, boardURL, fmt.Sprintf("@worker [Task #%d approved by Security Reviewer] every reviewer approved; it continues after review, so it is back with you in progress", id))
	}, 2*time.Second, 50*time.Millisecond, "the author is told")
	require.Eventually(t, func() bool {
		return boardMessagesContain(t, boardURL, fmt.Sprintf("@lead [Task #%d approved by Security Reviewer] it continues after review: back with worker in progress, not completed", id))
	}, 2*time.Second, 50*time.Millisecond, "the orchestrator is told")

	code, out = postCode(t, base(id, "complete"), map[string]any{"subscriber_id": "worker", "message": "pushed"})
	require.Equal(t, http.StatusOK, code, "%v", out)
	got, err = h.bs.GetTask(ctx, "team", id)
	require.NoError(t, err)
	assert.Equal(t, "completed", got.Status, "the author completes it after the steps planned after review")
}
