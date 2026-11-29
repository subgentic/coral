package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// #22452: CheckpointPassive says whether every frame reached the database file, so a prune can try again when a reader pinned some (the WAL then kept growing, 2.7 MB on a loaded Windows runner).
func TestCheckpointPassiveReportsAFrameAReaderPinned(t *testing.T) {
	d := openTestDB(t)
	ctx := context.Background()
	insert := func() {
		_, err := d.Exec(`INSERT INTO call_metrics(call_type, operation, method, created_at) VALUES ('api', '/x', 'GET', 'now')`)
		require.NoError(t, err)
	}
	insert()
	tx, err := d.Reader().Beginx() // a reader whose snapshot stops the checkpoint at its frame
	require.NoError(t, err)
	var n int
	require.NoError(t, tx.Get(&n, `SELECT COUNT(*) FROM call_metrics`))
	insert()
	complete, err := d.CheckpointPassive(ctx)
	require.NoError(t, err)
	require.False(t, complete, "the reader pins the newest frame")
	require.NoError(t, tx.Rollback())
	complete, err = d.CheckpointPassive(ctx)
	require.NoError(t, err)
	require.True(t, complete, "once the reader is gone every frame is copied")
}
