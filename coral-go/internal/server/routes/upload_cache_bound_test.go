package routes

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestUploadDirCacheEvictsLeastRecentlyUsed(t *testing.T) {
	coral := t.TempDir()
	var c uploadDirCache
	// Default count budget: 512 directories, including empty ones.
	for i := 0; i < 512; i++ {
		sid := fmt.Sprintf("cache-%d", i)
		writeSettledUploads(t, coral, sid, 0, 1)
		require.Len(t, c.list(coral, sid), 1)
	}
	c.list(coral, "cache-0") // keep the oldest inserted entry hot
	writeSettledUploads(t, coral, "cache-512", 0, 1)
	require.Len(t, c.list(coral, "cache-512"), 1)
	require.LessOrEqual(t, len(c.dirs), 512, "visiting new folders must not grow the cache without bound")
	_, hot := c.dirs[uploadsDir(coral, "cache-0")]
	require.True(t, hot)
	_, cold := c.dirs[uploadsDir(coral, "cache-1")]
	require.False(t, cold, "evict least recently accessed, not insertion order")
	require.Len(t, c.list(coral, "cache-1"), 1, "eviction must not lose list results")
}

func TestUploadDirCacheByteBudgetAndOversizedFolder(t *testing.T) {
	coral := t.TempDir()
	for i := 0; i < 4; i++ {
		writeSettledUploads(t, coral, fmt.Sprint("byte-", i), 0, 3)
	}
	var c uploadDirCache
	first := c.list(coral, "byte-0")
	c.maxBytes = c.retainedBytes * 2
	for i := 1; i < 4; i++ {
		require.Len(t, c.list(coral, fmt.Sprint("byte-", i)), 3)
	}
	require.LessOrEqual(t, c.retainedBytes, c.maxBytes)
	require.Less(t, len(c.dirs), 4, "byte budget must evict even below the count limit")
	require.Equal(t, "f0.md", first[0].rec.Name, "eviction must not mutate an in-flight result")
	// A single folder above budget is returned, but not retained, and does not
	// evict the unrelated entries which fit.
	saved := len(c.dirs)
	writeSettledUploads(t, coral, "byte-large", 0, 32)
	require.Len(t, c.list(coral, "byte-large"), 32)
	_, kept := c.dirs[uploadsDir(coral, "byte-large")]
	require.False(t, kept)
	require.Equal(t, saved, len(c.dirs))
}

func TestUploadDirCacheRetainedHeapPlateaus(t *testing.T) {
	coral := t.TempDir()
	old := time.Now().Add(-time.Hour)
	const folders = 256
	for i := 0; i < folders; i++ {
		sid := fmt.Sprint("heap-", i)
		dir := uploadsDir(coral, sid)
		require.NoError(t, os.MkdirAll(dir, 0700))
		data, err := json.Marshal(agentUploadRecord{agentArtifactMeta: agentArtifactMeta{Name: strings.Repeat("x", 32<<10)}, CreatedAt: "2026-12-12T00:00:00Z"})
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(dir, strings.Repeat("a", 64)+".json"), data, 0600))
		require.NoError(t, os.Chtimes(dir, old, old))
	}
	c := uploadDirCache{maxDirs: 16, maxBytes: 1 << 20}
	for i := 0; i < 64; i++ {
		require.Len(t, c.list(coral, fmt.Sprint("heap-", i)), 1)
	}
	runtime.GC()
	var before runtime.MemStats
	runtime.ReadMemStats(&before)
	for i := 64; i < folders; i++ {
		require.Len(t, c.list(coral, fmt.Sprint("heap-", i)), 1)
		require.LessOrEqual(t, c.retainedBytes, c.maxBytes)
		require.LessOrEqual(t, len(c.dirs), c.maxDirs)
	}
	runtime.GC()
	var after runtime.MemStats
	runtime.ReadMemStats(&after)
	runtime.KeepAlive(&c)
	delta := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	t.Logf("64 -> 256 folders: retained heap delta %d bytes; accounted cache %d bytes, %d folders", delta, c.retainedBytes, len(c.dirs))
	require.Less(t, delta, int64(1<<20), "another 192 folders must not pin another 6 MiB of metadata")
}

func TestUploadDirCacheConcurrentEvictionAndRemoval(t *testing.T) {
	coral := t.TempDir()
	for i := 0; i < 12; i++ {
		writeSettledUploads(t, coral, fmt.Sprint("race-", i), 0, 2)
	}
	c := uploadDirCache{maxDirs: 3, maxBytes: 1 << 20}
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < 8; j++ {
				c.list(coral, fmt.Sprint("race-", i))
			}
		}(i)
	}
	wg.Wait()
	require.LessOrEqual(t, len(c.dirs), 3)
	var dir string
	for key := range c.dirs {
		dir = key
		break
	}
	entry := c.dirs[dir]
	prior := c.retainedBytes
	require.NoError(t, os.RemoveAll(dir))
	c.list(coral, filepath.Base(dir))
	require.Equal(t, prior-entry.weight, c.retainedBytes, "missing folders release their accounted memory")
}
