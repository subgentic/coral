package store

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
)

// The store package's own copy of storetest's template (storetest imports
// store, so these tests cannot import it). openTestDB starts every test from
// a copy of one migrated database instead of running the migrations again;
// tests of Open and of the migrations themselves call Open on a fresh path.
var (
	templateOnce  sync.Once
	templateBytes []byte
	templateErr   error
)

func migratedTemplate(t testing.TB) []byte {
	t.Helper()
	templateOnce.Do(func() {
		dir, err := os.MkdirTemp("", "coral-store-template-*")
		if err != nil {
			templateErr = err
			return
		}
		defer os.RemoveAll(dir)
		path := filepath.Join(dir, "template.db")
		db, err := OpenWithKey(context.Background(), path, "")
		if err != nil {
			templateErr = err
			return
		}
		if _, err := db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
			db.Close()
			templateErr = err
			return
		}
		if err := db.Close(); err != nil {
			templateErr = err
			return
		}
		templateBytes, templateErr = os.ReadFile(path)
	})
	require.NoError(t, templateErr)
	return templateBytes
}

// openCopyOfTemplate opens a new database at path that starts as a copy of the package's migrated one: the schema step is not run again (a fresh open of it was 4 to 8 s under -race, in hundreds of
// tests, which put the package over its 30 minute timeout, #22680).
func openCopyOfTemplate(t testing.TB, path string) (*DB, error) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, migratedTemplate(t), 0o644); err != nil {
		return nil, err
	}
	return OpenPrepared(context.Background(), path)
}
