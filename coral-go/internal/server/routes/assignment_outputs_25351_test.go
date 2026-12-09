package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board"
)

// Task #25351: an assignment names the task's required outputs by exact name and says where the command that completes it is; a task that asks for none says nothing of the kind.
func TestAnAssignmentNamesTheRequiredOutputsByExactName(t *testing.T) {
	t.Parallel()
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	registerTaskPlanner(t, h, "team", "Orchestrator")
	_, err := h.bs.Subscribe(ctx, "team", "dev", "Developer", "dev", nil, "all", false)
	require.NoError(t, err)

	with, err := h.bs.CreateTaskWithOpts(ctx, "team", "Ship it", "", "medium", "Orchestrator", &board.CreateTaskOpts{Workflow: board.TaskWorkflow{RequiredOutputs: []string{"fix commit", "test report"}}})
	require.NoError(t, err)
	for _, reassigned := range []bool{false, true} {
		msg := h.buildAssignmentNotification(ctx, "team", with, "dev", reassigned)
		require.Contains(t, msg, "Required outputs, by exact name: fix commit; test report.")
		require.Contains(t, msg, "'coral-board task detail "+itoa(with.ID)+"' prints the command that completes it")
	}

	without, err := h.bs.CreateTask(ctx, "team", "Plain", "", "medium", "Orchestrator", "")
	require.NoError(t, err)
	require.NotContains(t, h.buildAssignmentNotification(ctx, "team", without, "dev", false), "Required outputs")
}
