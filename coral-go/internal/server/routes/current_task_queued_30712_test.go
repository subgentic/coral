package routes

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// #30712: the live list's current_task says what a queued task waits on (additive keys, each only when it applies), and never on a task in progress.
func TestCurrentTaskWithSaysWhatAQueuedTaskWaitsOn(t *testing.T) {
	sub := &board.Subscriber{Project: "alpha", SessionName: "dev-1", JobTitle: "Dev"}
	tasks := map[string]board.CurrentTask{board.CurrentTaskKey("alpha", "Dev"): {
		ID: 7, Title: "queued", Status: "pending", QueuedCount: 3, StartAfter: "2027-01-02T00:00:00Z",
		BlockedBy: []board.TaskRef{{ID: 5, Title: "first"}},
	}}
	m := currentTaskWith(tasks, sub, map[string]string{"dev-1": "mini"}).(map[string]any)
	assert.Equal(t, 3, m["queued_count"])
	assert.Equal(t, "2027-01-02T00:00:00Z", m["start_after"])
	assert.Equal(t, []board.TaskRef{{ID: 5, Title: "first"}}, m["blocked_by"])
	assert.Equal(t, "mini", m["waiting_resource"])

	plain := currentTaskFor(map[string]board.CurrentTask{board.CurrentTaskKey("alpha", "Dev"): {ID: 7, Title: "t", Status: "pending"}}, sub).(map[string]any)
	for _, k := range []string{"blocked_by", "start_after", "queued_count", "waiting_resource"} {
		assert.NotContains(t, plain, k, "absent when it does not apply")
	}

	running := currentTaskWith(map[string]board.CurrentTask{board.CurrentTaskKey("alpha", "Dev"): {ID: 7, Title: "t", Status: "in_progress", QueuedCount: 2}}, sub, map[string]string{"dev-1": "mini"}).(map[string]any)
	assert.NotContains(t, running, "waiting_resource")
	assert.NotContains(t, running, "queued_count")
}

// #30712: only an entry still in line counts as waiting; a hold does not.
func TestWaitingResourcesNamesOnlyAgentsInLine(t *testing.T) {
	h := &SessionsHandler{}
	assert.Nil(t, h.waitingResources(), "the queue is off")
	h.resourceQueue = func() []resourcequeue.Status {
		return []resourcequeue.Status{{
			Resource: resourcequeue.Resource{Key: "mini"},
			Holders:  []resourcequeue.Entry{{Claimant: resourcequeue.Claimant{Agent: "Holder"}, Granted: time.Now()}},
			Queue:    []resourcequeue.Entry{{Claimant: resourcequeue.Claimant{Agent: "Dev-1"}}},
		}}
	}
	got := h.waitingResources()
	assert.Equal(t, map[string]string{"dev-1": "mini"}, got)
}
