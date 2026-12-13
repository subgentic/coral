//go:build unix

package routes

import (
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// bgFIFOEscape: a FIFO in the output file's place is refused, not read (a read would block).
func bgFIFOEscape(t *testing.T, root, good string) {
	t.Helper()
	fifo := filepath.Join(filepath.Dir(good), "bk7.output")
	require.NoError(t, syscall.Mkfifo(fifo, 0o600))
	done := make(chan error, 1)
	go func() {
		_, _, err := readBackgroundOutputTail(filepath.ToSlash(fifo), "bk7", bgSID, 1024, bgRootsFor(root))
		done <- err
	}()
	select {
	case err := <-done:
		assert.ErrorIs(t, err, errBgOutputRefused)
	case <-time.After(5 * time.Second):
		t.Fatal("reading a FIFO blocked")
	}
}
