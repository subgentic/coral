package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// A successful passive checkpoint lets the next writer reuse the beginning
// of the WAL. Reclaiming a small file on each batch adds a second sync.
func TestPruneReusesSmallCheckpointedWAL(t *testing.T) {
	d := openTestDB(t)
	_, err := d.Exec("CREATE TABLE reuse_probe(v INTEGER)")
	require.NoError(t, err)
	_, err = d.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	require.NoError(t, err)
	_, err = d.Exec("INSERT INTO reuse_probe VALUES (1)")
	require.NoError(t, err)
	size := d.WALBytes()
	require.Positive(t, size)
	require.True(t, d.PruneCheckpointDue(context.Background(), size))
	done, err := d.CheckpointPassive(context.Background())
	require.NoError(t, err)
	require.True(t, done)
	require.False(t, d.PruneCheckpointDue(context.Background(), size))
	require.Equal(t, size, d.WALBytes())
	_, err = d.Exec("INSERT INTO reuse_probe VALUES (2)")
	require.NoError(t, err)
	require.True(t, d.PruneCheckpointDue(context.Background(), size))
	require.Equal(t, size, d.WALBytes(), "the second insert reused the first frame")
}
