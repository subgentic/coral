package board

import (
	"context"
	"fmt"
	"path/filepath"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29436: the board cap is read from the boards table by the insert itself, so two launches racing for the last place cannot both take it.
func TestCreateBoardCappedGivesTheLastPlaceToOneOfTwoRacingLaunches(t *testing.T) {
	ctx := context.Background()
	s, err := newPreparedStore(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	for i := 0; i < 19; i++ {
		_, err := s.CreateBoardCapped(ctx, fmt.Sprintf("team-%d", i), "collab:x", 20)
		require.NoError(t, err)
	}
	var wg sync.WaitGroup
	errs := make([]error, 6)
	start := make(chan struct{})
	for i := range errs {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			_, errs[i] = s.CreateBoardCapped(ctx, fmt.Sprintf("racer-%d", i), "collab:x", 20)
		}(i)
	}
	close(start)
	wg.Wait()
	made, refused := 0, 0
	for _, e := range errs {
		switch {
		case e == nil:
			made++
		case e == ErrBoardLimit:
			refused++
		default:
			t.Fatalf("unexpected error: %v", e)
		}
	}
	assert.Equal(t, 1, made, "exactly one racer takes the last place")
	assert.Equal(t, len(errs)-1, refused)
	keys, err := s.BoardKeys(ctx)
	require.NoError(t, err)
	assert.Len(t, keys, 20)
	_, err = s.CreateBoard(ctx, "owner-21st", "Operator")
	assert.NoError(t, err, "the uncapped CreateBoard (the owner's) is as before")
}
