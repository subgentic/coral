package jsonl

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// #21057 (feature bets stage 2, task 9): the waste line per agent. From a Claude transcript: a cache expiry is a model call that came more than the cache's five minutes after the one before it and wrote its
// prompt again (cache writes beat cache reads); an idle compaction is a /compact typed at the prompt (compact_boundary, trigger manual), not the CLI's own mid-turn one (auto).
func wasteOf(t *testing.T, sid string, lines []string, from, to time.Time) (Waste, bool) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	project := filepath.Join(dir, "proj")
	require.NoError(t, os.MkdirAll(project, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(project, sid+".jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o644))
	return NewSessionReader().Waste(sid, "", at.Claude, from, to)
}

func wasteTurn(id, ts string, read, create int, extra string) string {
	return fmt.Sprintf(`{"type":"assistant","timestamp":%q,%s"message":{"id":%q,"content":[{"type":"text","text":"x"}],"usage":{"input_tokens":3,"cache_read_input_tokens":%d,"cache_creation_input_tokens":%d}}}`, ts, extra, id, read, create)
}

func compaction(ts, trigger string) string {
	return fmt.Sprintf(`{"type":"system","subtype":"compact_boundary","timestamp":%q,"compactMetadata":{"trigger":%q,"preTokens":170000,"postTokens":20000}}`, ts, trigger)
}

var (
	wasteFrom = time.Date(2026, 11, 10, 0, 0, 0, 0, time.UTC)
	wasteTo   = time.Date(2026, 11, 11, 0, 0, 0, 0, time.UTC)
)

func TestWaste_ACallAfterTheCacheTimeThatWroteItsPromptAgainIsAnExpiry(t *testing.T) {
	w, ok := wasteOf(t, "21057000-0000-4000-8000-000000000001", []string{
		wasteTurn("m1", "2026-11-10T04:00:00.000Z", 1000, 10, ""),
		wasteTurn("m2", "2026-11-10T04:01:00.000Z", 1010, 5, ""),  // a minute later, read: no
		wasteTurn("m3", "2026-11-10T04:10:00.000Z", 0, 5000, ""),  // nine minutes later, wrote it all again: an expiry
		wasteTurn("m4", "2026-11-10T04:11:00.000Z", 5000, 20, ""), // read again: no
		wasteTurn("m5", "2026-11-10T04:30:00.000Z", 5020, 40, ""), // twenty minutes later but the cache held (an hour cache): no
	}, wasteFrom, wasteTo)
	require.True(t, ok)
	assert.Equal(t, 1, w.CacheExpiries)
	assert.Equal(t, 0, w.IdleCompactions)
}

func TestWaste_AMessageWrittenAsSeveralEntriesIsOneCall(t *testing.T) {
	w, _ := wasteOf(t, "21057000-0000-4000-8000-000000000002", []string{
		wasteTurn("m1", "2026-11-10T04:00:00.000Z", 1000, 10, ""),
		wasteTurn("m2", "2026-11-10T04:10:00.000Z", 0, 5000, ""),
		wasteTurn("m2", "2026-11-10T04:10:01.000Z", 0, 5000, ""), // the same call's next block, the same usage
	}, wasteFrom, wasteTo)
	assert.Equal(t, 1, w.CacheExpiries)
}

func TestWaste_ASubagentsCallsAreNotTheAgents(t *testing.T) {
	w, _ := wasteOf(t, "21057000-0000-4000-8000-000000000003", []string{
		wasteTurn("m1", "2026-11-10T04:00:00.000Z", 1000, 10, ""),
		wasteTurn("s1", "2026-11-10T04:10:00.000Z", 0, 9000, `"isSidechain":true,`),
		wasteTurn("m2", "2026-11-10T04:10:30.000Z", 1010, 5, ""),
	}, wasteFrom, wasteTo)
	assert.Equal(t, 0, w.CacheExpiries, "the subagent has its own cache")
}

func TestWaste_OnlyAManualCompactionIsAnIdleOne(t *testing.T) {
	w, _ := wasteOf(t, "21057000-0000-4000-8000-000000000004", []string{
		wasteTurn("m1", "2026-11-10T04:00:00.000Z", 1000, 10, ""),
		compaction("2026-11-10T04:05:00.000Z", "manual"),
		compaction("2026-11-10T05:05:00.000Z", "auto"),
	}, wasteFrom, wasteTo)
	assert.Equal(t, 1, w.IdleCompactions, "a /compact typed at the prompt; the CLI's own auto one comes mid-turn")
}

func TestWaste_OnlyTheRangeCounts(t *testing.T) {
	w, _ := wasteOf(t, "21057000-0000-4000-8000-000000000005", []string{
		wasteTurn("m1", "2026-11-09T04:00:00.000Z", 1000, 10, ""),
		wasteTurn("m2", "2026-11-09T04:10:00.000Z", 0, 5000, ""), // before the range
		compaction("2026-11-09T04:20:00.000Z", "manual"),
		wasteTurn("m3", "2026-11-10T04:00:00.000Z", 5000, 10, ""),
		wasteTurn("m4", "2026-11-10T04:10:00.000Z", 0, 5000, ""), // in it
		compaction("2026-11-10T04:20:00.000Z", "manual"),
		wasteTurn("m5", "2026-11-11T04:10:00.000Z", 0, 5000, ""), // after it
	}, wasteFrom, wasteTo)
	assert.Equal(t, 1, w.CacheExpiries)
	assert.Equal(t, 1, w.IdleCompactions)
}

func TestWaste_OnlyAClaudeTranscriptHasThese(t *testing.T) {
	_, ok := NewSessionReader().Waste("21057000-0000-4000-8000-000000000006", "", at.Codex, wasteFrom, wasteTo)
	assert.False(t, ok)
	_, ok = NewSessionReader().Waste("no-such-session", "", at.Claude, wasteFrom, wasteTo)
	assert.False(t, ok, "no transcript, no figures: not zeros")
}

// #24529: a transcript that grew is read from where the last read stopped, and gives what a whole read gives; a transcript untouched since before the range is not read at all.
func TestWaste_AGrownTranscriptIsReadFromWhereItStoppedAndAgreesWithAWholeRead(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	sid := "24529000-0000-4000-8000-000000000001"
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "proj"), 0o755))
	path := filepath.Join(dir, "proj", sid+".jsonl")
	first := wasteTurn("m1", "2026-11-10T04:00:00.000Z", 1000, 10, "") + "\n" +
		`{"type":"user","message":{"content":"a tool result with no call in it"}}` + "\n" +
		wasteTurn("m2", "2026-11-10T04:10:00.000Z", 0, 5000, "") + "\n" // an expiry
	require.NoError(t, os.WriteFile(path, []byte(first+wasteTurn("m3", "2026-11-10T04:2", 0, 0, "")), 0o644)) // the last line is not finished
	r := NewSessionReader()
	w, ok := r.Waste(sid, "", at.Claude, wasteFrom, wasteTo)
	require.True(t, ok)
	assert.Equal(t, 1, w.CacheExpiries)
	kept := wasteCache.get(path)
	require.NotNil(t, kept)
	assert.Equal(t, int64(len(first)), kept.off, "the unfinished line is left for the next read")

	more := wasteTurn("m3", "2026-11-10T04:30:00.000Z", 0, 6000, "") + "\n" + // 20 minutes on, wrote again: a second expiry
		wasteTurn("m3", "2026-11-10T04:30:01.000Z", 0, 6000, "") + "\n" + // the same call's next block
		compaction("2026-11-10T04:40:00.000Z", "manual") + "\n"
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o644)
	require.NoError(t, err)
	// the unfinished line is completed into a valid one by overwriting it: rewrite the tail from the boundary
	require.NoError(t, f.Close())
	require.NoError(t, os.WriteFile(path, []byte(first+more), 0o644))
	w, ok = r.Waste(sid, "", at.Claude, wasteFrom, wasteTo)
	require.True(t, ok)
	whole := readWasteFile(path, at.Claude, nil, int64(len(first)+len(more)), time.Time{})
	require.NotNil(t, whole)
	grown := wasteCache.get(path)
	require.NotNil(t, grown)
	assert.Equal(t, whole.calls, grown.calls)
	assert.Equal(t, whole.compactions, grown.compactions)
	assert.Equal(t, 2, w.CacheExpiries)
	assert.Equal(t, 1, w.IdleCompactions)
}

func TestWaste_ATranscriptNotWrittenSinceBeforeTheRangeIsNotRead(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	sid := "24529000-0000-4000-8000-000000000002"
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "proj"), 0o755))
	path := filepath.Join(dir, "proj", sid+".jsonl")
	require.NoError(t, os.WriteFile(path, []byte(wasteTurn("m1", "2026-11-01T04:00:00.000Z", 0, 10, "")+"\n"), 0o644))
	old := wasteFrom.Add(-48 * time.Hour)
	require.NoError(t, os.Chtimes(path, old, old))
	w, ok := NewSessionReader().Waste(sid, "", at.Claude, wasteFrom, wasteTo)
	require.True(t, ok)
	assert.Equal(t, Waste{}, w)
	assert.Nil(t, wasteCache.get(path), "an old transcript is not parsed and kept")
}

// #24529: a long transcript is entered by time, not read from the top, and counts what a whole read counts for the range.
func TestWaste_ALongTranscriptIsEnteredByTimeAndAgreesWithAWholeRead(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	sid := "24529000-0000-4000-8000-000000000003"
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "proj"), 0o755))
	path := filepath.Join(dir, "proj", sid+".jsonl")
	pad := strings.Repeat("x", 2000)
	var b strings.Builder
	base := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	ts := base
	for i := 0; i < 6000; i++ { // about 12 MB over several weeks; every 7th call follows a 20 minute gap and writes its prompt again
		step, read, create := 2*time.Minute, 5000, 10
		if i%7 == 0 {
			step, read, create = 20*time.Minute, 0, 5000
		}
		ts = ts.Add(step)
		b.WriteString(wasteTurn(fmt.Sprintf("m%d", i), ts.Format(time.RFC3339Nano), read, create, "") + "\n")
		b.WriteString(`{"type":"user","timestamp":"` + ts.Format(time.RFC3339Nano) + `","message":{"content":"` + pad + `"}}` + "\n")
	}
	require.NoError(t, os.WriteFile(path, []byte(b.String()), 0o644))
	from := ts.Add(-5 * 24 * time.Hour) // the last 5 days
	to := ts.Add(time.Minute)
	r := NewSessionReader()
	got, ok := r.Waste(sid, "", at.Claude, from, to)
	require.True(t, ok)
	kept := wasteCache.get(path)
	require.NotNil(t, kept)
	assert.False(t, kept.since.IsZero(), "the parse began part way")
	assert.Less(t, len(kept.calls), 6000, "the old calls were not read")

	whole := readWasteFile(path, at.Claude, nil, int64(b.Len()), time.Time{})
	want := 0
	for i := 1; i < len(whole.calls); i++ {
		c := whole.calls[i]
		if !c.at.Before(from) && c.at.Before(to) && c.at.Sub(whole.calls[i-1].at) > CacheTTL && c.create > c.read {
			want++
		}
	}
	require.Greater(t, want, 0)
	assert.Equal(t, want, got.CacheExpiries)

	// a wider range than the kept parse covers reads again from further back
	wide, _ := r.Waste(sid, "", at.Claude, base, to)
	assert.Greater(t, wide.CacheExpiries, got.CacheExpiries)
}
