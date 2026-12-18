package routes

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fileCount is the number of rows collapseVersions would make, without making them (task #27649).
func TestFileCountIsTheLengthOfCollapseVersions(t *testing.T) {
	sid, prod := "s1", "Alice"
	mk := func(name, at, id string, session *string) teamArtifact {
		return teamArtifact{ID: id, Name: name, CreatedAt: at, managed: id, SessionID: session, ProducedBy: &prod}
	}
	items := []teamArtifact{
		mk("a.md", "2026-01-01T00:00:00Z", "1", &sid), mk("a.md", "2026-01-02T00:00:00Z", "2", &sid), mk("a.md", "2026-01-03T00:00:00Z", "3", &sid),
		mk("b.md", "2026-01-01T00:00:00Z", "4", &sid),
		{ID: "5", Name: "no key", CreatedAt: "2026-01-01T00:00:00Z"}, // no managed id: no key, a row of its own
		{ID: "6", Name: "no key", CreatedAt: "2026-01-02T00:00:00Z"},
	}
	assert.Equal(t, len(collapseVersions(items)), fileCount(items))
	assert.Equal(t, 4, fileCount(items))
	assert.Equal(t, 0, fileCount(nil))
}

func writeUploadRecord(t *testing.T, dir, name, at, task string) string {
	t.Helper()
	sum := sha256.Sum256([]byte(name + at + task))
	id := hex.EncodeToString(sum[:])
	rec, _ := json.Marshal(agentUploadRecord{agentArtifactMeta: agentArtifactMeta{Name: name, MediaType: "text/markdown", Size: 3, Digest: "sha256:" + id}, CreatedAt: at})
	require.NoError(t, os.WriteFile(filepath.Join(dir, id+".json"), rec, 0o644))
	return id
}

// A folder read again keeps its sorted list and merges in only what changed: the same list as a read of the whole folder, whatever was added, rewritten or removed in between.
func TestUploadDirListAfterChangesEqualsAFullRead(t *testing.T) {
	coralDir := t.TempDir()
	dir := uploadsDir(coralDir, sessAlice)
	require.NoError(t, os.MkdirAll(dir, 0o755))
	base := time.Now().UTC().Add(-time.Hour)
	var ids []string
	for i := 0; i < 30; i++ {
		ids = append(ids, writeUploadRecord(t, dir, fmt.Sprintf("f%d.md", i%5), base.Add(time.Duration(i)*time.Minute).Format(time.RFC3339), ""))
	}
	// settle dates the folder and its records an hour back, so they count as settled with no wait; each round
	// gets its own date, so a record rewritten in between never keeps the date it was cached with.
	round := 0
	settle := func() {
		t.Helper()
		round++
		at := time.Now().Add(-time.Hour).Add(time.Duration(round) * time.Second)
		entries, err := os.ReadDir(dir)
		require.NoError(t, err)
		for _, e := range entries {
			require.NoError(t, os.Chtimes(filepath.Join(dir, e.Name()), at, at))
		}
		require.NoError(t, os.Chtimes(dir, at, at))
	}
	settle()
	var c uploadDirCache
	first := c.list(coralDir, sessAlice)
	require.Len(t, first, 30)

	order := func(l []sessionUpload) []string {
		var out []string
		for _, u := range l {
			out = append(out, fmt.Sprintf("%s|%s|%d", u.id, u.rec.CreatedAt, u.rec.TaskID))
		}
		return out
	}
	check := func(what string) {
		t.Helper()
		got := order(c.list(coralDir, sessAlice))
		var fresh uploadDirCache
		assert.Equal(t, order(fresh.list(coralDir, sessAlice)), got, what)
	}
	check("nothing changed")
	// new records: one newest, one in the middle, one oldest
	writeUploadRecord(t, dir, "new-newest.md", time.Now().UTC().Format(time.RFC3339), "")
	writeUploadRecord(t, dir, "new-mid.md", base.Add(10*time.Minute+30*time.Second).Format(time.RFC3339), "")
	writeUploadRecord(t, dir, "new-oldest.md", base.Add(-time.Hour).Format(time.RFC3339), "")
	check("three added")
	settle()
	// one removed, one rewritten with another time
	require.NoError(t, os.Remove(filepath.Join(dir, ids[3]+".json")))
	rewritten := agentUploadRecord{agentArtifactMeta: agentArtifactMeta{Name: "f1.md", MediaType: "text/markdown", Size: 3, Digest: "sha256:" + ids[7]}, CreatedAt: base.Add(99 * time.Minute).Format(time.RFC3339), TaskID: 42}
	b, _ := json.Marshal(rewritten)
	require.NoError(t, os.WriteFile(filepath.Join(dir, ids[7]+".json"), b, 0o644))
	check("one removed, one rewritten")
	settle()
	check("settled again")
}
