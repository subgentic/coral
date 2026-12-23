package routes

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28780: a reviewer's rejection wakes the author in the terminal. The "rejected by" line on the board is Coral Task Queue's, which is never an unread message for an agent, so an author whose turn
// had ended was never told.
func rejectRig(t *testing.T) (base string, mockTerm *mockSessionTerminal, authorSess, reviewerSess string, h *BoardHandler, taskID int64) {
	t.Helper()
	server, h := setupBoardTestServer(t)
	mockTerm = newMockTerminal()
	authorSess = "claude-00000006-3864-4864-8864-000000000006"
	reviewerSess = "claude-00000007-3864-4864-8864-000000000007"
	mockTerm.addSession(authorSess, "/tmp/author")
	mockTerm.addSession(reviewerSess, "/tmp/reviewer")
	h.SetTerminal(mockTerm)
	ctx := context.Background()
	for _, s := range []struct{ id, title, sess, mode string }{
		{"lead", "Orchestrator", "claude-00000005-3864-4864-8864-000000000005", "all"},
		{"worker", "Backend Dev", authorSess, "mentions"},
		{"sec", "Security Reviewer", reviewerSess, "mentions"},
	} {
		if s.id == "lead" {
			mockTerm.addSession(s.sess, "/tmp/lead")
		}
		_, err := h.bs.Subscribe(ctx, "rj", s.id, s.title, s.sess, nil, s.mode)
		require.NoError(t, err)
	}
	task, err := h.bs.CreateTask(ctx, "rj", "Fix the build", "", "medium", "lead", "worker")
	require.NoError(t, err)
	_, err = h.bs.ClaimTask(ctx, "rj", "worker", task.ID)
	require.NoError(t, err)
	base = fmt.Sprintf("%s/api/board/rj/tasks/%d/", server.URL, task.ID)
	call := func(action string, body map[string]any) {
		t.Helper()
		r := postJSON(t, base+action, body)
		defer r.Body.Close()
		require.Equal(t, 200, r.StatusCode, action)
	}
	call("submit-review", map[string]any{"subscriber_id": "worker", "reason": "review pending"})
	call("review", map[string]any{"subscriber_id": "lead", "reviewers": []string{"sec"}})
	return base, mockTerm, authorSess, reviewerSess, h, task.ID
}

func typedTo28780(m *mockSessionTerminal, sess string) []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.sent[sess]...)
}

func TestARejectedTaskWakesItsAuthor(t *testing.T) {
	base, term, author, _, _, id := rejectRig(t)
	before := len(typedTo28780(term, author))
	r := postJSON(t, base+"reject", map[string]any{"subscriber_id": "sec", "round": 1, "note": "the test does not cover the failure"})
	defer r.Body.Close()
	require.Equal(t, 200, r.StatusCode)

	got := typedTo28780(term, author)[before:]
	require.Len(t, got, 1, "the author is typed one line")
	assert.Equal(t, typedRejectedNudge(id, "Fix the build", "sec"), got[0])
	assert.Contains(t, got[0], "rejected by sec")
	assert.NotContains(t, got[0], "the test does not cover", "the reviewer's words are read in the task, never typed")
	assert.NotContains(t, got[0], "\n")
}

func TestAnApprovalDoesNotTypeTheRejectionLine(t *testing.T) {
	base, term, author, _, _, _ := rejectRig(t)
	r := postJSON(t, base+"approve", map[string]any{"subscriber_id": "sec", "round": 1, "note": "ok"})
	defer r.Body.Close()
	require.Equal(t, 200, r.StatusCode)
	for _, line := range typedTo28780(term, author) {
		assert.NotContains(t, line, "rejected by", "an approval never sends the rejection wake")
	}
}

func TestARejectionStillFreesTheReviewersNextTask(t *testing.T) {
	base, term, _, reviewer, h, _ := rejectRig(t)
	ctx := context.Background()
	next, err := h.bs.CreateTask(ctx, "rj", "Another review", "", "medium", "lead", "sec")
	require.NoError(t, err)
	r := postJSON(t, base+"reject", map[string]any{"subscriber_id": "sec", "round": 1, "note": "no"})
	defer r.Body.Close()
	require.Equal(t, 200, r.StatusCode)
	var found bool
	for _, line := range typedTo28780(term, reviewer) {
		if line == taskClaimNudge(next.ID, h.bs.TaskRequiredOutputs(ctx, next.ID)) {
			found = true
		}
	}
	assert.True(t, found, "the reviewer is still told of their next task: %v", typedTo28780(term, reviewer))
}
