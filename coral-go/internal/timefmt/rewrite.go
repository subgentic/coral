package timefmt

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// Column is one stored time column: a table and the column in it that holds the stamp.
type Column struct{ Table, Column string }

// DB is what Rewrite needs of a database handle (*sql.DB and *sqlx.DB both have it).
type DB interface {
	BeginTx(ctx context.Context, opts *sql.TxOptions) (*sql.Tx, error)
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// RewriteLogTable keeps the text of every value Rewrite replaced, so nothing it did is lost: put the old text back with
// UPDATE <tbl> SET <col> = old WHERE rowid = <rowid>.
const RewriteLogTable = "timestamp_rewrite_log"

// DoneTable records each column Rewrite has walked to the end (tbl, col, at, unreadable). A finished column is not walked
// again on a later start: its unreadable values stay as they are and are not counted again (#25702).
const DoneTable = "timestamp_rewrite_done"

// LogKeep is how long RewriteLogTable keeps a row; older rows are deleted at the end of a pass (#25702).
const LogKeep = 30 * 24 * time.Hour

// Result counts what one Rewrite pass did.
type Result struct {
	Rewritten  int // values changed to the stored shape
	Unreadable int // values left as they were because no known shape reads them
}

// notStored is true, in SQL, for a value that is text but not in the stored shape. (A NULL or "" column is unset, not a stamp.)
func notStored(col string) string {
	return `typeof("` + col + `") = 'text' AND "` + col + `" != '' AND NOT (length("` + col + `") = 27 AND "` + col +
		`" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]Z')`
}

// Rewrite changes every value in cols that is not in the stored shape to it, the same instant, in batches of batch rows,
// each batch one transaction, waiting pause between batches so the database's connection is free for requests. It is safe
// to run again and again: a value already in the stored shape is never read, and a pass that was cut short (ctx, a crash)
// leaves every row either as it was or rewritten, and the next pass finishes. A value no known shape reads is left alone
// and counted. The old text of each rewritten value goes to RewriteLogTable in the same transaction. A table or column
// that is not there is skipped, so one list serves every version's database.
func Rewrite(ctx context.Context, db DB, cols []Column, batch int, pause time.Duration) (Result, error) {
	var res Result
	if batch <= 0 {
		batch = 200
	}
	created := false
	for _, c := range cols {
		ok, err := hasColumn(ctx, db, c)
		if err != nil {
			return res, err
		}
		if !ok {
			continue
		}
		if !created {
			for _, q := range []string{
				`CREATE TABLE IF NOT EXISTS ` + RewriteLogTable + ` (tbl TEXT NOT NULL, col TEXT NOT NULL, row_id INTEGER NOT NULL, old TEXT NOT NULL, at TEXT NOT NULL)`,
				`CREATE TABLE IF NOT EXISTS ` + DoneTable + ` (tbl TEXT NOT NULL, col TEXT NOT NULL, at TEXT NOT NULL, unreadable INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tbl, col))`,
			} {
				if _, err := db.ExecContext(ctx, q); err != nil {
					return res, err
				}
			}
			created = true
		}
		if done, err := isDone(ctx, db, c); err != nil {
			return res, err
		} else if done {
			continue
		}
		var colUnreadable int
		last := int64(-1 << 62)
		for ctx.Err() == nil {
			n, next, r, err := rewriteBatch(ctx, db, c, last, batch)
			res.Rewritten += r.Rewritten
			res.Unreadable += r.Unreadable
			colUnreadable += r.Unreadable
			if err != nil {
				return res, err
			}
			if n == 0 {
				break
			}
			last = next
			select {
			case <-ctx.Done():
			case <-time.After(pause):
			}
		}
		if err := ctx.Err(); err != nil {
			return res, err
		}
		if _, err := db.ExecContext(ctx, `INSERT OR REPLACE INTO `+DoneTable+` (tbl, col, at, unreadable) VALUES (?, ?, ?, ?)`, c.Table, c.Column, Now(), colUnreadable); err != nil {
			return res, err
		}
	}
	if created {
		if _, err := db.ExecContext(ctx, `DELETE FROM `+RewriteLogTable+` WHERE at < ?`, Format(time.Now().Add(-LogKeep))); err != nil {
			return res, err
		}
	}
	return res, nil
}

func isDone(ctx context.Context, db DB, c Column) (bool, error) {
	rows, err := db.QueryContext(ctx, `SELECT 1 FROM `+DoneTable+` WHERE tbl = ? AND col = ?`, c.Table, c.Column)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	found := rows.Next()
	return found, rows.Err()
}

func hasColumn(ctx context.Context, db DB, c Column) (bool, error) {
	rows, err := db.QueryContext(ctx, fmt.Sprintf(`SELECT name FROM pragma_table_info('%s')`, c.Table))
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return false, err
		}
		if name == c.Column {
			return true, rows.Err()
		}
	}
	return false, rows.Err()
}

func rewriteBatch(ctx context.Context, db DB, c Column, after int64, batch int) (n int, last int64, res Result, err error) {
	type item struct {
		id  int64
		old string
	}
	var items []item
	rows, err := db.QueryContext(ctx, fmt.Sprintf(`SELECT rowid, "%s" FROM "%s" WHERE rowid > ? AND %s ORDER BY rowid LIMIT ?`, c.Column, c.Table, notStored(c.Column)), after, batch)
	if err != nil {
		return 0, after, res, err
	}
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.id, &it.old); err != nil {
			rows.Close()
			return 0, after, res, err
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, after, res, err
	}
	rows.Close()
	if len(items) == 0 {
		return 0, after, res, nil
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return 0, after, res, err
	}
	defer tx.Rollback()
	now := Now()
	for _, it := range items {
		last = it.id
		fresh, ok := Normalize(it.old)
		if !ok {
			res.Unreadable++
			continue
		}
		// The guard on the old text: a row that changed since the read is left to its writer.
		r, err := tx.ExecContext(ctx, fmt.Sprintf(`UPDATE "%s" SET "%s" = ? WHERE rowid = ? AND "%s" = ?`, c.Table, c.Column, c.Column), fresh, it.id, it.old)
		if err != nil {
			return 0, after, Result{}, err
		}
		if changed, _ := r.RowsAffected(); changed == 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO `+RewriteLogTable+` (tbl, col, row_id, old, at) VALUES (?, ?, ?, ?, ?)`, c.Table, c.Column, it.id, it.old, now); err != nil {
			return 0, after, Result{}, err
		}
		res.Rewritten++
	}
	if err := tx.Commit(); err != nil {
		return 0, after, Result{}, err
	}
	return len(items), last, res, nil
}
