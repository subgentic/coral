package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// #22490: WALBytes reads the log's size, so a prune checkpoints only once it is large.
func TestWALBytesFollowsTheLog(t *testing.T) {
	d := openTestDB(t)
	for i := 0; i < 200; i++ {
		_, err := d.Exec(`INSERT INTO call_metrics(call_type, operation, method, created_at) VALUES ('api', '/x', 'GET', 'now')`)
		require.NoError(t, err)
	}
	grown := d.WALBytes()
	require.Greater(t, grown, int64(0), "writes leave frames in the log")
	_, err := d.CheckpointPassive(context.Background())
	require.NoError(t, err)
	_, err = d.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	require.NoError(t, err)
	require.Less(t, d.WALBytes(), grown)
}
