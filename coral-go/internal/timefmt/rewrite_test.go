package timefmt

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func openRewriteDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)
	for _, q := range []string{
		`CREATE TABLE events (id INTEGER PRIMARY KEY, at TEXT, note TEXT)`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	return db
}

func column(t *testing.T, db *sql.DB, q string) []string {
	t.Helper()
	rows, err := db.Query(q)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s sql.NullString
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		out = append(out, s.String)
	}
	return out
}

func TestRewriteChangesOnlyWhatIsNotStoredAndKeepsTheOldText(t *testing.T) {
	db := openRewriteDB(t)
	stored := "2026-12-10T14:25:00.123456Z"
	for i, v := range []any{
		"2026-12-10T14:25:00Z", "2026-12-10T14:25:00.5Z", "2026-12-10T14:25:00.123456+00:00", "2026-12-10 14:25:00",
		stored, nil, "", "not a time", "2026-12-10T06:25:00-08:00",
	} {
		if _, err := db.Exec(`INSERT INTO events (id, at, note) VALUES (?, ?, 'x')`, i+1, v); err != nil {
			t.Fatal(err)
		}
	}
	cols := []Column{{"events", "at"}, {"missing_table", "at"}, {"events", "missing_column"}}
	res, err := Rewrite(context.Background(), db, cols, 2, 0) // a batch of 2: several rounds
	if err != nil {
		t.Fatal(err)
	}
	if res.Rewritten != 5 || res.Unreadable != 1 {
		t.Fatalf("result %+v; want 5 rewritten (4 shapes plus the -08:00 one) and 1 unreadable", res)
	}
	got := column(t, db, `SELECT at FROM events ORDER BY id`)
	want := []string{
		"2026-12-10T14:25:00.000000Z", "2026-12-10T14:25:00.500000Z", "2026-12-10T14:25:00.123456Z", "2026-12-10T14:25:00.000000Z",
		stored, "", "", "not a time", "2026-12-10T14:25:00.000000Z",
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("row %d: %q; want %q", i+1, got[i], want[i])
		}
	}
	old := column(t, db, `SELECT old FROM `+RewriteLogTable+` WHERE tbl='events' AND col='at' ORDER BY row_id`)
	if len(old) != 5 || old[0] != "2026-12-10T14:25:00Z" || old[4] != "2026-12-10T06:25:00-08:00" {
		t.Fatalf("log %v", old)
	}

	// A second pass changes nothing and logs nothing more: a repeat start is a no-op.
	res, err = Rewrite(context.Background(), db, cols, 2, 0)
	if err != nil || res.Rewritten != 0 || res.Unreadable != 0 {
		t.Fatalf("second pass %+v, %v; a finished column is not walked again, so the unreadable value is not counted again", res, err)
	}
	if n := len(column(t, db, `SELECT old FROM `+RewriteLogTable)); n != 5 {
		t.Fatalf("log grew to %d rows", n)
	}
}

func TestRewriteStopsWhenTheContextEndsAndTheNextPassFinishes(t *testing.T) {
	db := openRewriteDB(t)
	for i := 1; i <= 6; i++ {
		if _, err := db.Exec(`INSERT INTO events (id, at, note) VALUES (?, '2026-12-10T14:25:00Z', 'x')`, i); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Rewrite(ctx, db, []Column{{"events", "at"}}, 2, time.Millisecond); err == nil {
		t.Fatal("a cancelled pass reported success")
	}
	if _, err := Rewrite(context.Background(), db, []Column{{"events", "at"}}, 4, 0); err != nil {
		t.Fatal(err)
	}
	for _, v := range column(t, db, `SELECT at FROM events`) {
		if v != "2026-12-10T14:25:00.000000Z" {
			t.Fatalf("left %q", v)
		}
	}
}

func TestRewriteLeavesARowAloneWhenItChangedSinceTheRead(t *testing.T) {
	db := openRewriteDB(t)
	if _, err := db.Exec(`INSERT INTO events (id, at, note) VALUES (1, '2026-12-10T14:25:00Z', 'x')`); err != nil {
		t.Fatal(err)
	}
	// The guard is the old text in the UPDATE: simulate by rewriting a row whose text no longer matches.
	if _, err := db.Exec(`UPDATE events SET at = '2026-12-10T14:25:07.000000Z' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	res, err := Rewrite(context.Background(), db, []Column{{"events", "at"}}, 10, 0)
	if err != nil || res.Rewritten != 0 {
		t.Fatalf("%+v %v", res, err)
	}
	if got := column(t, db, `SELECT at FROM events`); got[0] != "2026-12-10T14:25:07.000000Z" {
		t.Fatalf("%v", got)
	}
}

func TestAFinishedColumnIsNotWalkedAgainButACutShortOneIs(t *testing.T) {
	db := openRewriteDB(t)
	cols := []Column{{"events", "at"}}
	if _, err := db.Exec(`INSERT INTO events (id, at, note) VALUES (1, 'not a time', 'x')`); err != nil {
		t.Fatal(err)
	}
	// A pass cut short by its context leaves no marker.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, _ = Rewrite(ctx, db, cols, 2, 0)
	if n := len(column(t, db, `SELECT name FROM sqlite_master WHERE name='`+DoneTable+`'`)); n != 0 {
		t.Fatal("a cancelled pass left a done table")
	}
	res, err := Rewrite(context.Background(), db, cols, 2, 0)
	if err != nil || res.Unreadable != 1 {
		t.Fatalf("first full pass %+v, %v", res, err)
	}
	if got := column(t, db, `SELECT unreadable FROM `+DoneTable+` WHERE tbl='events' AND col='at'`); len(got) != 1 || got[0] != "1" {
		t.Fatalf("done marker %v", got)
	}
	// Later starts do not walk it: an old-shape row that appears now is left (readers accept it), and nothing is counted.
	if _, err := db.Exec(`INSERT INTO events (id, at, note) VALUES (2, '2026-12-10T14:25:00Z', 'x')`); err != nil {
		t.Fatal(err)
	}
	res, err = Rewrite(context.Background(), db, cols, 2, 0)
	if err != nil || res != (Result{}) {
		t.Fatalf("later pass %+v, %v", res, err)
	}
	if got := column(t, db, `SELECT at FROM events WHERE id = 2`); got[0] != "2026-12-10T14:25:00Z" {
		t.Fatalf("a finished column was walked again: %v", got)
	}
}

func TestRewriteLogRowsOlderThanThirtyDaysArePruned(t *testing.T) {
	db := openRewriteDB(t)
	cols := []Column{{"events", "at"}}
	if _, err := Rewrite(context.Background(), db, cols, 2, 0); err != nil { // creates the log
		t.Fatal(err)
	}
	old := Format(time.Now().Add(-LogKeep - time.Hour))
	fresh := Format(time.Now().Add(-LogKeep + time.Hour))
	for i, at := range []string{old, fresh} {
		if _, err := db.Exec(`INSERT INTO `+RewriteLogTable+` (tbl, col, row_id, old, at) VALUES ('events', 'at', ?, 'x', ?)`, i+1, at); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := Rewrite(context.Background(), db, cols, 2, 0); err != nil {
		t.Fatal(err)
	}
	got := column(t, db, `SELECT at FROM `+RewriteLogTable)
	if len(got) != 1 || got[0] != fresh {
		t.Fatalf("log after the prune: %v; want only the recent row", got)
	}
}
