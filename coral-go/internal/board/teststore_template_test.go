package board

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

// The board package's own tests open a fresh store hundreds of times (testStore has about 500 callers), and each open ran
// the whole schema: about a second of a trivial test, so the package's ~1,100 tests took 28-34 minutes in one process and
// ran past the 25-30 minute limits of a plain `go test ./internal/board` on a loaded computer (task #27909). The schema is
// made once per test process and each test starts from a copy, as boardtest does for the other packages (which cannot be
// imported here: it imports this package).
var (
	preparedOnce  sync.Once
	preparedImage []byte
	preparedErr   error
)

// preparedBoardImage is the bytes of a freshly migrated board database with its message index built. Nothing is left on disk.
func preparedBoardImage() ([]byte, error) {
	preparedOnce.Do(func() {
		preparedImage, preparedErr = makePreparedBoardImage()
	})
	return preparedImage, preparedErr
}

func makePreparedBoardImage() ([]byte, error) {
	dir, err := os.MkdirTemp("", "coral-board-template-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	s, err := NewStoreWithKey(filepath.Join(dir, "migrated.db"), "")
	if err != nil {
		return nil, fmt.Errorf("board test template: %w", err)
	}
	defer s.Close()
	ctx := context.Background()
	// The open starts the message index's build in the background (#15040). Stop it and wait for it to end, then build the index here: on
	// an empty board that is a handful of statements, and the template then has it complete, so nothing is left to write when it is copied.
	if stop := s.msgIndexStop.Swap(nil); stop != nil {
		(*stop)()
	}
	s.bg.Wait()
	if messageSearchIndexWanted() && s.messageSearchIndexAvailable(ctx) {
		if err := s.BuildMessageSearchIndex(ctx); err != nil {
			return nil, fmt.Errorf("board test template: message index: %w", err)
		}
	}
	// VACUUM INTO writes one self-contained file: no write-ahead log to fold back in before its bytes are read.
	image := filepath.Join(dir, "template.db")
	if _, err := s.db.ExecContext(ctx, `VACUUM INTO ?`, image); err != nil {
		return nil, fmt.Errorf("board test template: %w", err)
	}
	return os.ReadFile(image)
}

// openPreparedStore writes the migrated template to path (which must not exist) and opens it without running the schema.
func openPreparedStore(t testing.TB, path string) *Store {
	t.Helper()
	img, err := preparedBoardImage()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, img, 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := NewStorePrepared(path)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// newPreparedStore is NewStoreWithKey(path, "") for a test's fresh path (one in its own t.TempDir()): the same store, from
// the migrated template.
func newPreparedStore(path string) (*Store, error) {
	if _, err := os.Stat(path); err == nil {
		return nil, fmt.Errorf("newPreparedStore: %s already exists: open it with NewStoreWithKey", path)
	}
	img, err := preparedBoardImage()
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, img, 0o644); err != nil {
		return nil, err
	}
	return NewStorePrepared(path)
}
