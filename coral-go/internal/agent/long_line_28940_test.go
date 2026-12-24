package agent

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A transcript line over 1 MB used to end the Codex, Antigravity and Pi parses at that line: the
// session was stored with a short message count and a search body that stopped there (#28940).
// Each parser must read a file with a 2 MB line in the middle as it reads the same file without it.
func TestHistoryParsersReadPastALineOver1MB(t *testing.T) {
	pad := strings.Repeat("x", 2<<20)
	type parsed func(path string) (*IndexedSession, error)
	cases := []struct {
		name  string
		name2 string
		head  []string
		noise string
		tail  []string
		parse parsed
	}{
		{
			name: "codex", name2: "rollout-2026-06-03T21-37-01-019e90eb-a08a-7511-a410-23e7ae3e62a8.jsonl",
			head:  []string{`{"timestamp":"2026-06-04T04:37:22.296Z","type":"event_msg","payload":{"type":"user_message","message":"first question","images":[]}}`},
			noise: `{"timestamp":"2026-06-04T04:37:23.000Z","type":"response_item","payload":{"type":"function_call_output","output":"` + pad + `"}}`,
			tail: []string{`{"timestamp":"2026-06-04T04:37:28.017Z","type":"event_msg","payload":{"type":"agent_message","message":"the last answer","phase":"final_answer"}}`,
				`{"timestamp":"2026-06-04T04:37:29.017Z","type":"event_msg","payload":{"type":"user_message","message":"second question","images":[]}}`},
			parse: func(p string) (*IndexedSession, error) { return parseCodexSession(p, 1) },
		},
		{
			name: "agy", name2: "conv.jsonl",
			head:  []string{`{"type":"USER_INPUT","content":"first question","created_at":"2026-10-23T00:00:00Z"}`},
			noise: `{"type":"CHECKPOINT","blob":"` + pad + `","created_at":"2026-10-23T00:00:01Z"}`,
			tail: []string{`{"type":"PLANNER_RESPONSE","content":"the last answer","created_at":"2026-10-23T00:00:02Z"}`,
				`{"type":"USER_INPUT","content":"second question","created_at":"2026-10-23T00:00:03Z"}`},
			parse: func(p string) (*IndexedSession, error) { return parseAgyTranscriptSession("conv", p, 1) },
		},
		{
			name: "pi", name2: "session.jsonl",
			head: []string{`{"type":"session","id":"pi-1","timestamp":"2026-10-23T00:00:00Z"}`,
				`{"type":"message","timestamp":"2026-10-23T00:00:01Z","message":{"role":"user","content":[{"type":"text","text":"first question"}]}}`},
			noise: `{"type":"custom","data":"` + pad + `"}`,
			tail: []string{`{"type":"message","timestamp":"2026-10-23T00:00:02Z","message":{"role":"assistant","content":[{"type":"text","text":"the last answer"}]}}`,
				`{"type":"message","timestamp":"2026-10-23T00:00:03Z","message":{"role":"user","content":[{"type":"text","text":"second question"}]}}`},
			parse: func(p string) (*IndexedSession, error) { return parsePiSession(p, 1) },
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			write := func(sub string, lines []string) string {
				p := filepath.Join(dir, sub, c.name2)
				require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
				require.NoError(t, os.WriteFile(p, []byte(strings.Join(lines, "\n")+"\n"), 0o644))
				return p
			}
			plain := append(append([]string{}, c.head...), c.tail...)
			long := append(append(append([]string{}, c.head...), c.noise), c.tail...)
			want, err := c.parse(write("plain", plain))
			require.NoError(t, err)
			require.NotNil(t, want)
			got, err := c.parse(write("long", long))
			require.NoError(t, err)
			require.NotNil(t, got)
			assert.Greater(t, want.MessageCount, 2, "the fixture must hold messages after the long line")
			assert.Equal(t, want.MessageCount, got.MessageCount)
			assert.Equal(t, want.DisplaySummary, got.DisplaySummary)
			assert.Equal(t, want.LastTimestamp, got.LastTimestamp)
			assert.Contains(t, got.FTSBody, "second question")
		})
	}
}

func TestLineScannerSkipsAnOverlongLineAndKeepsReading(t *testing.T) {
	s := newLineScanner(strings.NewReader("a\n" + strings.Repeat("y", maxHistoryLine+10) + "\nb\r\nc"))
	var got []string
	for s.Scan() {
		got = append(got, s.Text())
	}
	require.NoError(t, s.Err())
	assert.Equal(t, []string{"a", "b", "c"}, got)
}

// With the session in two project folders, a resume copies the newest, not the first by name.
func TestPrepareResumeCopiesTheNewestSource(t *testing.T) {
	base := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", base)
	id := "11111111-2222-4333-8444-555555555555"
	old := filepath.Join(base, "a-old", id+".jsonl")
	fresh := filepath.Join(base, "z-new", id+".jsonl")
	for _, p := range []string{old, fresh} {
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
	}
	require.NoError(t, os.WriteFile(old, []byte("stale"), 0o644))
	require.NoError(t, os.WriteFile(fresh, []byte("fresh"), 0o644))
	require.NoError(t, os.Chtimes(old, time.Unix(1_700_000_000, 0), time.Unix(1_700_000_000, 0)))
	require.NoError(t, os.Chtimes(fresh, time.Unix(1_800_000_000, 0), time.Unix(1_800_000_000, 0)))

	(&ClaudeAgent{}).PrepareResume(id, "/work-abc")
	got, err := os.ReadFile(filepath.Join(base, "-work-abc", id+".jsonl"))
	require.NoError(t, err)
	assert.Equal(t, "fresh", string(got))
	left, _ := filepath.Glob(filepath.Join(base, "-work-abc", "*.tmp"))
	assert.Empty(t, left, "no temp file is left behind")
}

// A failed copy leaves no file at the target, so the next launch tries again instead of
// treating a partial file as the session.
func TestCopyFileAtomicLeavesNothingOnAFailure(t *testing.T) {
	dir := t.TempDir()
	dst := filepath.Join(dir, "out.jsonl")
	require.Error(t, copyFileAtomic(filepath.Join(dir, "missing.jsonl"), dst))
	_, err := os.Lstat(dst)
	assert.True(t, os.IsNotExist(err))

	src := filepath.Join(dir, "src.jsonl")
	require.NoError(t, os.WriteFile(src, []byte("whole"), 0o644))
	require.NoError(t, copyFileAtomic(src, dst))
	got, _ := os.ReadFile(dst)
	assert.Equal(t, "whole", string(got))
	info, err := os.Stat(dst)
	require.NoError(t, err)
	if runtime.GOOS != "windows" {
		assert.Equal(t, os.FileMode(0o600), info.Mode().Perm())
	}
}
