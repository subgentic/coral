package background

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board"
)

// Task #28339: skip_notify system posts (Coral Merges auto-batch-add, Task claimed) persist to
// the board without triggering a standalone BoardNotifier wakeup, while actionable system
// notices (review, approval/rejection, health monitor, merge conflict/failure) wake immediately.
func TestBoardNotifier_SkipNotifyDoesNotTriggerStandaloneWakeup(t *testing.T) {
	ctx := context.Background()
	bs := testBoardStore(t)
	rt := &mockRuntime{}

	n := NewBoardNotifier(bs, rt, time.Second)
	n.SetIsPausedFn(func(string) bool { return false })

	_, err := bs.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "claude-orch-1111", nil, "all", true)
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "team", "Reviewer", "Reviewer", "claude-rev-2222", nil, "mentions", false)
	require.NoError(t, err)

	n.SetDiscoverFn(func(context.Context) ([]AgentInfo, error) {
		return []AgentInfo{
			{
				AgentName:   "orchestrator-agent",
				AgentType:   "claude",
				SessionID:   "orch-1111",
				DisplayName: "Orchestrator",
			},
		}, nil
	})

	// Seed baseline with 0 unread.
	require.NoError(t, n.RunOnce(ctx))
	require.Empty(t, rt.sent)

	// 1. Low-priority skip_notify confirmation posts must NOT trigger a wakeup.
	_, err = bs.PostSystemDefusedMessageSilent(ctx, "team", "Coral Merges", "[Coral] Coral added task #99 to merge batch 2 (found on main, matched commit)", nil)
	require.NoError(t, err)
	_, err = bs.PostSystemDefusedMessage(board.WithSkipNotify(ctx), "team", "Coral Task Queue", "[Task #99 claimed by Frontend Dev] Fix bug", nil)
	require.NoError(t, err)

	require.NoError(t, n.RunOnce(ctx))
	assert.Empty(t, rt.sent, "skip_notify confirmation posts must not trigger standalone BoardNotifier wakeup")

	// Messages are persisted in board history.
	all, err := bs.ListMessages(ctx, "team", 20, 0, 0)
	require.NoError(t, err)
	require.Len(t, all, 2)
	assert.True(t, all[0].SkipNotify)
	assert.True(t, all[1].SkipNotify)

	// 2. Actionable system notice ([Task #99 in review]) wakes immediately.
	_, err = bs.PostSystemDefusedMessage(ctx, "team", "Coral Task Queue", "@Orchestrator [Task #99 in review] Fix bug — Ready", nil)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))
	require.Len(t, rt.sent, 1, "review notice must wake orchestrator immediately")

	// Orchestrator reads and sees both the queued Coral Merges confirmation and the review notice.
	readMsgs, err := bs.ReadMessages(ctx, "team", "Orchestrator", 20)
	require.NoError(t, err)
	require.Len(t, readMsgs, 2)
	assert.Contains(t, readMsgs[0].Content, "added task #99 to merge batch 2")
	assert.Contains(t, readMsgs[1].Content, "[Task #99 in review]")
	require.NoError(t, n.RunOnce(ctx)) // clears notified state on 0 unread

	// 3. Actionable merge failure / conflict notice wakes immediately.
	rt.sent = nil
	_, err = bs.PostSystemDefusedMessage(ctx, "team", "Coral Merges", "[Coral] Coral sent task #99 back out of the merge queue: merge conflict on main", nil)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))
	require.Len(t, rt.sent, 1, "merge conflict/failure notice must wake immediately")
	_, err = bs.ReadMessages(ctx, "team", "Orchestrator", 20)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))

	// 4. Actionable Health Monitor notice wakes immediately.
	rt.sent = nil
	_, err = bs.PostSystemMessage(ctx, "team", "Coral Health Monitor", "@Orchestrator task #99 stalled", nil)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))
	require.Len(t, rt.sent, 1, "Coral Health Monitor notice must wake immediately")
	_, err = bs.ReadMessages(ctx, "team", "Orchestrator", 20)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))

	// 5. Actionable approval/rejection notices wake immediately.
	rt.sent = nil
	_, err = bs.PostMessage(ctx, "team", "Reviewer", "@Orchestrator [Task #99 approved] LGTM", nil)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))
	require.Len(t, rt.sent, 1, "approval notice must wake immediately")
	_, err = bs.ReadMessages(ctx, "team", "Orchestrator", 20)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))

	rt.sent = nil
	_, err = bs.PostMessage(ctx, "team", "Reviewer", "@Orchestrator [Task #99 rejected] Needs fix", nil)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))
	require.Len(t, rt.sent, 1, "rejection notice must wake immediately")
}
