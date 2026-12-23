package routes

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28796: a task that continues after review wakes its author in the terminal when every reviewer approves; Coral Task Queue's line is never an unread message for an agent.
func TestAnApprovedTaskThatContinuesWakesItsAuthor(t *testing.T) {
	server, h := setupBoardTestServer(t)
	term := newMockTerminal()
	author := "claude-00000006-3864-4864-8864-000000000006"
	reviewer := "claude-00000007-3864-4864-8864-000000000007"
	lead := "claude-00000005-3864-4864-8864-000000000005"
	for _, s := range []string{author, reviewer, lead} {
		term.addSession(s, "/tmp/x")
	}
	h.SetTerminal(term)
	ctx := context.Background()
	for _, s := range []struct{ id, title, sess, mode string }{{"lead", "Orchestrator", lead, "all"}, {"worker", "Backend Dev", author, "mentions"}, {"sec", "Security Reviewer", reviewer, "mentions"}} {
		_, err := h.bs.Subscribe(ctx, "rj", s.id, s.title, s.sess, nil, s.mode)
		require.NoError(t, err)
	}
	boardURL := fmt.Sprintf("%s/api/board/rj", server.URL)
	code, out := postCode(t, boardURL+"/tasks", map[string]any{"title": "Fix the build", "subscriber_id": "lead", "assigned_to": "worker", "workflow": map[string]any{"after_review": "continue"}})
	require.Equal(t, 201, code, "%v", out)
	id := int64(out["id"].(float64))
	_, err := h.bs.ClaimTask(ctx, "rj", "worker", id)
	require.NoError(t, err)
	base := fmt.Sprintf("%s/tasks/%d/", boardURL, id)
	for _, c := range []struct {
		action string
		body   map[string]any
	}{{"submit-review", map[string]any{"subscriber_id": "worker", "reason": "review pending"}}, {"review", map[string]any{"subscriber_id": "lead", "reviewers": []string{"sec"}}}} {
		code, out = postCode(t, base+c.action, c.body)
		require.Equal(t, 200, code, "%s %v", c.action, out)
	}
	before := len(typedTo28780(term, author))
	code, out = postCode(t, base+"approve", map[string]any{"subscriber_id": "sec", "round": 1, "note": "the secret note"})
	require.Equal(t, 200, code, "%v", out)
	require.Equal(t, true, out["continued"])

	got := typedTo28780(term, author)[before:]
	require.Len(t, got, 1, "the author is typed one line")
	assert.Equal(t, typedContinuedNudge(id, "Fix the build", "sec"), got[0])
	assert.NotContains(t, got[0], "the secret note", "the reviewer's words are read in the task, never typed")
	assert.NotContains(t, got[0], "\n")
}
