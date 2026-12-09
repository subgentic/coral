package background

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #25372: the periodic claim nudge names the waiting task's required outputs by exact name, read from the stored task (its cheap list read has no workflow).
func TestTheClaimNudgeNamesTheRequiredOutputs(t *testing.T) {
	n := newNudgeHarness(t, filepath.Join(t.TempDir(), "board.db"))
	ctx := context.Background()
	n.agent("Dev", "11111111-1111-1111-1111-111111111111")
	task, err := n.bs.CreateTaskWithOpts(ctx, "team", "Ship it", "", "high", "Operator", &board.CreateTaskOpts{Workflow: board.TaskWorkflow{RequiredOutputs: []string{"fix commit", "test report"}}}, "Dev")
	require.NoError(t, err)
	n.sig["11111111-1111-1111-1111-111111111111"] = agentSignal{Since: n.now.Add(-15 * time.Minute)}

	n.run(0)
	require.Len(t, n.sentTo("Dev"), 1)
	require.Equal(t, fmt.Sprintf("Dev: [Coral] #%d is assigned to you and waiting. Run 'coral-board task claim %d' to start it. Required outputs, by exact name: fix commit, test report.", task.ID, task.ID), n.sentTo("Dev")[0])
}
