package queueroutes

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

func TestMergesDefaultReleaseBranchAndMissingTaskReference(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	id := e.queue(t, "Main", e.repo, "mt")
	rule := "release/{version}"
	_, err := e.bs.UpdateMergeQueue(t.Context(), id, board.MergeQueuePatch{ReleaseBranch: &rule})
	require.NoError(t, err)
	missing := "0123456789012345678901234567890123456789"
	tid := e.approve(t, "repicked work", missing)
	mergesGit(t, e.repo, "checkout", "-q", "-b", "release/v1.0.0")
	require.NoError(t, os.WriteFile(filepath.Join(e.repo, "repick.txt"), []byte("repicked"), 0600))
	mergesGit(t, e.repo, "add", ".")
	mergesGit(t, e.repo, "commit", "-q", "-m", "Fix repicked work (#"+strconv.FormatInt(tid, 10)+")")
	b, err := e.bs.StartMergeBatch(t.Context(), id, "Operator", "", "v1.0.0")
	require.NoError(t, err)
	_, err = e.bs.AddToMergeBatch(t.Context(), id, b.Number, []int64{tid}, "", "Operator")
	require.NoError(t, err)
	mergesGit(t, e.repo, "checkout", "-q", "main")
	_, got := e.read(t, "")
	require.Len(t, got.Rows, 1)
	require.Equal(t, "on_release", got.Rows[0].Stage, "%+v", got.Rows[0])
	assert.Equal(t, "planned", got.Rows[0].Release.State)
	require.NotNil(t, got.Rows[0].StageMatch)
	assert.Equal(t, "task_reference", got.Rows[0].StageMatch.How)
	assert.Contains(t, stageKeys(got.StageCounts), "on_release")
	mergesGit(t, e.repo, "merge", "--ff-only", "release/v1.0.0")
	mergesGit(t, e.repo, "tag", "v1.0.0")
	// A fresh handler avoids the deliberately short-lived negative ancestry cache.
	e2 := newMergesEnv(t, false)
	e2.repo = e.repo
	e2.approve(t, "repicked work", missing)
	e2.queue(t, "Main", e.repo, "mt")
	e = e2
	_, got = e.read(t, "")
	require.Len(t, got.Rows, 1)
	assert.Equal(t, "released", got.Rows[0].Stage)
	assert.Equal(t, "v1.0.0", got.Rows[0].Release.Version)
	assert.True(t, got.Rows[0].Shipped)
}

func TestMergesShippedNeedsTagAndOnlyFinishedRows(t *testing.T) {
	rows := []mergesRow{
		{Release: mergesRelease{State: "released", Version: "v1.0.0"}, Stage: "released"},
		{Release: mergesRelease{State: "unknown"}, Stage: "unknown", Batch: &mergesBatchRef{Release: "v1.0.0"}},
		{Release: mergesRelease{State: "released", Version: "v2.0.0"}, Stage: "released"},
		{Release: mergesRelease{State: "planned", Version: "v2.0.0"}, Stage: "on_release"},
		{Release: mergesRelease{State: "released", Version: "v3.0.0"}, Stage: "released"},
	}
	markShipped(rows, map[string]bool{"v1.0.0": true, "v2.0.0": true})
	assert.True(t, rows[0].Shipped)
	assert.True(t, rows[1].Shipped)
	assert.False(t, rows[2].Shipped)
	assert.False(t, rows[3].Shipped)
	assert.False(t, rows[4].Shipped)
}
