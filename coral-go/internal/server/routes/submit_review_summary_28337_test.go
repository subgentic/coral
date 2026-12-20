package routes

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #28337: submit-review carries the author's summary cleanly into both the
// [Task #N in review] board notice (single-line, bystander-safe) and task detail
// (full multi-line completion_review.message) so authors do not need a duplicate post.
func TestSubmitReviewNoticeIncludesMessageSummaryAndTaskDetailPreservesFullMessage(t *testing.T) {
	base, h, _ := tagsBoard(t, "revmsg")
	ctx := context.Background()
	task, err := h.bs.CreateTask(ctx, "revmsg", "Coalesce board bursts", "", "medium", "lead", "worker")
	require.NoError(t, err)
	_, err = h.bs.ClaimTask(ctx, "revmsg", "worker", task.ID)
	require.NoError(t, err)

	summary := "Commit abc1234 on origin/feat-28337.\n1. Root cause: Docs Writer: back-to-back wakeups.\n2. Tests: ok github.com/subgentic/coral/cmd/coral-board 1.2s"
	code, out := postCode(t, base(task.ID, "submit-review"), map[string]any{
		"subscriber_id": "worker",
		"reason":        "ready for review",
		"message":       summary,
		"artifacts":     []board.TaskArtifact{{Name: "report", Content: "done"}},
	})
	require.Equal(t, http.StatusOK, code, "%v", out)
	h.WaitBackground()

	noOneTagged(t, h, "revmsg", "submit-review message summary must not tag bystanders")
	text := readable(t, h, "revmsg")
	assert.Contains(t, text, fmt.Sprintf("[Task #%d in review]", task.ID))
	assert.Contains(t, text, "Commit abc1234 on origin/feat-28337.")
	assert.Contains(t, text, "Tests: ok github.com/subgentic/coral/cmd/coral-board 1.2s")

	got, err := h.bs.GetTask(ctx, "revmsg", task.ID)
	require.NoError(t, err)
	require.NotNil(t, got.Workflow.CompletionReview)
	assert.Equal(t, summary, got.Workflow.CompletionReview.Message, "task detail keeps the full multi-line message")
}
