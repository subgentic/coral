package jsonl

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// Task #29009 (the 1,000-agent plan's N5). The reader's per-session caches (last message, current folder, context reset) were fixed sizes that emptied completely when full, and nothing bounded
// what the parsed chats of all sessions held together.

func scaleSessionID(i int) string { return fmt.Sprintf("29009000-0000-4000-8000-%012d", i) }

// scaleSessions writes n Claude transcripts, each with a person's message, a reply and the agent's folder, and returns their files.
func scaleSessions(t *testing.T, n int) []string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	project := filepath.Join(dir, "proj")
	require.NoError(t, os.MkdirAll(project, 0o755))
	files := make([]string, n)
	for i := range files {
		files[i] = filepath.Join(project, scaleSessionID(i)+".jsonl")
		lines := []string{
			fmt.Sprintf(`{"type":"user","cwd":"/work/a%d","timestamp":"2026-12-24T10:00:00.000Z","message":{"content":"Task %d please"}}`, i, i),
			fmt.Sprintf(`{"type":"assistant","cwd":"/work/a%d/wt","timestamp":"2026-12-24T10:00:05.000Z","message":{"content":[{"type":"text","text":"Reply %d."}]}}`, i, i),
		}
		require.NoError(t, os.WriteFile(files[i], []byte(strings.Join(lines, "\n")+"\n"), 0o644))
	}
	return files
}

func appendLine(t *testing.T, path, line string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o644)
	require.NoError(t, err)
	_, err = f.WriteString(line + "\n")
	require.NoError(t, err)
	require.NoError(t, f.Close())
}

// Same answer, old and new: a reader whose caches hold two sessions (so nearly every read finds its entry gone) answers every session exactly as a reader with room for all of them, poll after
// poll, as the transcripts grow. Leaving a cache costs a read, never an answer.
func TestAReaderWithTinyCachesGivesTheSameAnswers(t *testing.T) {
	const n = 30
	files := scaleSessions(t, n)
	roomy := NewSessionReader()
	tiny := NewSessionReader()
	type answer struct {
		last  LastMessage
		ok    bool
		dir   string
		reset ContextReset
	}
	ask := func(r *SessionReader, floor, i int) answer {
		sessionCacheFloorForTest = floor
		defer func() { sessionCacheFloorForTest = 0 }()
		var a answer
		a.last, a.ok = r.LastMessage(scaleSessionID(i), "", at.Claude)
		a.dir = r.CurrentDirectory(scaleSessionID(i), "", at.Claude)
		a.reset = r.ContextReset(scaleSessionID(i), "", at.Claude)
		return a
	}
	for round := 0; round < 4; round++ {
		for i := 0; i < n; i++ {
			want, got := ask(roomy, 0, i), ask(tiny, 2, i)
			require.Equal(t, want, got, "round %d, session %d", round, i)
			require.True(t, want.ok)
			if round == 0 {
				assert.Equal(t, fmt.Sprintf("Reply %d.", i), want.last.Text)
				assert.Equal(t, fmt.Sprintf("/work/a%d/wt", i), want.dir)
			}
			tiny.lastMu.Lock()
			held, size := tiny.lastMessages.Len(), tiny.lastMessages.Cap()
			tiny.lastMu.Unlock()
			require.Equal(t, 2, size)
			if round > 0 || i >= 1 {
				require.Equal(t, 2, held, "a full cache stays full: it drops one entry for the one it adds, never all of them")
			}
		}
		for i := round % 3; i < n; i += 3 { // some agents go on working between the polls
			appendLine(t, files[i], fmt.Sprintf(`{"type":"assistant","cwd":"/work/a%d/r%d","timestamp":"2026-12-24T10:0%d:00.000Z","message":{"content":[{"type":"text","text":"Round %d of %d."}]}}`, i, round, round+1, round, i))
		}
	}
	a := ask(roomy, 0, 0)
	assert.Equal(t, "Round 3 of 0.", a.last.Text)
	assert.Equal(t, "/work/a0/r3", a.dir)
}

// Five times the agents cost five times the reads, with no cliff: sized for its agents, the reader reads each transcript once and answers the later polls from its cache. With the fixed size the
// cache was too small for the larger team and every poll read every transcript again (the old code emptied it, the same cost in bursts).
func TestFiveTimesTheAgentsReadFiveTimesTheBytes(t *testing.T) {
	sessionCacheFloorForTest = 100 // stands for the fixed 4,096: the smaller team fits, the larger does not
	defer func() { sessionCacheFloorForTest = 0 }()
	const small, large = 40, 200 // 100 fits 40 agents twice over (two entries an agent), not 200
	scaleSessions(t, large)
	poll := func(r *SessionReader, agents int) int64 {
		before := LastMessageBytesRead()
		for round := 0; round < 5; round++ {
			for i := 0; i < agents; i++ {
				_, ok := r.LastMessage(scaleSessionID(i), "", at.Claude)
				require.True(t, ok)
			}
		}
		return LastMessageBytesRead() - before
	}
	sized := func(agents int) *SessionReader {
		r := NewSessionReader()
		r.SizeFor(agents)
		return r
	}
	one := poll(sized(small), small)
	five := poll(sized(large), large)
	require.Positive(t, one)
	assert.InDelta(t, float64(5*one), float64(five), float64(one), "five times the agents: five times the bytes read (each transcript once), got %d and %d", one, five)

	unsized := poll(NewSessionReader(), large) // never told its agents: too small, it reads them again at every poll
	assert.Greater(t, unsized, 3*five, "the same team in a cache of the fixed size reads every transcript at every poll")
	last, dirs, resets := sized(5000).sessionCacheSizes()
	assert.Equal(t, [3]int{10000, 10000, 10000}, [3]int{last, dirs, resets}, "5,000 agents: room for each one's session and the one it resumed from")
	last, dirs, resets = sized(3).sessionCacheSizes()
	assert.Equal(t, [3]int{100, 100, 100}, [3]int{last, dirs, resets}, "never under the floor")
}

// chatSession writes a Claude transcript of n replies of about size bytes each.
func chatSession(t *testing.T, dir string, i, n, size int) {
	t.Helper()
	var b strings.Builder
	for m := 0; m < n; m++ {
		fmt.Fprintf(&b, `{"type":"assistant","timestamp":"2026-12-24T10:00:00.000Z","message":{"content":[{"type":"text","text":"s%d m%d %s"}]}}`+"\n", i, m, strings.Repeat("x", size))
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, scaleSessionID(i)+".jsonl"), []byte(b.String()), 0o644))
}

// One bound on all the parsed chats together: past it the chats read longest ago keep only their newest messages, and every page of every chat still reads the same, the older ones from the file.
func TestTheParsedChatsOfAllSessionsShareOneBound(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	project := filepath.Join(dir, "proj")
	require.NoError(t, os.MkdirAll(project, 0o755))
	const sessions, messages, size = 6, 40, 2000 // about 80 KiB of text a chat
	for i := 0; i < sessions; i++ {
		chatSession(t, project, i, messages, size)
	}
	ctx := context.Background()
	want := make([][]map[string]any, sessions)
	free := NewSessionReader() // no bound in reach: what every chat reads as
	for i := range want {
		want[i] = free.ReadTranscriptContext(ctx, scaleSessionID(i), "", at.Claude).All(ctx)
		require.Len(t, want[i], messages)
	}
	oneChat := free.WindowBytes() / sessions
	require.Greater(t, oneChat, int64(messages*size))
	assert.Equal(t, oneChat*sessions, free.WindowBytes(), "the reader counts what all its chats hold")

	defer SetTranscriptTotalForTest(2*oneChat+oneChat/2, 3, 1<<20)() // room for two chats and a half; a trimmed chat keeps 3 messages
	r := NewSessionReader()
	for i := 0; i < sessions; i++ {
		tr := r.ReadTranscriptContext(ctx, scaleSessionID(i), "", at.Claude)
		require.Equal(t, messages, tr.Total)
		assert.LessOrEqual(t, r.WindowBytes(), 2*oneChat+oneChat/2, "after chat %d: never over the bound", i)
	}
	held := func(i int) (window, base int) {
		c := r.getOrCreateSessionCache(scaleSessionID(i))
		c.mu.Lock()
		defer c.mu.Unlock()
		return len(c.messages), c.base
	}
	w, base := held(0)
	assert.Equal(t, 3, w, "the chat read longest ago keeps its newest messages only")
	assert.Equal(t, messages-3, base, "and counts the ones it let go")
	w, _ = held(sessions - 1)
	assert.Equal(t, messages, w, "the chat just read is whole")

	// every chat, trimmed or not, reads exactly as the unbounded reader's: all of it, a page from its start, its last page
	for i := 0; i < sessions; i++ {
		tr := r.ReadTranscriptContext(ctx, scaleSessionID(i), "", at.Claude)
		require.Equal(t, messages, tr.Total, "chat %d", i)
		require.Equal(t, want[i], tr.All(ctx), "chat %d reads the same", i)
		require.Equal(t, want[i][5:9], tr.Slice(ctx, 5, 9), "chat %d, an old page", i)
		require.Equal(t, want[i][messages-2:], tr.Slice(ctx, messages-2, messages), "chat %d, its last page", i)
	}
	// a chat that grows after it was trimmed: the new messages join its window, numbered after the ones it let go
	appendLine(t, filepath.Join(project, scaleSessionID(0)+".jsonl"), `{"type":"assistant","timestamp":"2026-12-24T11:00:00.000Z","message":{"content":[{"type":"text","text":"one more"}]}}`)
	got, total := r.ReadAllMessagesContext(ctx, scaleSessionID(0), "", at.Claude)
	fresh, freshTotal := NewSessionReader().ReadAllMessagesContext(ctx, scaleSessionID(0), "", at.Claude)
	require.Equal(t, messages+1, total)
	require.Equal(t, freshTotal, total)
	require.Equal(t, fresh, got)

	// a chat being read right now is passed over, and the read that wanted room does not wait for it
	busy := r.getOrCreateSessionCache(scaleSessionID(sessions - 1))
	r.ReadTranscriptContext(ctx, scaleSessionID(sessions-1), "", at.Claude)
	busy.mu.Lock()
	before := len(busy.messages)
	for i := 0; i < sessions-1; i++ {
		r.ClearSession(scaleSessionID(i))
		r.ReadTranscriptContext(ctx, scaleSessionID(i), "", at.Claude) // each read whole again: over the bound, with the busy chat the oldest
	}
	assert.Equal(t, before, len(busy.messages), "the chat in use is untouched")
	busy.mu.Unlock()

	// a session that ends gives its bytes back
	dropped := r.Retain(func(string) bool { return false })
	assert.Equal(t, sessions, dropped)
	assert.Zero(t, r.WindowBytes(), "nothing is held, nothing is counted")
}
