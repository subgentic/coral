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
