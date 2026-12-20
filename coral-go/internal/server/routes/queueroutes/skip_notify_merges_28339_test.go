package queueroutes

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #28339: Coral Merges auto-batch-add confirmations persist to the board with skip_notify=true
// so they do not wake the Orchestrator solo, while merge-queue failure/not-found notices keep
// skip_notify=false and count as unread.
func TestCoralMergesAutoBatchAddSetsSkipNotify(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)

	_, err := e.bs.Subscribe(ctx, "mt", "Orchestrator", "Orchestrator", "sess-orch", nil, "all", true)
	require.NoError(t, err)

	// Open release batch via git branch first, then drain Orchestrator's cursor so only
	// the subsequent auto-batch-add notice is evaluated.
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	e.h.ReconcileBatches(ctx)
	bt := e.batch(t, q, "v2.1.32")
	require.NotNil(t, bt)
	_, err = e.bs.ReadMessages(ctx, "mt", "Orchestrator", 50)
	require.NoError(t, err)

	// Approve a commit already on release/v2.1.32 -> auto-batch-add via merge_auto.go.
	approvedSHA := mergesCommit(t, e.repo, "feature.txt")
	taskID := e.approve(t, "Auto-added task", approvedSHA)
	e.h.ReconcileBatches(ctx)

	msgs, err := e.bs.ListMessages(ctx, "mt", 50, 0, 0)
	require.NoError(t, err)
	var foundAutoAdd *board.Message
	for i := range msgs {
		if msgs[i].SubscriberID == "Coral Merges" && strings.Contains(msgs[i].Content, "added task #") {
			foundAutoAdd = &msgs[i]
		}
	}
	require.NotNil(t, foundAutoAdd, "expected Coral Merges auto-batch-add notice in board history")
	assert.True(t, foundAutoAdd.SkipNotify, "auto-batch-add notice must set skip_notify=true")

	unread, err := e.bs.CheckUnread(ctx, "mt", "Orchestrator")
	require.NoError(t, err)
	assert.Equal(t, 0, unread, "auto-batch-add confirmation must not count as unread for Orchestrator")

	// Still visible on Orchestrator's next coral-board read!
	readMsgs, err := e.bs.ReadMessages(ctx, "mt", "Orchestrator", 50)
	require.NoError(t, err)
	require.Len(t, readMsgs, 1)
	assert.Contains(t, readMsgs[0].Content, "added task #")

	// Also verify planned-release auto-batch-add path (merge_release_label.go).
	mergesGit(t, e.repo, "checkout", "-q", "main")
	plannedSHA := mergesCommit(t, e.repo, "planned.txt")
	plannedID := e.approve(t, "Planned task", plannedSHA)
	require.NoError(t, e.bs.SetTargetRelease(ctx, "mt", plannedID, "v2.1.32", "Orchestrator"))
	e.h.ReconcileBatches(ctx)

	unread, err = e.bs.CheckUnread(ctx, "mt", "Orchestrator")
	require.NoError(t, err)
	assert.Equal(t, 0, unread, "planned auto-batch-add confirmation must not count as unread for Orchestrator")
	_ = taskID
}
