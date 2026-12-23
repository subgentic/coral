package routes

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Pools 2 (goal #474): a task with no assignee waits in the Team pool and is routed to one free member; nobody is broadcast to.
func TestAnUnassignedTaskIsRoutedToOneFreeMemberQuietly(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "myproject", "Orchestrator")
	base := server.URL + "/api/board/myproject"
	terminal := newMockTerminal()
	const a, b = "claude-00000003-3864-4864-8864-000000000003", "claude-00000004-3864-4864-8864-000000000004"
	terminal.addSession(a, "/tmp/a")
	terminal.addSession(b, "/tmp/b")
	handler.SetTerminal(terminal)
	postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": "Dev A", "job_title": "Developer", "session_name": a}).Body.Close()
	postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": "Dev B", "job_title": "Developer", "session_name": b}).Body.Close()

	resp := postJSON(t, base+"/tasks", map[string]any{"title": "Pooled work", "created_by": "Orchestrator"})
	resp.Body.Close()
	require.Equal(t, http.StatusCreated, resp.StatusCode)
	require.Eventually(t, func() bool { return anyMessageContaining(t, base, "routed from pool Team") }, 5*time.Second, 25*time.Millisecond)
	assert.False(t, anyMessageContaining(t, base, "@notify-all"), "no broadcast")
	task, err := handler.bs.GetTask(t.Context(), "myproject", 1)
	require.NoError(t, err)
	require.NotNil(t, task.AssignedTo)
	assert.Contains(t, []string{"Dev A", "Dev B"}, *task.AssignedTo, "exactly one member")
	owner, other := a, b
	if *task.AssignedTo == "Dev B" {
		owner, other = b, a
	}
	assert.NotEmpty(t, terminal.sentTo(owner), "the chosen member is nudged")
	assert.Empty(t, terminal.sentTo(other), "the other member is not typed at")
}

// Rule 3: with no free member the task waits with no @notify-all and no terminal typing; it is routed when a member completes their task.
func TestAPoolTaskWaitsQuietlyThenGoesToTheMemberWhoFreesUp(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "myproject", "Orchestrator")
	base := server.URL + "/api/board/myproject"
	terminal := newMockTerminal()
	const a = "claude-00000003-3864-4864-8864-000000000003"
	terminal.addSession(a, "/tmp/a")
	handler.SetTerminal(terminal)
	postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": "Dev A", "job_title": "Developer", "session_name": a}).Body.Close()
	resp := postJSON(t, base+"/tasks", map[string]any{"title": "Busy work", "created_by": "Orchestrator", "assigned_to": "Dev A"})
	resp.Body.Close()
	resp = postJSON(t, base+"/tasks/claim", map[string]any{"subscriber_id": "Dev A", "task_id": 1})
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	// Task #1's own "available" notice is typed asynchronously, so a count taken now races it (4 of 20 runs failed, #28743): what must not appear is a notice about the waiting task #2.
	typedAboutTask2 := func() bool {
		for _, m := range terminal.sentTo(a) {
			if strings.Contains(m, "Task #2") {
				return true
			}
		}
		return false
	}

	resp = postJSON(t, base+"/tasks", map[string]any{"title": "Waiting work", "created_by": "Orchestrator"})
	resp.Body.Close()
	require.Equal(t, http.StatusCreated, resp.StatusCode)
	require.Eventually(t, func() bool { return anyMessageContaining(t, base, "waiting in pool Team") }, 5*time.Second, 25*time.Millisecond)
	assert.False(t, anyMessageContaining(t, base, "@notify-all"))
	assert.False(t, typedAboutTask2(), "no terminal typing about task #2 while it waits")
	task, err := handler.bs.GetTask(t.Context(), "myproject", 2)
	require.NoError(t, err)
	assert.Nil(t, task.AssignedTo)

	resp = postJSON(t, base+"/tasks/1/complete", map[string]any{"subscriber_id": "Dev A"})
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	require.Eventually(t, func() bool {
		tk, err := handler.bs.GetTask(t.Context(), "myproject", 2)
		return err == nil && tk.AssignedTo != nil && *tk.AssignedTo == "Dev A"
	}, 5*time.Second, 25*time.Millisecond, "routed the moment the member freed up")
	assert.True(t, anyMessageContaining(t, base, "routed from pool Team"))
}

// A task made with a pool name goes to that pool; an unknown pool, or a pool with an assignee, is refused.
func TestATaskCanNameItsPool(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "myproject", "Orchestrator")
	base := server.URL + "/api/board/myproject"
	postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": "Dev A", "job_title": "Developer", "session_name": "claude-00000003-3864-4864-8864-000000000003"}).Body.Close()
	p, err := handler.bs.CreatePool(t.Context(), "myproject", "Backend")
	require.NoError(t, err)

	resp := postJSON(t, base+"/tasks", map[string]any{"title": "x", "created_by": "Orchestrator", "pool": "backend"})
	resp.Body.Close()
	require.Equal(t, http.StatusCreated, resp.StatusCode)
	task, err := handler.bs.GetTask(t.Context(), "myproject", 1)
	require.NoError(t, err)
	require.NotNil(t, task.PoolID)
	assert.Equal(t, p.ID, *task.PoolID)
	assert.Nil(t, task.AssignedTo, "Backend has no members: it waits")

	for _, body := range []map[string]any{{"title": "y", "created_by": "Orchestrator", "pool": "Nope"}, {"title": "z", "created_by": "Orchestrator", "pool": "Backend", "assigned_to": "Dev A"}} {
		resp = postJSON(t, base+"/tasks", body)
		resp.Body.Close()
		assert.Equal(t, http.StatusBadRequest, resp.StatusCode, strings.TrimSpace(body["title"].(string)))
	}
}
