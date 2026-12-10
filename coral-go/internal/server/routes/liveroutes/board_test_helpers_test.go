package liveroutes

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// liveBoard is what the Live tests used of the routes' board handler: its store, and the data folder a test may set.
type liveBoard struct {
	bs       *board.Store
	coralDir string
}

func newLiveBoard(t *testing.T) *liveBoard {
	t.Helper()
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board_test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	return &liveBoard{bs: bs}
}

// handlerFor is the handler as the server makes it (routes.NewLiveHandler): the data folder is read when it is first needed.
func handlerFor(h *liveBoard) *LiveHandler {
	return New(h.bs, func() string { return h.coralDir })
}
