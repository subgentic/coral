package store

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestReplyDeliveryReceiptsBelongToExactMessages(t *testing.T) {
	s := newCommentStore(t)
	ctx := context.Background()
	now := time.Now().UTC()
	_, _, err := s.CreateArtifactAsk(ctx, 1, artA, "team-a", "writer", "Writer", now)
	require.NoError(t, err)
	for _, id := range []int64{2, 4} {
		require.NoError(t, s.RecordCommentDelivery(ctx, ArtifactCommentDelivery{CommentID: id, RootID: 1, ArtifactID: artA, AgentSession: "writer", Agent: "Writer", Board: "team-a", MessageID: id + 100}))
		require.NoError(t, s.LinkCommentMessage(ctx, "team-a", id+100, 1, "writer"))
	}
	_, err = s.MarkCommentMessagesRead(ctx, "team-a", "other", []int64{102}, now)
	require.NoError(t, err)
	rows, err := s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.Empty(t, rows[0].ReadAt)
	_, err = s.MarkCommentMessagesRead(ctx, "team-a", "writer", []int64{102}, now)
	require.NoError(t, err)
	require.NoError(t, s.CloseArtifactAsks(ctx, 1, now))
	rows, err = s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.NotEmpty(t, rows[0].ReadAt)
	require.Empty(t, rows[1].ReadAt, "reading an older message cannot mark the follow-up read")
	require.NoError(t, s.MarkCommentDeliveriesSeen(ctx, artA, "writer", now.Add(time.Minute), 2, 4))
	rows, err = s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.NotEmpty(t, rows[1].ReadAt, "a comments GET reads the actual replies, even after resolution")
	require.Equal(t, now.Format(ISOFormat), rows[0].ReadAt, "the original read time survives subsequent reads")
}

func TestDeliveryQueueAndNoTeamReceiptsStayDurable(t *testing.T) {
	s := newCommentStore(t)
	ctx := context.Background()
	now := time.Now().UTC()
	require.NoError(t, s.RecordCommentDelivery(ctx, ArtifactCommentDelivery{CommentID: 7, RootID: 1, ArtifactID: artA, Reason: "Not sent to an agent"}))
	require.NoError(t, s.RecordCommentDelivery(ctx, ArtifactCommentDelivery{CommentID: 7, RootID: 1, ArtifactID: artA, AgentSession: "writer", Agent: "Writer", Board: "team-a", Queued: true}))
	require.NoError(t, s.MarkCommentDeliveriesSeen(ctx, artA, "writer", now, 7))
	rows, err := s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.Len(t, rows, 1, "a later Send replaces the unsent fact")
	require.True(t, rows[0].Queued)
	require.Empty(t, rows[0].ReadAt, "queued feedback has not been read")
	require.NoError(t, s.LinkCommentMessage(ctx, "team-a", 105, 1, "writer"))
	_, err = s.MarkCommentMessagesRead(ctx, "team-a", "writer", []int64{105}, now)
	require.NoError(t, err)
	rows, err = s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.False(t, rows[0].Queued)
	require.NotEmpty(t, rows[0].ReadAt)
	require.NoError(t, s.RecordCommentDelivery(ctx, ArtifactCommentDelivery{CommentID: 8, RootID: 8, ArtifactID: artA, AgentSession: "solo", Agent: "the agent that uploaded this file"}))
	require.NoError(t, s.MarkCommentDeliveriesSeen(ctx, artA, "solo", now, 8))
	rows, err = s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.Len(t, rows, 2)
	require.NotEmpty(t, rows[1].ReadAt, "no-team delivery has no ask but a real comments read can stamp it")
}

// A GET with no eligible receipt succeeds even while the only writer is busy.
func TestCommentDeliverySeenSkipsWriterWhenNothingUnread(t *testing.T) {
	s := newCommentStore(t)
	ctx := context.Background()
	now := time.Now().UTC()
	for _, d := range []ArtifactCommentDelivery{
		{CommentID: 1, ArtifactID: artA, AgentSession: "reader", Agent: "Reader"},
		{CommentID: 2, ArtifactID: artA, AgentSession: "reader", Agent: "Reader", Queued: true},
		{CommentID: 3, ArtifactID: artA, AgentSession: "other", Agent: "Other"},
	} {
		require.NoError(t, s.RecordCommentDelivery(ctx, d))
	}
	require.NoError(t, s.MarkCommentDeliveriesSeen(ctx, artA, "reader", now, 1))
	tx, err := s.db.BeginTxx(ctx, nil)
	require.NoError(t, err)
	defer tx.Rollback()
	for _, ids := range [][]int64{nil, {1}, {2}, {3}, {999}} {
		readCtx, cancel := context.WithTimeout(ctx, time.Second)
		err := s.MarkCommentDeliveriesSeen(readCtx, artA, "reader", now, ids...)
		cancel()
		require.NoError(t, err, "no writer needed for %v", ids)
	}
}

func TestCommentDeliveryScanNamesColumns(t *testing.T) {
	s := newCommentStore(t)
	ctx := context.Background()
	d := ArtifactCommentDelivery{CommentID: 4, RootID: 2, ArtifactID: artA, AgentSession: "writer", Agent: "Writer", Board: "team-a", MessageID: 55, Queued: true, Reason: "queued"}
	require.NoError(t, s.RecordCommentDelivery(ctx, d))
	_, err := s.db.ExecContext(ctx, "ALTER TABLE artifact_comment_deliveries ADD COLUMN future_metadata TEXT")
	require.NoError(t, err)
	rows, err := s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err, "an unrelated added column must not break scanning")
	require.Equal(t, []ArtifactCommentDelivery{d}, rows)
}

func TestCommentDeliveryCleanupKeepsRepliesAndOtherArtifacts(t *testing.T) {
	s := newCommentStore(t)
	ctx := context.Background()
	top, err := s.CreateArtifactComment(ctx, mk(artA, "team-a", "top", nil))
	require.NoError(t, err)
	reply, err := s.CreateArtifactComment(ctx, mk(artA, "team-a", "reply", &top.ID))
	require.NoError(t, err)
	other, err := s.CreateArtifactComment(ctx, mk(artB, "team-a", "other", nil))
	require.NoError(t, err)
	for _, c := range []ArtifactComment{top, reply, other} {
		require.NoError(t, s.RecordCommentDelivery(ctx, ArtifactCommentDelivery{CommentID: c.ID, RootID: top.ID, ArtifactID: c.ArtifactID, AgentSession: "writer", Agent: "Writer"}))
	}
	ok, err := s.DeleteArtifactComment(ctx, artB, top.ID)
	require.NoError(t, err)
	require.False(t, ok)
	rows, err := s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.Len(t, rows, 2)
	ok, err = s.DeleteArtifactComment(ctx, artA, top.ID)
	require.NoError(t, err)
	require.True(t, ok)
	rows, err = s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, reply.ID, rows[0].CommentID)
	_, err = s.DeleteArtifactComments(ctx, artA)
	require.NoError(t, err)
	rows, err = s.ListCommentDeliveries(ctx, artA)
	require.NoError(t, err)
	require.Empty(t, rows)
	rows, err = s.ListCommentDeliveries(ctx, artB)
	require.NoError(t, err)
	require.Len(t, rows, 1)
}
