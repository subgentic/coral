package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28339: internal skip_notify system posts are persisted to board history and visible on
// the next ReadMessages, while skipping unread counts, LatestUnreadMessageID, UnreadForSessions,
// GetAllUnreadStates, and PeekCounted. Non-system posts cannot use skip_notify.
func TestSkipNotifySystemPostPersistsWithoutCountingUnread(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()

	_, err := s.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "sess-orch", nil, "all", true)
	require.NoError(t, err)
	_, err = s.Subscribe(ctx, "team", "Frontend Dev", "Frontend Dev", "sess-dev", nil, "mentions", false)
	require.NoError(t, err)

	// Silent system post (Coral Merges auto-batch-add) persists with SkipNotify=true.
	m1, err := s.PostSystemDefusedMessageSilent(ctx, "team", "Coral Merges", "[Coral] Coral added task #42 to merge batch 1 (found on main, @Frontend Dev)", nil)
	require.NoError(t, err)
	assert.True(t, m1.SkipNotify)

	// Silent system post via WithSkipNotify context (Task claimed).
	m2, err := s.PostSystemDefusedMessage(WithSkipNotify(ctx), "team", "Coral Task Queue", "[Task #42 claimed by Frontend Dev] Fix bug", nil)
	require.NoError(t, err)
	assert.True(t, m2.SkipNotify)

	// Unread counts, latest unread ID, batch unread, and PeekCounted all stay at 0.
	nOrch, err := s.CheckUnread(ctx, "team", "Orchestrator")
	require.NoError(t, err)
	assert.Equal(t, 0, nOrch, "skip_notify system posts must not count as unread for receive-all orchestrator")

	nDev, err := s.CheckUnread(ctx, "team", "Frontend Dev")
	require.NoError(t, err)
	assert.Equal(t, 0, nDev, "skip_notify system posts must not count as unread for mentions-mode member")

	latestOrch, err := s.LatestUnreadMessageID(ctx, "team", "Orchestrator")
	require.NoError(t, err)
	assert.Equal(t, int64(0), latestOrch)

	states, err := s.GetAllUnreadStates(ctx)
	require.NoError(t, err)
	assert.Equal(t, 0, states["sess-orch"].Count)
	assert.Equal(t, int64(0), states["sess-orch"].LatestID)
	assert.Equal(t, 0, states["sess-dev"].Count)

	batch, err := s.UnreadForSessions(ctx, []string{"sess-orch", "sess-dev"})
	require.NoError(t, err)
	assert.Equal(t, 0, batch["sess-orch"].Unread)
	assert.Equal(t, 0, batch["sess-dev"].Unread)

	peeked, err := s.PeekCounted(ctx, "team", "Orchestrator", 20)
	require.NoError(t, err)
	assert.Empty(t, peeked)

	// Persisted in board history AND visible on Orchestrator's next coral-board read.
	all, err := s.ListMessages(ctx, "team", 20, 0, 0)
	require.NoError(t, err)
	require.Len(t, all, 2)
	assert.True(t, all[0].SkipNotify)
	assert.True(t, all[1].SkipNotify)

	readOrch, err := s.ReadMessages(ctx, "team", "Orchestrator", 20)
	require.NoError(t, err)
	require.Len(t, readOrch, 1, "Coral Merges auto-batch-add is still visible on next plain read")
	assert.Contains(t, readOrch[0].Content, "added task #42 to merge batch 1")
	assert.True(t, readOrch[0].SkipNotify)

	// Non-system posts cannot bypass notifications even if WithSkipNotify is on ctx.
	agentMsg, err := s.PostMessage(WithSkipNotify(ctx), "team", "Frontend Dev", "@Orchestrator please check", nil)
	require.NoError(t, err)
	assert.False(t, agentMsg.SkipNotify, "non-system post must ignore WithSkipNotify")
	nOrch, err = s.CheckUnread(ctx, "team", "Orchestrator")
	require.NoError(t, err)
	assert.Equal(t, 1, nOrch, "ordinary agent post still counts as unread")

	// Actionable system posts (without WithSkipNotify) still count as unread.
	_, err = s.ReadMessages(ctx, "team", "Orchestrator", 20)
	require.NoError(t, err)
	_, err = s.PostSystemDefusedMessage(ctx, "team", "Coral Task Queue", "@Orchestrator [Task #42 in review] Fix bug — Ready", nil)
	require.NoError(t, err)
	_, err = s.PostSystemMessage(ctx, "team", "Coral Health Monitor", "@Orchestrator task #42 stalled", nil)
	require.NoError(t, err)
	_, err = s.PostSystemDefusedMessage(ctx, "team", "Coral Merges", "[Coral] Coral task #42 is not found in a release: v1.5 does not hold it", nil)
	require.NoError(t, err)
	nOrch, err = s.CheckUnread(ctx, "team", "Orchestrator")
	require.NoError(t, err)
	assert.Equal(t, 3, nOrch, "review, health, and merge failure notices must all count as unread")
}
