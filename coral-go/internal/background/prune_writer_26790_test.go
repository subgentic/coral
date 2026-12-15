package background

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Wrap the existing writer for the duration of the test. Raw lends us the
// real SQLite connection, preserving its pragmas and the single-writer pool.
// The wrapper pool is closed before Raw returns, without closing the loan.
func measurePruneWrites(t *testing.T, db *store.DB, run func()) {
	t.Helper()
	original := db.DB
	conn, err := original.Conn(context.Background())
	require.NoError(t, err)
	defer conn.Close()
	require.NoError(t, conn.Raw(func(raw any) error {
		probe := &pruneWriter{Conn: raw.(driver.Conn)}
		pool := sql.OpenDB(pruneConnector{probe, original.Driver()})
		pool.SetMaxOpenConns(1)
		defer pool.Close()
		db.DB = sqlx.NewDb(pool, original.DriverName())
		defer func() { db.DB = original }()
		run()
		t.Logf("hourly prune held writer at most %v, largest transaction %d rows", probe.longest, probe.largest)
		require.EqualValues(t, 150000, probe.total)
		require.Less(t, probe.longest, time.Second)
		require.LessOrEqual(t, probe.largest, int64(500))
		return nil
	}))
}

type pruneConnector struct {
	writer *pruneWriter
	driver driver.Driver
}

func (c pruneConnector) Connect(context.Context) (driver.Conn, error) { return c.writer, nil }
func (c pruneConnector) Driver() driver.Driver                        { return c.driver }

type pruneWriter struct {
	driver.Conn
	tx             *pruneTransaction
	longest        time.Duration
	largest, total int64
}

func (w *pruneWriter) Close() error { return nil }

// database/sql has already handed out its only writer by Begin. Count
// even time spent in SQLite acquiring the underlying write lock.
func (w *pruneWriter) Begin() (driver.Tx, error) {
	start := time.Now()
	tx, err := w.Conn.Begin()
	if err != nil {
		return nil, err
	}
	w.tx = &pruneTransaction{Tx: tx, writer: w, start: start}
	return w.tx, nil
}

func (w *pruneWriter) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	start := time.Now()
	r, err := w.Conn.(driver.ExecerContext).ExecContext(ctx, q, args)
	if strings.HasPrefix(strings.TrimSpace(q), "DELETE FROM call_metrics_hourly ") {
		tx := w.tx
		if tx == nil {
			// A standalone DELETE implicitly commits inside ExecContext.
			tx = &pruneTransaction{writer: w, start: start}
		}
		tx.hourly = true
		if err == nil {
			n, _ := r.RowsAffected()
			tx.rows += n
		}
		if w.tx == nil {
			tx.finish(err == nil)
		}
	}
	return r, err
}

func (w *pruneWriter) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	return w.Conn.(driver.QueryerContext).QueryContext(ctx, q, args)
}

type pruneTransaction struct {
	driver.Tx
	writer *pruneWriter
	start  time.Time
	hourly bool
	rows   int64
}

func (tx *pruneTransaction) Commit() error {
	err := tx.Tx.Commit()
	tx.finish(err == nil)
	return err
}

func (tx *pruneTransaction) Rollback() error {
	err := tx.Tx.Rollback()
	tx.finish(false)
	return err
}

func (tx *pruneTransaction) finish(committed bool) {
	w := tx.writer
	w.tx = nil
	if tx.hourly {
		w.longest = max(w.longest, time.Since(tx.start))
		if committed {
			w.total += tx.rows
			w.largest = max(w.largest, tx.rows)
		}
	}
}
