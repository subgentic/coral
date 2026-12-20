package routes

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28339: task-claimed notices persist with skip_notify=true and do not wake the
// Orchestrator solo, while actionable submit-review notices stay skip_notify=false and count unread.
func TestTaskClaimNoticeSetsSkipNotifyAndReviewNoticeWakes(t *testing.T) {
	ctx := context.Background()
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "myproject", "Orchestrator")
	base := server.URL + "/api/board/myproject"

	_, err := handler.bs.Subscribe(ctx, "myproject", "Orchestrator", "Orchestrator", "sess-orch", nil, "all", true)
	require.NoError(t, err)
	postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": "Frontend Dev", "job_title": "Frontend Dev"}).Body.Close()

	resp := postJSON(t, base+"/tasks", map[string]any{
		"title":       "Quiet claim check",
		"created_by":  "Orchestrator",
		"assigned_to": "Frontend Dev",
	})
	resp.Body.Close()
	require.Equal(t, http.StatusCreated, resp.StatusCode)

	// Drain any creation notices so Orchestrator starts clean at 0 unread.
	_, err = handler.bs.ReadMessages(ctx, "myproject", "Orchestrator", 50)
	require.NoError(t, err)

	resp = postJSON(t, base+"/tasks/claim", map[string]any{"subscriber_id": "Frontend Dev", "task_id": 1})
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)

	var claimMsgSkip bool
	require.Eventually(t, func() bool {
		msgs, listErr := handler.bs.ListMessages(ctx, "myproject", 50, 0, 0)
		if listErr != nil {
			return false
		}
		for _, m := range msgs {
			if strings.Contains(m.Content, "[Task #1 claimed by Frontend Dev]") {
				claimMsgSkip = m.SkipNotify
				return true
			}
		}
		return false
	}, 5*time.Second, 25*time.Millisecond)
	assert.True(t, claimMsgSkip, "task-claimed notice must be stored with skip_notify=true")

	unread, err := handler.bs.CheckUnread(ctx, "myproject", "Orchestrator")
	require.NoError(t, err)
	assert.Equal(t, 0, unread, "task-claimed notice must not wake Orchestrator")

	// Submitting for review posts an actionable notice (skip_notify=false) that counts unread.
	resp = postJSON(t, base+"/tasks/1/submit-review", map[string]any{
		"subscriber_id": "Frontend Dev",
		"reason":        "ready",
		"message":       "Ready for review",
	})
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)

	var reviewMsgSkip bool
	require.Eventually(t, func() bool {
		msgs, listErr := handler.bs.ListMessages(ctx, "myproject", 50, 0, 0)
		if listErr != nil {
			return false
		}
		for _, m := range msgs {
			if strings.Contains(m.Content, "[Task #1 in review]") {
				reviewMsgSkip = m.SkipNotify
				return true
			}
		}
		return false
	}, 5*time.Second, 25*time.Millisecond)
	assert.False(t, reviewMsgSkip, "submit-review notice must remain waking (skip_notify=false)")

	unread, err = handler.bs.CheckUnread(ctx, "myproject", "Orchestrator")
	require.NoError(t, err)
	assert.GreaterOrEqual(t, unread, 1, "submit-review notice must count as unread for Orchestrator")
}
