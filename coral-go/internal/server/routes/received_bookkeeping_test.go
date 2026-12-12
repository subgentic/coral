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

func TestReceivedRefreshDoesNotBlockCountersOrLoseWrites(t *testing.T) {
	s := &artifactStore{receivedReady: true}
	id := strings.Repeat("d", 64)
	entered, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var runs int
	go func() {
		s.refreshReceivedUsing(map[string]bool{id: true}, func([]string) map[string]receivedCount {
			runs++
			if runs == 1 {
				close(entered)
				<-release
				return nil
			}
			return map[string]receivedCount{id: {9, true}}
		})
		close(done)
	}()
	<-entered
	read := make(chan struct{})
	go func() { s.noteReceived(id, 9); s.mu.Lock(); _ = s.receivedBytes; s.mu.Unlock(); close(read) }()
	select {
	case <-read:
	case <-time.After(time.Second):
		close(release)
		<-done
		t.Fatal("receipt metadata scan held the counter lock")
	}
	close(release)
	<-done
	require.Equal(t, 2, runs, "a concurrent write invalidates the first scan")
	require.EqualValues(t, 9, s.receivedBytes)
	require.Equal(t, 1, s.receivedObjects)
}

func TestReceivedRefreshYieldsToContinuousWrites(t *testing.T) {
	s := &artifactStore{dir: filepath.Join(t.TempDir(), "artifacts", "objects"), now: time.Now, receivedReady: true}
	id, writer := strings.Repeat("e", 64), strings.Repeat("f", 64)
	s.noteReceived(id, 9)
	runs := 0
	s.refreshReceivedUsing(map[string]bool{id: true}, func([]string) map[string]receivedCount {
		runs++
		if runs > 3 {
			t.Fatal("refresh kept retrying while receipts changed on every pass")
		}
		s.noteReceived(writer, 1)
		return nil
	})
	require.Equal(t, 3, runs)
	require.EqualValues(t, 10, s.receivedBytes, "exhaustion must keep valid counters including concurrent writes")
	// No record for id exists on disk. The next write must retry its deferred
	// reconciliation without needing another delete/prune call.
	s.noteReceived(writer, 1)
	require.EqualValues(t, 1, s.receivedBytes)
	require.Equal(t, 1, s.receivedObjects)
}
