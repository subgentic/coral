package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// The click runs on the server against the address the question was filed for: an old question never approves a changed address, and nobody but the person at this computer can click.
func TestURLCheckApproveClickApprovesTheExactAddress(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "claude-orch", nil, "all")
	require.NoError(t, err)
	list := []board.MergeStage{{Key: "approved"}, {Key: "production", Reached: &board.MergeStageReached{URL: "https://shop.example/version", Holds: "commit"}}}
	q, err := h.bs.CreateMergeQueue(ctx, board.MergeQueue{Name: "Shop", Repo: t.TempDir(), Teams: []string{"team"}, CreatedBy: "Orchestrator", Definition: board.MergeQueueDefinition{StageList: list}})
	require.NoError(t, err)
	m := NewMergesHandler(h.bs, nil)
	m.AskURLApprovals(ctx, "team", q)
	rg := &checksRig{h: h}
	ids, err := h.bs.OpenQueueURLAsks(ctx, "team", q.ID)
	require.NoError(t, err)
	require.Len(t, ids, 1)
	got, _ := h.bs.AskButtonsOf(ctx, "team", ids)
	var ap, deny board.AskButton
	for _, b := range got[ids[0]] {
		if b.Action == board.ActionApproveQueueURL {
			ap = b
		} else {
			deny = b
		}
	}
	code, _ := rg.click(t, ids[0], ap.ID, false, false)
	assert.Equal(t, http.StatusForbidden, code, "an agent cannot click")
	code, _ = rg.click(t, ids[0], ap.ID, true, true)
	assert.Equal(t, http.StatusForbidden, code, "nor through Coral Hub")
	code, out := rg.click(t, ids[0], ap.ID, true, false)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "approved", out["result"])
	q, _ = h.bs.GetMergeQueue(ctx, q.ID)
	assert.Equal(t, board.URLApproved, q.URLState("https://shop.example/version"))
	closed, _ := h.bs.AskIsClosed(ctx, "team", ids[0])
	assert.True(t, closed)
	_ = deny

	// an old question about an address since changed approves nothing
	list[1].Reached.URL = "https://shop.example/v2"
	q, err = h.bs.UpdateMergeQueue(ctx, q.ID, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	m.AskURLApprovals(ctx, "team", q)
	ids, _ = h.bs.OpenQueueURLAsks(ctx, "team", q.ID)
	require.Len(t, ids, 1)
	got, _ = h.bs.AskButtonsOf(ctx, "team", ids)
	list[1].Reached.URL = "https://shop.example/v3"
	_, err = h.bs.UpdateMergeQueue(ctx, q.ID, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	for _, b := range got[ids[0]] {
		if b.Action == board.ActionApproveQueueURL {
			code, out = rg.click(t, ids[0], b.ID, true, false)
		}
	}
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "address_changed", out["code"])
	q, _ = h.bs.GetMergeQueue(ctx, q.ID)
	assert.Equal(t, board.URLPending, q.URLState("https://shop.example/v3"))
}

func TestURLCheckDenyClickDeniesTheAddress(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	list := []board.MergeStage{{Key: "approved"}, {Key: "production", Reached: &board.MergeStageReached{URL: "https://shop.example/version", Holds: "commit"}}}
	q, err := h.bs.CreateMergeQueue(ctx, board.MergeQueue{Name: "Shop", Repo: t.TempDir(), Teams: []string{"team"}, CreatedBy: "Orchestrator", Definition: board.MergeQueueDefinition{StageList: list}})
	require.NoError(t, err)
	NewMergesHandler(h.bs, nil).AskURLApprovals(ctx, "team", q)
	ids, _ := h.bs.OpenQueueURLAsks(ctx, "team", q.ID)
	require.Len(t, ids, 1)
	got, _ := h.bs.AskButtonsOf(ctx, "team", ids)
	for _, b := range got[ids[0]] {
		if b.Action == board.ActionDenyQueueURL {
			code, out := (&checksRig{h: h}).click(t, ids[0], b.ID, true, false)
			require.Equal(t, http.StatusOK, code, "%v", out)
			assert.Equal(t, "denied", out["result"])
		}
	}
	q, _ = h.bs.GetMergeQueue(ctx, q.ID)
	assert.Equal(t, board.URLDenied, q.URLState("https://shop.example/version"))
}
