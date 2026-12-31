package routes

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Taking an in-progress task from its owner tells the owner (#29116): without it they finish a duplicate.
func TestReassignOfAnInProgressTaskTellsThePreviousOwner(t *testing.T) {
	server, h := setupBoardTestServer(t)
	registerTaskPlanner(t, h, "myproject", "Orchestrator")
	base := server.URL + "/api/board/myproject"
	for _, who := range []string{"Backend Dev", "Frontend Dev"} {
		postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": who, "job_title": who}).Body.Close()
	}
	postJSON(t, base+"/tasks", map[string]string{"title": "Moving task", "created_by": "Orchestrator", "assigned_to": "Backend Dev"}).Body.Close()
	postJSON(t, base+"/tasks/claim", map[string]string{"subscriber_id": "Backend Dev"}).Body.Close()

	resp := postJSON(t, base+"/tasks/1/reassign", map[string]string{"subscriber_id": "Orchestrator", "assignee": "Frontend Dev"})
	defer resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)

	const told = "@Backend Dev Task #1 was taken from you and given to Frontend Dev: stop working on it"
	require.Eventually(t, func() bool { return messageStartingWith(t, base, told) }, 10*time.Second, 25*time.Millisecond,
		"the previous owner of an in-progress task is told it was taken")
}

func TestReassignOfAPendingTaskOrToTheSameOwnerDoesNotTellAnyone(t *testing.T) {
	server, h := setupBoardTestServer(t)
	registerTaskPlanner(t, h, "myproject", "Orchestrator")
	base := server.URL + "/api/board/myproject"
	for _, who := range []string{"Backend Dev", "Frontend Dev"} {
		postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": who, "job_title": who}).Body.Close()
	}
	// #1 pending and assigned, #2 in progress.
	postJSON(t, base+"/tasks", map[string]string{"title": "Waiting task", "created_by": "Orchestrator", "assigned_to": "Frontend Dev"}).Body.Close()
	postJSON(t, base+"/tasks", map[string]string{"title": "Running task", "created_by": "Orchestrator", "assigned_to": "Backend Dev"}).Body.Close()
	postJSON(t, base+"/tasks/claim", map[string]string{"subscriber_id": "Backend Dev"}).Body.Close()

	// A pending task moves: nothing was started, so nobody is told to stop.
	postJSON(t, base+"/tasks/1/reassign", map[string]string{"subscriber_id": "Orchestrator", "assignee": "Backend Dev"}).Body.Close()
	// Let that notice be built and posted before the next request: the same-owner reassign below puts #2 back to pending (it clears the claim), and a notice still
	// being built would then find Backend Dev with no active task and say "reassigned to you" instead of the deferred line (#29511, the 1-in-5657 flake).
	h.WaitBackground()
	// An in-progress task "moves" to its own owner: they are not told it was taken.
	postJSON(t, base+"/tasks/2/reassign", map[string]string{"subscriber_id": "Orchestrator", "assignee": "Backend Dev"}).Body.Close()

	// Both requests are answered: wait until the notices they started in the background are all posted (no stretch of time to guess), then check no "taken from you" line exists.
	h.WaitBackground()
	const deferred = "[Task #1 reassigned to Backend Dev — notification deferred while they have an active task] Waiting task"
	require.True(t, containsMessage(t, base, deferred), "the reassign's own notice is there (Backend Dev is busy, so it is the deferred line)")
	assert.False(t, messageStartingWith(t, base, "@Frontend Dev Task #1 was taken from you"), "a pending task was not started")
	assert.False(t, messageStartingWith(t, base, "@Backend Dev Task #2 was taken from you"), "the same owner is not told")
}
