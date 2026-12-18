package routes

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// seedRealisticFolders writes `folders` session folders of `per` settled records each, as an agent's uploads are: a 40-character name, the
// digest, who made it, its board, working folder, document and series ids (about 450 bytes of JSON a record).
func seedRealisticFolders(t testing.TB, coralDir string, folders, per int) []string {
	t.Helper()
	old := time.Now().Add(-time.Hour)
	var sids []string
	for f := 0; f < folders; f++ {
		sid := fmt.Sprintf("standalone-%03d", f)
		sids = append(sids, sid)
		dir := uploadsDir(coralDir, sid)
		require.NoError(t, os.MkdirAll(dir, 0o755))
		for i := 0; i < per; i++ {
			id := fmt.Sprintf("%064x", f*per+i+1)
			rec, _ := json.Marshal(agentUploadRecord{
				agentArtifactMeta: agentArtifactMeta{Name: fmt.Sprintf("a-report-with-a-long-name-%03d-%04d.md", f, i), MediaType: "text/markdown", Size: 2048, Digest: "sha256:" + id},
				CreatedAt:         "2026-12-01T10:00:00Z", Uploader: "Frontend Dev 4", Role: "Frontend Dev", Board: "coral-go-team",
				Folder: "/Users/someone/Software/coral/worktrees/feature-" + fmt.Sprint(f), DocID: strings.Repeat("d", 32), SeriesID: strings.Repeat("s", 32), Version: i,
			})
			p := filepath.Join(dir, id+".json")
			require.NoError(t, os.WriteFile(p, rec, 0o644))
			require.NoError(t, os.Chtimes(p, old, old))
		}
		require.NoError(t, os.Chtimes(dir, old, old))
	}
	return sids
}

// A Coral with 200 folders and 26,000 records keeps all of them: the second read of every folder reads no record file from disk (task #27649).
func TestUploadCacheKeepsTwoHundredFoldersOfRealRecords(t *testing.T) {
	if testing.Short() {
		t.Skip("writes 26,000 record files")
	}
	coral := t.TempDir()
	sids := seedRealisticFolders(t, coral, 200, 130)
	reads := countUploadReads(t)
	var c uploadDirCache
	for _, sid := range sids {
		require.Len(t, c.list(coral, sid), 130)
	}
	assert.EqualValues(t, 26000, reads.Load(), "the first read of every record")
	reads.Store(0)
	for _, sid := range sids {
		require.Len(t, c.list(coral, sid), 130)
	}
	assert.EqualValues(t, 0, reads.Load(), "the second read comes from the cache")
	assert.Len(t, c.dirs, 200)
	t.Logf("accounted %d MiB for 26,000 records (%d bytes a record)", c.retainedBytes>>20, c.retainedBytes/26000)
}

// The weight is about what a record holds, not four times its file.
func TestUploadDirWeightIsAboutWhatARecordHolds(t *testing.T) {
	coral := t.TempDir()
	seedRealisticFolders(t, coral, 1, 1000)
	var c uploadDirCache
	c.list(coral, "standalone-000")
	per := c.retainedBytes / 1000
	assert.Greater(t, per, int64(700), "two struct copies, the key and the text")
	assert.Less(t, per, int64(1500), "not the 2.8 KB of the old 4x-the-file estimate")
}

// A folder the cache has to let go is said once a minute, with counts and no folder name.
func TestUploadCacheSaysOnceAMinuteThatItLetFoldersGo(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelWarn})))
	defer slog.SetDefault(prev)
	coral := t.TempDir()
	sids := seedRealisticFolders(t, coral, 6, 20)
	c := uploadDirCache{maxDirs: 2, maxBytes: 1 << 30}
	for _, sid := range sids {
		c.list(coral, sid)
	}
	require.Equal(t, 1, strings.Count(buf.String(), "upload record cache let folders go"), buf.String())
	assert.Contains(t, buf.String(), "evicted=")
	assert.NotContains(t, buf.String(), "standalone-")
	assert.NotContains(t, buf.String(), coral)
	for _, sid := range sids {
		c.list(coral, sid)
	}
	assert.Equal(t, 1, strings.Count(buf.String(), "upload record cache let folders go"), "no second line inside the minute")
	// a folder over the whole budget is refused, and counted
	buf.Reset()
	c2 := uploadDirCache{maxBytes: 1 << 10}
	c2.list(coral, sids[0])
	assert.Contains(t, buf.String(), "refused_over_budget=1")
}

// probe (not run by default): the cost of reading 200 folders twice, as the artifacts list does, and what the process holds after it.
func TestProbeUploadCache27649(t *testing.T) {
	if os.Getenv("PROBE_27649") == "" {
		t.Skip("probe")
	}
	coral := t.TempDir()
	sids := seedRealisticFolders(t, coral, 200, 130)
	var c uploadDirCache
	for _, sid := range sids { // warm: the first read of everything
		c.list(coral, sid)
	}
	reads := countUploadReads(t)
	var ms []float64
	cpu0, _ := processCPU()
	for round := 0; round < 20; round++ {
		t0 := time.Now()
		for _, sid := range sids {
			c.list(coral, sid)
		}
		ms = append(ms, float64(time.Since(t0).Microseconds())/1000)
	}
	cpuEnd, _ := processCPU()
	cpu := cpuEnd - cpu0
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	var sum float64
	for _, v := range ms {
		sum += v
	}
	hits := 20*200 - int(reads.Load())/130 // a folder read from disk is 130 record reads
	t.Logf("PROBE 200 folders x 130 records, 20 rounds of all 200 folders: mean %.1f ms a round (%.2f ms a folder); record files read %d (%.1f%% of the folder reads came from the cache); cpu %.2fs; heap in use %d MiB; accounted %d MiB, %d folders kept",
		sum/20, sum/20/200, reads.Load(), 100*float64(hits)/4000, cpu.Seconds(), m.HeapAlloc>>20, c.retainedBytes>>20, len(c.dirs))
}
