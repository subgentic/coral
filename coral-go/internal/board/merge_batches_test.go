package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestMergeBatchRecord(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	q, err := s.CreateMergeQueue(ctx, MergeQueue{Name: "main", Repo: t.TempDir(), CreatedBy: "Operator"})
	require.NoError(t, err)
	mk := func(title string) int64 {
		task, err := s.CreateTask(ctx, "b", title, "", "medium", "lead")
		require.NoError(t, err)
		return task.ID
	}
	a, b, c := mk("a"), mk("b"), mk("c")

	b1, err := s.StartMergeBatch(ctx, q.ID, "DevOps", "", "")
	require.NoError(t, err)
	assert.Equal(t, 1, b1.Number)
	assert.Equal(t, "building", b1.State)
	b2, err := s.StartMergeBatch(ctx, q.ID, "DevOps", "run 7", "")
	require.NoError(t, err)
	assert.Equal(t, 2, b2.Number, "numbers count within the queue")

	// order is the order added, across batches
	got, err := s.AddToMergeBatch(ctx, q.ID, 1, []int64{b, a}, "abcdef1", "DevOps")
	require.NoError(t, err)
	assert.Equal(t, []int64{b, a}, got.TaskIDs)
	_, err = s.AddToMergeBatch(ctx, q.ID, 2, []int64{c}, "", "DevOps")
	require.NoError(t, err)
	es, err := s.MergeEntriesOf(ctx, q.ID)
	require.NoError(t, err)
	require.Len(t, es, 3)
	assert.Equal(t, []int64{b, a, c}, []int64{es[0].TaskID, es[1].TaskID, es[2].TaskID})
	assert.Equal(t, []int{1, 2, 3}, []int{es[0].Place, es[1].Place, es[2].Place})
	assert.Equal(t, "abcdef1", es[0].Base)

	// a bad base and an unknown task or batch are refused
	_, err = s.AddToMergeBatch(ctx, q.ID, 1, []int64{a}, "not-a-sha!", "x")
	assert.ErrorIs(t, err, ErrMergeRecordInvalid)
	_, err = s.AddToMergeBatch(ctx, q.ID, 1, []int64{999999}, "", "x")
	assert.ErrorIs(t, err, ErrMergeRecordMissing)
	_, err = s.AddToMergeBatch(ctx, q.ID, 9, []int64{a}, "", "x")
	assert.ErrorIs(t, err, ErrMergeRecordMissing)

	// a run: a tested batch needs its head; pass lands, a failed one does not
	pass := "pass"
	_, err = s.SetMergeBatchResult(ctx, q.ID, 1, MergeBatchResult{Result: &pass})
	assert.ErrorIs(t, err, ErrMergeRecordInvalid, "no tested head")
	_, err = s.MarkMergeBatchLanded(ctx, q.ID, 1)
	assert.ErrorIs(t, err, ErrMergeRecordInvalid, "not passed yet")
	head, run := "0123456789abcdef", "https://ci.example/run/42"
	done, err := s.SetMergeBatchResult(ctx, q.ID, 1, MergeBatchResult{Head: &head, Run: &run, Result: &pass})
	require.NoError(t, err)
	assert.Equal(t, "passed", done.State)
	assert.Equal(t, head, done.TestedHead)
	assert.Equal(t, run, done.Run)
	landed, err := s.MarkMergeBatchLanded(ctx, q.ID, 1)
	require.NoError(t, err)
	assert.Equal(t, "landed", landed.State)
	_, err = s.AddToMergeBatch(ctx, q.ID, 1, []int64{c}, "", "x")
	assert.ErrorIs(t, err, ErrMergeRecordInvalid, "a landed batch takes no more")

	// sent back: leaves the batch, keeps why, who and when; adding it again clears that
	e, err := s.SendBackFromMerge(ctx, q.ID, c, "tests red in the batch", "DevOps")
	require.NoError(t, err)
	assert.True(t, e.SentBack)
	assert.Equal(t, "tests red in the batch", e.Reason)
	assert.Equal(t, "DevOps", e.SentBackBy)
	assert.NotEmpty(t, e.SentBackAt)
	assert.Equal(t, 0, e.Batch)
	_, err = s.SendBackFromMerge(ctx, q.ID, c, "  ", "DevOps")
	assert.ErrorIs(t, err, ErrMergeRecordInvalid)
	nb, err := s.StartMergeBatch(ctx, q.ID, "DevOps", "", "")
	require.NoError(t, err)
	_, err = s.AddToMergeBatch(ctx, q.ID, nb.Number, []int64{c}, "", "DevOps")
	require.NoError(t, err)
	es, _ = s.MergeEntriesOf(ctx, q.ID)
	for _, x := range es {
		if x.TaskID == c {
			assert.False(t, x.SentBack)
			assert.Empty(t, x.Reason)
			assert.Equal(t, nb.Number, x.Batch)
		}
	}

	// order: named tasks go first
	require.NoError(t, s.OrderMergeTasks(ctx, q.ID, []int64{c, a}, "DevOps"))
	es, _ = s.MergeEntriesOf(ctx, q.ID)
	assert.Equal(t, []int64{c, a, b}, []int64{es[0].TaskID, es[1].TaskID, es[2].TaskID})

	briefs, err := s.MergeTaskBriefs(ctx, []int64{a})
	require.NoError(t, err)
	assert.Equal(t, "b", briefs[a].Board)
	assert.Equal(t, "a", briefs[a].Title)
}

func TestMergeBatchNeedsAQueue(t *testing.T) {
	s := testStore(t)
	_, err := s.StartMergeBatch(context.Background(), 42, "x", "", "")
	assert.ErrorIs(t, err, ErrMergeRecordMissing)
}

// Task #24671: a batch can carry the release it is planned for; a database from before has none, and the column is added once.
func TestMergeBatchReleaseIsValidatedStoredAndAddedToAnOlderDatabase(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	q, err := s.CreateMergeQueue(ctx, MergeQueue{Name: "main", Repo: t.TempDir(), CreatedBy: "Operator"})
	require.NoError(t, err)

	_, err = s.StartMergeBatch(ctx, q.ID, "lead", "", "next week")
	assert.ErrorIs(t, err, ErrMergeRecordInvalid)
	b, err := s.StartMergeBatch(ctx, q.ID, "lead", "", " 2.1.31 ")
	require.NoError(t, err)
	assert.Equal(t, "v2.1.31", b.Release)
	b, err = s.SetMergeBatchRelease(ctx, q.ID, b.Number, "v2.1.32-rc1")
	require.NoError(t, err)
	assert.Equal(t, "v2.1.32-rc1", b.Release)
	b, err = s.SetMergeBatchRelease(ctx, q.ID, b.Number, "2.1.32")
	require.NoError(t, err)
	assert.Equal(t, "v2.1.32", b.Release)
	stored, err := s.GetMergeBatch(ctx, q.ID, b.Number)
	require.NoError(t, err)
	assert.Equal(t, "v2.1.32", stored.Release, "normalised at write time")
	b, err = s.SetMergeBatchRelease(ctx, q.ID, b.Number, "")
	require.NoError(t, err)
	assert.Equal(t, "", b.Release, "an empty release clears it")
	_, err = s.SetMergeBatchRelease(ctx, q.ID, 99, "v1.0.0")
	assert.ErrorIs(t, err, ErrMergeRecordMissing)

	// an older database: the table without the column, one batch in it
	_, err = s.db.ExecContext(ctx, `ALTER TABLE merge_batches DROP COLUMN release`)
	require.NoError(t, err)
	require.NoError(t, s.initMergeBatches(ctx))
	require.NoError(t, s.initMergeBatches(ctx), "and a second start finds it there")
	bs, err := s.MergeBatchesOf(ctx, q.ID)
	require.NoError(t, err)
	require.Len(t, bs, 1)
	assert.Equal(t, "", bs[0].Release, "an old batch has no planned release")
}
