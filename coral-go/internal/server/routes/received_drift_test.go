package routes

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func receivedReadyForTest(t *testing.T, dir string) *artifactStore {
	t.Helper()
	s := storeFor(dir)
	require.Eventually(t, func() bool { s.mu.Lock(); defer s.mu.Unlock(); return s.receivedReady }, time.Second, time.Millisecond)
	return s
}

func TestReceivedTotalsSurviveOffload(t *testing.T) {
	be, id := offloadEnv(t)
	dir := be.b.coralDir
	s := receivedReadyForTest(t, dir)
	bh := &BoardHandler{coralDir: dir}
	require.NoError(t, bh.writeCrossTeamRecord("received", crossTeamArtifactRecord{ID: id, Board: "received", Size: 13}))
	n, _ := be.b.Offload(context.Background())
	require.Equal(t, 1, n)
	used, count, _, _ := receivedUsage(dir, time.Now())
	require.EqualValues(t, 13, used)
	s.mu.Lock()
	got, objects := s.receivedBytes, s.receivedObjects
	s.mu.Unlock()
	require.Equal(t, used, got, "offload preserves receipts, so it preserves their total")
	require.Equal(t, count, objects)
}

func TestReceivedTotalsForgetPrunedPendingRecord(t *testing.T) {
	e := newArtifactEnv(t)
	s := receivedReadyForTest(t, e.dir)
	id := hexOf([]byte("pending total"))
	rec := crossTeamArtifactRecord{ID: id, Board: "beta", Size: 13}
	require.NoError(t, os.MkdirAll(filepath.Join(e.dir, "artifacts", "objects"), 0700))
	require.NoError(t, writeFileForTest(filepath.Join(e.dir, "artifacts", "objects", id), []byte("pending total")))
	require.NoError(t, e.h.writePendingReceipt(relaySrc, "pruned", rec))
	paths := pendingRecordPaths(e.dir, id)
	require.Len(t, paths, 1)
	require.NoError(t, os.WriteFile(paths[0], []byte("{broken"), 0600))
	e.h.sweepPending(filepath.Dir(paths[0]))
	require.FileExists(t, filepath.Join(e.dir, "artifacts", "objects", id), "record pruning leaves the bytes alone")
	used, count, _, _ := receivedUsage(e.dir, e.now)
	require.Zero(t, used)
	s.mu.Lock()
	got, objects := s.receivedBytes, s.receivedObjects
	s.mu.Unlock()
	require.Equal(t, used, got, "pruning the last receipt updates the cheap total")
	require.Equal(t, count, objects)
}

func TestReceivedTotalsPendingOffloadAndDelete(t *testing.T) {
	be, id := offloadEnv(t)
	dir := be.b.coralDir
	s := receivedReadyForTest(t, dir)
	bh := &BoardHandler{coralDir: dir}
	require.NoError(t, bh.writePendingReceipt(relaySrc, "offload", crossTeamArtifactRecord{ID: id, Board: "received", Size: 14}))
	n, _ := be.b.Offload(context.Background())
	require.Equal(t, 1, n)
	used, count, _, _ := receivedUsage(dir, time.Now())
	require.EqualValues(t, 14, used)
	s.mu.Lock()
	got, objects := s.receivedBytes, s.receivedObjects
	s.mu.Unlock()
	require.Equal(t, used, got)
	require.Equal(t, count, objects)
	_, _, found, err := deleteArtifactFiles(dir, id)
	require.NoError(t, err)
	require.True(t, found)
	s.mu.Lock()
	defer s.mu.Unlock()
	require.Zero(t, s.receivedBytes)
	require.Zero(t, s.receivedObjects)
}

func TestReceivedTotalsPruneKeepsOtherReceipt(t *testing.T) {
	e := newArtifactEnv(t)
	s := receivedReadyForTest(t, e.dir)
	id := hexOf([]byte("pending total"))
	rec := crossTeamArtifactRecord{ID: id, Board: "beta", Size: 13}
	require.NoError(t, os.MkdirAll(filepath.Join(e.dir, "artifacts", "objects"), 0700))
	require.NoError(t, os.WriteFile(filepath.Join(e.dir, "artifacts", "objects", id), []byte("pending total"), 0600))
	require.NoError(t, e.h.writePendingReceipt(relaySrc, "pruned", rec))
	require.NoError(t, e.h.writeCrossTeamRecord("received", rec))
	paths := pendingRecordPaths(e.dir, id)
	require.Len(t, paths, 1)
	require.NoError(t, os.WriteFile(paths[0], []byte("{broken"), 0600))
	e.h.sweepPending(filepath.Dir(paths[0]))
	s.mu.Lock()
	defer s.mu.Unlock()
	require.EqualValues(t, 13, s.receivedBytes)
	require.Equal(t, 1, s.receivedObjects)
}
