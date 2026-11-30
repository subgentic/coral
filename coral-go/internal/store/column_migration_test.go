package store

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Two changes that each add a column are merged by hand into one columnMigrations list (#6089's hook_dir and #6103's proof_key were): this catches a merge that lists a column twice, loses one, or
// makes one fail to be added after another. A database made before all of them (every column dropped), and one missing only that column, are opened; every listed column ends up once, and opening
// again changes nothing and fails nothing.
func TestColumnMigrationsAddEveryColumnOnceFromAnyOlderDatabase(t *testing.T) {
	seen := map[[2]string]bool{}
	for _, m := range columnMigrations {
		k := [2]string{m.table, m.column}
		assert.False(t, seen[k], "%s.%s is listed twice", m.table, m.column)
		seen[k] = true
	}

	ctx := context.Background()
	columns := func(t *testing.T, db *DB, table string) map[string]int {
		var rows []struct {
			Name string `db:"name"`
		}
		require.NoError(t, db.SelectContext(ctx, &rows, `SELECT name FROM pragma_table_info('`+table+`')`))
		out := map[string]int{}
		for _, r := range rows {
			out[r.Name]++
		}
		return out
	}
	// Making a database from nothing creates the whole schema, which is most of what a subtest costs (under -race the 133 of them ran past 30 minutes): make one, and give each subtest a copy of its file.
	// The copy is a database with every column, as a fresh open leaves it, so what each subtest does to it (drop columns, open it again) is as before.
	template := filepath.Join(t.TempDir(), "template.db")
	tdb, err := OpenWithKey(ctx, template, "")
	require.NoError(t, err)
	require.NoError(t, tdb.Close())
	templateBytes, err := os.ReadFile(template)
	require.NoError(t, err)
	for _, side := range []string{"-wal", "-shm"} {
		_, err := os.Stat(template + side)
		require.True(t, os.IsNotExist(err), "the template database left a %s file behind: its main file alone would not be the whole database", side)
	}
	check := func(t *testing.T, drop func(*DB, [2]string) bool) {
		p := filepath.Join(t.TempDir(), "m.db")
		require.NoError(t, os.WriteFile(p, templateBytes, 0o600))
		db, err := OpenWithKey(ctx, p, "")
		require.NoError(t, err)
		for _, m := range columnMigrations {
			drop(db, [2]string{m.table, m.column})
		}
		require.NoError(t, db.Close())
		for i := 0; i < 3; i++ { // the first open adds what is missing; the next two change nothing
			db, err = OpenWithKey(ctx, p, "")
			require.NoError(t, err, "open %d", i)
			for _, m := range columnMigrations {
				assert.Equal(t, 1, columns(t, db, m.table)[m.column], "open %d: %s.%s", i, m.table, m.column)
			}
			require.NoError(t, db.Close())
		}
	}
	dropColumn := func(db *DB, c [2]string) bool {
		_, err := db.ExecContext(ctx, "ALTER TABLE "+c[0]+" DROP COLUMN "+c[1])
		return err == nil // a column SQLite will not drop (an index or a constraint uses it) stays: the test still opens it
	}

	t.Run("a database made before all of them", func(t *testing.T) { t.Parallel(); check(t, dropColumn) }) // each database is its own file, so the subtests run together
	for _, only := range columnMigrations {
		only := [2]string{only.table, only.column}
		t.Run("a database missing only "+only[0]+"."+only[1], func(t *testing.T) {
			t.Parallel()
			check(t, func(db *DB, c [2]string) bool { return c == only && dropColumn(db, c) })
		})
	}
}
