package routes

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/transcriptlink"
)

func presenceLine(i int) string {
	return fmt.Sprintf(`{"type":"user","timestamp":"2026-10-15T10:00:%02dZ","message":{"role":"user","content":"saved note number %04d"}}`+"\n", i%60, i)
}

func presenceKeyOf(secret []byte, i int) string {
	return messageKey(secret, map[string]any{"type": "user", "timestamp": fmt.Sprintf("2026-10-15T10:00:%02dZ", i%60), "content": fmt.Sprintf("saved note number %04d", i)})
}

// Task #22516: a list that finds a live session grown reads what was appended, not the transcript again from its first line. Proved without a clock: after the first read a
// message in the middle of the file is spoilt (same length, so the file only grew); a read from the top would no longer find it, a read of the appended part still knows it.
func TestSavedPresenceReadsAGrownTranscriptFromWhereItEnded(t *testing.T) {
	projects := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", projects)
	wd := t.TempDir()
	const sid = "dddddddd-2516-4000-8000-0000000000d1"
	path := filepath.Join(projects, transcriptlink.ClaudeProjectDirName(wd), sid+".jsonl")
	require.NoError(t, os.MkdirAll(filepath.Dir(path), 0o755))
	var body strings.Builder
	for i := 0; i < 200; i++ {
		body.WriteString(presenceLine(i))
	}
	require.NoError(t, os.WriteFile(path, []byte(body.String()), 0o644))
	secret := []byte("s")
	var feeds presenceFeeds
	got, p := feeds.read(secret, sid, wd, "claude", []string{presenceKeyOf(secret, 5), presenceKeyOf(secret, 100), presenceKeyOf(secret, 200)})
	require.NotNil(t, got)
	assert.Equal(t, path, p)
	assert.Equal(t, map[string]bool{presenceKeyOf(secret, 5): true, presenceKeyOf(secret, 100): true, presenceKeyOf(secret, 200): false}, got)

	// spoil message 100 in place (same length), then append message 200
	raw, err := os.ReadFile(path)
	require.NoError(t, err)
	spoilt := strings.Replace(string(raw), "saved note number 0100", "saved note number 9999", 1)
	require.NotEqual(t, string(raw), spoilt)
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_TRUNC, 0o644)
	require.NoError(t, err)
	_, err = f.WriteString(spoilt + presenceLine(200))
	require.NoError(t, err)
	require.NoError(t, f.Close())

	got, _ = feeds.read(secret, sid, wd, "claude", []string{presenceKeyOf(secret, 5), presenceKeyOf(secret, 100), presenceKeyOf(secret, 200)})
	assert.True(t, got[presenceKeyOf(secret, 200)], "the appended message is found")
	assert.True(t, got[presenceKeyOf(secret, 100)], "a message read before is still known: the first 200 lines were not read again")
	assert.True(t, got[presenceKeyOf(secret, 5)])

	// a transcript replaced by another (shorter) one forgets what the old one had
	require.NoError(t, os.WriteFile(path, []byte(strings.ReplaceAll(presenceLine(0), "0000", "7777")+presenceLine(1)), 0o644))
	got, _ = feeds.read(secret, sid, wd, "claude", []string{presenceKeyOf(secret, 5), presenceKeyOf(secret, 1)})
	assert.False(t, got[presenceKeyOf(secret, 5)], "a replaced file's old messages are gone")
	assert.True(t, got[presenceKeyOf(secret, 1)])
}

func TestSavedPresenceFeedsDropOneSessionWhenFull(t *testing.T) {
	var feeds presenceFeeds
	for i := 0; i < maxPresenceFeeds+1; i++ {
		feeds.feed(fmt.Sprintf("s%d", i))
	}
	assert.Len(t, feeds.feeds, maxPresenceFeeds, "one went, not all")
}
