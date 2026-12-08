package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/landedcommits"
)

// #25193: an approved task that no release tag holds says so ("not found in a release"), stays in the Merges view after the tag, and joins the next open batch although it was approved before the newest tag.

func TestAnApprovalNoReleaseHeldIsNotFoundStaysInViewAndJoinsTheNextBatch(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)

	// L is approved on a side branch; v2.1.32 is cut from main without it (the pick was rewritten by hand: a different patch), and tagged after the approval
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideL", "main")
	headL := mergesCommit(t, e.repo, "l.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	l := e.approve(t, "L lost", headL)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	mergesCommitAt(t, e.repo, "other.txt", "2099-01-01T00:00:00Z")
	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	mergesGit(t, e.repo, "checkout", "-q", "main")

	e.h.ReconcileBatches(ctx)
	task, err := e.bs.GetTask(ctx, "mt", l)
	require.NoError(t, err)
	assert.Empty(t, task.ShippedIn)
	assert.Equal(t, board.ReleaseNotFound, task.ReleaseState, "approved before v2.1.32, and v2.1.32 does not hold it by any matcher")

	_, got := e.read(t, "")
	var row *mergesRow
	for i := range got.Rows {
		if got.Rows[i].TaskID == l {
			row = &got.Rows[i]
		}
	}
	require.NotNil(t, row, "an approval no release held is not hidden as history")
	assert.Equal(t, "v2.1.32", row.NotFoundIn)
	assert.Equal(t, "not found in a release", row.ReleaseNote)

	// the next release picks it (the same patch under a new commit): its batch takes it, though it was approved before the newest tag
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.33", "main")
	mergesGit(t, e.repo, "cherry-pick", "-n", headL)
	mergesGit(t, e.repo, "commit", "-q", "-m", "pick L")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.h.git = landedcommits.Ancestry{}
	e.h.ReconcileBatches(ctx)
	b := e.batch(t, q, "v2.1.33")
	require.NotNil(t, b)
	assert.Contains(t, b.TaskIDs, l)

	mergesGit(t, e.repo, "tag", "v2.1.33", "release/v2.1.33")
	e.h.git = landedcommits.Ancestry{}
	e.h.ReconcileBatches(ctx)
	task, err = e.bs.GetTask(ctx, "mt", l)
	require.NoError(t, err)
	assert.Equal(t, "v2.1.33", task.ShippedIn)
	assert.Empty(t, task.ReleaseState, "shipping clears the mark")
}

func TestASentBackTaskIsNotMarkedNotFound(t *testing.T) {
	ctx := context.Background()
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	q := autoQueue(t, e)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "sideS", "main")
	head := mergesCommit(t, e.repo, "s.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	s := e.approve(t, "S sent back", head)
	_, err := e.bs.SendBackFromMerge(ctx, q.ID, s, "not ready", "Release Prep")
	require.NoError(t, err)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v2.1.32", "main")
	mergesCommitAt(t, e.repo, "other.txt", "2099-01-01T00:00:00Z")
	mergesGit(t, e.repo, "tag", "v2.1.32", "release/v2.1.32")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.h.ReconcileBatches(ctx)
	task, err := e.bs.GetTask(ctx, "mt", s)
	require.NoError(t, err)
	assert.Empty(t, task.ReleaseState)
}

func TestTheTaskListAndOneTaskSayNotFoundInARelease(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	resp := postJSON(t, base+"/tasks", map[string]any{"title": "lost", "created_by": "Orchestrator", "body": "long text"})
	require.Equal(t, http.StatusCreated, resp.StatusCode)
	id := int64(decodeBody(t, resp)["id"].(float64))
	require.NoError(t, handler.bs.SetNotFound(context.Background(), "team", id, "v2.1.32"))

	for _, q := range []string{"/tasks?status=all&limit=200", "/tasks"} {
		got := getJSON(t, base+q, http.StatusOK)
		rows, _ := got["tasks"].([]any)
		require.NotEmpty(t, rows, q)
		found := false
		for _, r := range rows {
			if m := r.(map[string]any); int64(m["id"].(float64)) == id {
				found = true
				assert.Equal(t, "not_found", m["release_state"], q)
			}
		}
		assert.True(t, found, q)
	}
}
