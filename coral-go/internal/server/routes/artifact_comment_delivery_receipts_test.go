package routes

import (
	"context"
	"fmt"
	"github.com/subgentic/coral/internal/store"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestOwnerReplyReceiptsSurviveReloadAndReadOnlyTheirDelivery(t *testing.T) {
	t.Run("no-team filtered read", checkNoTeamEmptyCommentReadDoesNotStampHiddenReceipts)
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.uploadedBy(1, "team-a")
	rig.tag("for review")
	code, root := rig.commentAs(cmtAsOwner, nil)
	require.Equal(t, 201, code, fmt.Sprint(root))
	rootID := int64(root["id"].(float64))
	code, first := rig.commentAs(cmtAsOwner, map[string]any{"body": "First reply", "parent_id": rootID, "anchor": nil})
	require.Equal(t, 201, code, fmt.Sprint(first))
	require.Len(t, first["deliveries"], 1)
	messages := rig.operatorMessages()
	require.Len(t, messages, 2)
	rig.h.StampCommentReads(context.Background(), "team-a", sendSid(1), []int64{messages[1].ID})
	code, second := rig.commentAs(cmtAsOwner, map[string]any{"body": "Later reply", "parent_id": rootID, "anchor": nil})
	require.Equal(t, 201, code, fmt.Sprint(second))
	require.NoError(t, rig.ss.CloseArtifactAsks(context.Background(), rootID, time.Now()))
	code, list := rig.do("GET", cp(cmtDoc), cmtAsOwner, nil)
	require.Equal(t, 200, code, fmt.Sprint(list))
	found := map[float64]map[string]any{}
	for _, raw := range list["comments"].([]any) {
		c := raw.(map[string]any)
		found[c["id"].(float64)] = c
	}
	receipt := func(c map[string]any) map[string]any { return c["deliveries"].([]any)[0].(map[string]any) }
	require.NotEmpty(t, receipt(found[first["id"].(float64)])["read_at"])
	require.Empty(t, receipt(found[second["id"].(float64)])["read_at"])
	for _, c := range found {
		d := receipt(c)
		require.Equal(t, "Dev", d["agent"])
		require.NotContains(t, d, "agent_session")
		require.NotContains(t, d, "message_id")
	}
}

func checkNoTeamEmptyCommentReadDoesNotStampHiddenReceipts(t *testing.T) {
	rig := newCmtRig(t)
	rig.uploadedBySession("s1", "")
	code, out := rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "A typed reply", "anchor": anchorOf("the lock"), "board": noTeamBoardID})
	require.Equal(t, 201, code, fmt.Sprint(out))
	id := int64(out["id"].(float64))
	ctx := context.Background()
	require.NoError(t, rig.ss.RecordCommentDelivery(ctx, store.ArtifactCommentDelivery{CommentID: id, RootID: id, ArtifactID: cmtDoc, AgentSession: "s1", Agent: "the agent that uploaded this file"}))
	code, list := rig.do("GET", cp(cmtDoc), cmtAsAgent, nil)
	require.Equal(t, 200, code, fmt.Sprint(list))
	require.Empty(t, list["comments"])
	rows, err := rig.ss.ListCommentDeliveries(ctx, cmtDoc)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Empty(t, rows[0].ReadAt, "an empty filtered response did not expose the comment")
	_, _, err = rig.ss.CreateArtifactAsk(ctx, id, cmtDoc, noTeamBoardID, "s1", noTeamReviewTitle, time.Now())
	require.NoError(t, err)
	code, list = rig.do("GET", cp(cmtDoc), cmtAsAgent, nil)
	require.Equal(t, 200, code, fmt.Sprint(list))
	require.Len(t, list["comments"], 1)
	rows, err = rig.ss.ListCommentDeliveries(ctx, cmtDoc)
	require.NoError(t, err)
	require.NotEmpty(t, rows[0].ReadAt, "the authorized read includes this comment")
}
