package background

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// A run of fast deletes must not leave a multi-thousand-row statement ready
// for the moment the disk or CPU gets busy. Observe actual SQLite statements,
// including the last nonempty batch, without relying on a polling interval.
func TestHourlyPruneBoundsEachDeleteAfterFastBatches(t *testing.T) {
	db := setupTestDB(t)
	_, err := db.Exec(`WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i < 8000)
		INSERT INTO call_metrics_hourly(hour, call_type, operation, agent_name, calls)
		SELECT '2020-01-01T00', 'api', 'op', 'a' || i, 1 FROM c`)
	require.NoError(t, err)
	// Inside a trigger changes() is the preceding statement's count. Reset
	// the seed count before pruning, and read the final count separately.
	_, err = db.Exec(`CREATE TEMP TABLE sizes(n INTEGER);
		CREATE TEMP TRIGGER measure_hourly BEFORE DELETE ON call_metrics_hourly
		BEGIN INSERT INTO sizes VALUES(changes()); END;
		DELETE FROM sizes`)
	require.NoError(t, err)
	job := NewCallMetricsRetention(db)
	job.Pause = 0
	require.EqualValues(t, 8000, job.pruneHourly(context.Background(), time.Now()))
	var largest int
	require.NoError(t, db.Get(&largest, "SELECT max(max(n), changes()) FROM sizes"))
	require.Positive(t, largest)
	require.LessOrEqual(t, largest, 500)
}

// Occupy the one connection for the first DELETE. Its own deadline must yield
// to the other writer, then try the same rows in a smaller batch (#26790).
func TestHourlyPruneRetriesTimedOutBatchWithoutSkippingRows(t *testing.T) {
	db := setupTestDB(t)
	_, err := db.Exec(`WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i < 1200)
		INSERT INTO call_metrics_hourly(hour, call_type, operation, agent_name, calls)
		SELECT '2020-01-01T00', 'api', 'op', 'a' || i, 1 FROM c;
		INSERT INTO call_metrics_hourly(hour, call_type, operation, agent_name, calls)
		VALUES ('2021-01-01T00', 'api', 'op', 'keep', 1)`)
	require.NoError(t, err)
	job := NewCallMetricsRetention(db)
	job.Pause = 0
	cutoff := time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var sizes []int
	total := job.pruneHourlyWith(ctx, cutoff, func(writeCtx context.Context, before time.Time, size int) (int64, error) {
		sizes = append(sizes, size)
		if len(sizes) == 1 {
			conn, err := db.Conn(ctx)
			require.NoError(t, err)
			defer conn.Close()
		}
		n, err := db.PruneCallMetricsHourlyBatch(writeCtx, before, size)
		if len(sizes) == 1 {
			require.ErrorIs(t, err, context.DeadlineExceeded)
			require.NoError(t, ctx.Err())
		}
		return n, err
	})
	require.Greater(t, len(sizes), 1)
	require.Less(t, sizes[1], sizes[0])
	require.EqualValues(t, 1200, total)
	var left []string
	require.NoError(t, db.Select(&left, "SELECT agent_name FROM call_metrics_hourly"))
	require.Equal(t, []string{"keep"}, left)
}
