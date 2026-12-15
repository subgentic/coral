package store

import (
	"context"
	"os"
	"runtime"
	"sort"
	"time"
)

// Call metrics rollup (#4098, from the #3995 soak: call_metrics grew ~3.9 MB an hour, ~1.3 GB
// at 14 days). Raw rows are kept for CallMetricsRawHours; older ones are rolled into one row per
// hour and kind of call (call_metrics_hourly: counts, error count, duration sum, p50 and p95),
// kept for the same retention window as before. The call summary reads both, so it still covers
// the whole window. About 800 raw rows become one.

// CallMetricsRawHours is how long raw call metrics are kept before they are rolled up.
const CallMetricsRawHours = 24

// hourPrefix is the hour of t as created_at's leading characters ("2006-01-02T15"): created_at is
// RFC 3339 UTC text, so the rows of an hour are exactly those between its prefix and the next
// hour's. (Comparing against a full timestamp would not do: "...00.5Z" sorts before "...00Z".)
func hourPrefix(t time.Time) string { return t.UTC().Format("2006-01-02T15") }

type rollupKey struct {
	callType, operation, agentName, sessionID, boardName string
}

type rollupAcc struct {
	calls, errors int64
	durSum        int64
	durations     []int64 // rows that recorded a duration
}

// percentile is the nearest-rank p-th percentile of sorted values (0 for none).
func percentile(sorted []int64, p float64) int64 {
	if len(sorted) == 0 {
		return 0
	}
	rank := int(p*float64(len(sorted))+0.999999) - 1
	if rank < 0 {
		rank = 0
	}
	if rank >= len(sorted) {
		rank = len(sorted) - 1
	}
	return sorted[rank]
}

// RollupCallMetrics rolls raw call metrics from hours that ended before cutoff into
// call_metrics_hourly, oldest hour first, at most maxHours hours, one transaction per hour (the
// rows are summed and deleted together, so a crash leaves either the raw rows or their rollup,
// never both). It reports how many hours and raw rows it rolled up.
func (d *DB) RollupCallMetrics(ctx context.Context, cutoff time.Time, maxHours int) (hours int, rows int64, err error) {
	end := hourPrefix(cutoff) // the hour holding cutoff is not complete
	for hours < maxHours && ctx.Err() == nil {
		var first string
		if err := d.GetContext(ctx, &first, `SELECT COALESCE(MIN(substr(created_at, 1, 13)), '') FROM call_metrics WHERE created_at < ?`, end); err != nil {
			return hours, rows, err
		}
		if first == "" || first >= end {
			return hours, rows, nil
		}
		n, err := d.rollupHour(ctx, first)
		if err != nil {
			return hours, rows, err
		}
		hours++
		rows += n
	}
	return hours, rows, ctx.Err()
}

// rollupHour rolls the raw rows of one hour (its created_at prefix) into call_metrics_hourly.
func (d *DB) rollupHour(ctx context.Context, hour string) (int64, error) {
	start, err := time.Parse("2006-01-02T15", hour)
	if err != nil {
		// A created_at that is not a timestamp: its rows can't be placed in an hour. They are
		// dropped (metrics, not user data), or this hour would be picked again on every run.
		_, err := d.ExecContext(ctx, `DELETE FROM call_metrics WHERE substr(created_at, 1, 13) = ?`, hour)
		return 0, err
	}
	next := hourPrefix(start.Add(time.Hour))
	tx, err := d.BeginTxx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var raw []struct {
		CallType   string `db:"call_type"`
		Operation  string `db:"operation"`
		AgentName  string `db:"agent_name"`
		SessionID  string `db:"session_id"`
		BoardName  string `db:"board_name"`
		DurationMs *int64 `db:"duration_ms"`
		IsError    int64  `db:"is_error"`
	}
	if err := tx.SelectContext(ctx, &raw, `SELECT call_type, operation, COALESCE(agent_name, '') AS agent_name,
		COALESCE(session_id, '') AS session_id, COALESCE(board_name, '') AS board_name, duration_ms, is_error
		FROM call_metrics WHERE created_at >= ? AND created_at < ?`, hour, next); err != nil {
		return 0, err
	}
	groups := map[rollupKey]*rollupAcc{}
	for _, r := range raw {
		k := rollupKey{r.CallType, r.Operation, r.AgentName, r.SessionID, r.BoardName}
		a := groups[k]
		if a == nil {
			a = &rollupAcc{}
			groups[k] = a
		}
		a.calls++
		if r.IsError != 0 {
			a.errors++
		}
		if r.DurationMs != nil {
			a.durSum += *r.DurationMs
			a.durations = append(a.durations, *r.DurationMs)
		}
	}
	for k, a := range groups {
		sort.Slice(a.durations, func(i, j int) bool { return a.durations[i] < a.durations[j] })
		// A late row for an hour already rolled up adds to it; its percentiles keep the
		// larger sample's.
		if _, err := tx.ExecContext(ctx, `INSERT INTO call_metrics_hourly
			(hour, call_type, operation, agent_name, session_id, board_name, calls, errors, duration_sum_ms, duration_n, p50_ms, p95_ms)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(hour, call_type, operation, agent_name, session_id, board_name) DO UPDATE SET
				p50_ms = CASE WHEN excluded.duration_n > duration_n THEN excluded.p50_ms ELSE p50_ms END,
				p95_ms = CASE WHEN excluded.duration_n > duration_n THEN excluded.p95_ms ELSE p95_ms END,
				calls = calls + excluded.calls, errors = errors + excluded.errors,
				duration_sum_ms = duration_sum_ms + excluded.duration_sum_ms, duration_n = duration_n + excluded.duration_n`,
			hour, k.callType, k.operation, k.agentName, k.sessionID, k.boardName,
			a.calls, a.errors, a.durSum, len(a.durations), percentile(a.durations, 0.50), percentile(a.durations, 0.95)); err != nil {
			return 0, err
		}
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM call_metrics WHERE created_at >= ? AND created_at < ?`, hour, next)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// PruneCallMetricsHourlyBatch deletes at most batch hourly rollups for hours before cutoff (the retention window), oldest first, in one short statement, and reports how many it deleted. The database has one
// writer: a caller that wants everything gone calls it again with a pause between, so a request's write is never held behind one long delete (#22013).
func (d *DB) PruneCallMetricsHourlyBatch(ctx context.Context, cutoff time.Time, batch int) (int64, error) {
	// With an implicit transaction a deadline racing the commit can report
	// an error for an already committed delete, losing its count on retry.
	// Bound the wait for the writer and the DELETE, then finish the explicit
	// transaction unambiguously even if cancellation arrives during commit.
	conn, err := d.Conn(ctx)
	if err != nil {
		return 0, err
	}
	defer conn.Close()
	tx, err := conn.BeginTx(context.WithoutCancel(ctx), nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `DELETE FROM call_metrics_hourly WHERE rowid IN (
		SELECT rowid FROM call_metrics_hourly WHERE hour < ? ORDER BY hour LIMIT ?)`, hourPrefix(cutoff), batch)
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, err
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return n, nil
}

// PruneCallMetricsHourly deletes every hourly rollup before cutoff, in batches with no pause (a test or a one-off; the job pauses between batches).
func (d *DB) PruneCallMetricsHourly(ctx context.Context, cutoff time.Time) (int64, error) {
	var total int64
	for {
		n, err := d.PruneCallMetricsHourlyBatch(ctx, cutoff, 5000)
		total += n
		if err != nil || n < 5000 {
			return total, err
		}
	}
}

// PruneCheckpointDue compares the live log to the prune threshold. On Linux
// a checkpoint leaves a small WAL allocated for reuse, so stat alone would
// force a sync before and after every batch, even for a single new frame.
func (d *DB) PruneCheckpointDue(ctx context.Context, threshold int64) bool {
	size := d.WALBytes()
	if size < threshold {
		return false
	}
	if runtime.GOOS != "linux" || size >= pruneTruncateAt {
		return true
	}
	var busy, frames, done, pageSize int64
	if err := d.QueryRowContext(ctx, `PRAGMA main.wal_checkpoint(NOOP)`).Scan(&busy, &frames, &done); err != nil || busy != 0 || frames < 0 {
		return true
	}
	if err := d.QueryRowContext(ctx, `PRAGMA main.page_size`).Scan(&pageSize); err != nil {
		return true
	}
	// Include the 32-byte WAL header and 24-byte frame headers. A pinned
	// reader can stop reuse, so count even frames already copied out.
	return frames > done && 32+frames*(pageSize+24) >= threshold
}

const pruneTruncateAt = 768 << 10

// CheckpointPassive copies the WAL's committed pages into the database file without waiting on readers or writers (#22119). A prune calls it after each batch, so each checkpoint carries only that batch's pages:
// left to SQLite's automatic checkpoint, a prune's deletes collected about 4 MB of WAL that one write then had to copy and sync, which on a slow Windows disk held the writer over 2 s.
// It runs on the writer's connection: from the read pool the log was never restarted and grew to 4 MB (#22452). It answers whether every frame reached the database file: false means a reader pinned some.
func (d *DB) CheckpointPassive(ctx context.Context) (complete bool, err error) {
	var busy, logFrames, done int
	if err := d.QueryRowContext(ctx, `PRAGMA wal_checkpoint(PASSIVE)`).Scan(&busy, &logFrames, &done); err != nil {
		return false, err
	}
	complete = busy == 0 && done >= logFrames
	// Linux reuses the WAL from frame one after a complete checkpoint.
	// Truncating even small logs added an 831ms sync on the sole writer
	// (#26790). Keep 256 KiB of headroom under the prune's 1 MiB bound.
	// Windows needs the explicit reset even for small logs (#23248).
	if complete && (runtime.GOOS != "linux" || d.WALBytes() >= pruneTruncateAt) {
		complete = d.truncateWAL(ctx) // a truncate a writer or reader beat leaves the file at its size and the next writes append to it (4 MB on a loaded Windows disk, #23248): not complete, so the prune tries again before its next batch
	}
	return complete, nil
}

// truncateWAL resets the log and cuts the file back once a checkpoint has copied everything out of it (#22490). On Windows the log did not restart by itself after a complete checkpoint, so the file kept growing by
// every write (1.7 MB in a prune) and each write paid to extend and sync it. It waits only 20 ms for a reader, on the writer's own connection, and gives up when one is still on the log: the next batch tries again.
func (d *DB) truncateWAL(ctx context.Context) bool {
	conn, err := d.Conn(ctx)
	if err != nil {
		return false
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, `PRAGMA busy_timeout = 20`); err != nil {
		return false
	}
	defer conn.ExecContext(context.WithoutCancel(ctx), `PRAGMA busy_timeout = 30000`)
	var busy, logFrames, done int
	return conn.QueryRowContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &logFrames, &done) == nil && busy == 0
}

// WALBytes is the size of the database's write-ahead log file now: 0 for an in-memory database or when it cannot be read (#22490). A prune checkpoints only once the log is past a threshold, so most batches
// pay for no checkpoint and no truncate: on a Windows runner starved of disk those fsyncs held the writer over a second.
func (d *DB) WALBytes() int64 {
	var seq int
	var name, file string
	if err := d.QueryRow(`SELECT seq, name, file FROM pragma_database_list WHERE name = 'main'`).Scan(&seq, &name, &file); err != nil || file == "" {
		return 0
	}
	fi, err := os.Stat(file + "-wal")
	if err != nil {
		return 0
	}
	return fi.Size()
}
