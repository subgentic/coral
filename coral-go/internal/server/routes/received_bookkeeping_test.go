package routes

import (
	"context"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestReceivedBookkeepingBackgroundMerge(t *testing.T) {
	s := &artifactStore{dir: filepath.Join(t.TempDir(), "artifacts", "objects"), now: time.Now}
	entered, release := make(chan struct{}), make(chan struct{})
	var runs atomic.Int32
	old, deleted, added := strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)
	measure := func(ctx context.Context) map[string]receivedCount {
		runs.Add(1)
		close(entered)
		select {
		case <-release:
		case <-ctx.Done():
		}
		return map[string]receivedCount{old: {80, true}, deleted: {5, true}}
	}
	for i := 0; i < 8; i++ {
		s.startReceivedMeasurementUsing(measure)
	}
	<-entered
	t.Cleanup(s.receivedCancel)
	s.noteReceived(added, 90)
	s.noteReceived(added, 90) // several boards or pending promotion count once
	s.added(1000)             // local uploads never increase received bytes
	s.refreshReceived(deleted)
	s.mu.Lock()
	require.False(t, s.receivedReady, "background measurement must not block startup")
	require.EqualValues(t, 90, s.receivedBytes)
	s.mu.Unlock()
	close(release)
	require.Eventually(t, func() bool { s.mu.Lock(); defer s.mu.Unlock(); return s.receivedReady }, time.Second, time.Millisecond)
	require.EqualValues(t, 1, runs.Load())
	s.mu.Lock()
	require.EqualValues(t, 170, s.receivedBytes)
	require.Equal(t, 2, s.receivedObjects)
	s.mu.Unlock()
	s.removedObject(added, 90)
	s.mu.Lock()
	require.EqualValues(t, 170, s.receivedBytes)
	s.mu.Unlock()
	s.restoredObject(added, 90)
	s.mu.Lock()
	require.EqualValues(t, 170, s.receivedBytes)
	s.mu.Unlock()
}
