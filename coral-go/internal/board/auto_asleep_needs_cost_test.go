package board

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/jmoiron/sqlx"
	"github.com/stretchr/testify/require"
)

// sleepersRig is a board with n auto-asleep agents ("Agent 1".."Agent n", titled "Role 1".."Role n") and posts messages from a lead, every one tagging an agent.
func sleepersRig(tb testing.TB, n, posts int) (*Store, context.Context) {
	tb.Helper()
	dir := tb.TempDir()
	s, err := NewStoreWithKey(filepath.Join(dir, "board.db"), "")
	require.NoError(tb, err)
	tb.Cleanup(func() { s.Close() })
	sess, err := sqlx.Open("sqlite", filepath.Join(dir, "sessions.db")+"?_pragma=busy_timeout(5000)")
	require.NoError(tb, err)
	tb.Cleanup(func() { sess.Close() })
	sess.MustExec(`CREATE TABLE live_sessions (session_id TEXT PRIMARY KEY, is_sleeping INTEGER NOT NULL DEFAULT 0, sleep_reason TEXT)`)
	s.SetSessionsDB(sess)
	ctx := context.Background()
	_, err = s.Subscribe(ctx, "proj", "Lead", "Lead", "claude-lead", nil, "all")
	require.NoError(tb, err)
	for i := 1; i <= n; i++ {
		id := fmt.Sprintf("00000000-0000-4000-8000-%012d", i)
		_, err := s.Subscribe(ctx, "proj", fmt.Sprintf("Agent %d", i), fmt.Sprintf("Role %d", i), "claude-"+id, nil, "all")
		require.NoError(tb, err)
		sess.MustExec(`INSERT INTO live_sessions (session_id, is_sleeping, sleep_reason) VALUES (?, 1, 'idle')`, id)
	}
	for p := 0; p < posts; p++ {
		_, err := s.PostMessage(ctx, "proj", "Lead", fmt.Sprintf("@Agent %d please look at item %d of the list, and tell @Lead", p%n+1, p), nil)
		require.NoError(tb, err)
	}
	return s, ctx
}

// Task #26151: AutoAsleepNeeds asked UnreadTags for each auto-asleep agent, each scanning the board's messages since its last read with instr(lower(content)) and a
// regexp (6 to 8 s in every 30 s on a busy live board). A pass over a board that has not moved since the last one costs next to nothing, however many agents and messages.
func TestAutoAsleepNeedsCostDoesNotGrowWithAnUnchangedBoard(t *testing.T) {
	s, ctx := sleepersRig(t, 40, 2000)
	ns, err := s.AutoAsleepNeeds(ctx, nil)
	require.NoError(t, err)
	require.Len(t, ns, 40, "every agent is tagged")
	allocs := testing.AllocsPerRun(3, func() {
		if _, err := s.AutoAsleepNeeds(ctx, nil); err != nil {
			t.Fatal(err)
		}
	})
	t.Logf("allocations per pass over an unchanged board, 40 agents, 2000 messages: %.0f", allocs)
	require.Less(t, allocs, 20000.0, "a pass over an unchanged board does not read its messages again")
}

func BenchmarkAutoAsleepNeedsUnchangedBoard(b *testing.B) {
	s, ctx := sleepersRig(b, 40, 2000)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := s.AutoAsleepNeeds(ctx, nil); err != nil {
			b.Fatal(err)
		}
	}
}

// After a new post: one scan for all of the board's agents.
func BenchmarkAutoAsleepNeedsAfterAPost(b *testing.B) {
	s, ctx := sleepersRig(b, 40, 2000)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		b.StopTimer()
		if _, err := s.PostMessage(ctx, "proj", "Lead", "a note for nobody", nil); err != nil {
			b.Fatal(err)
		}
		b.StartTimer()
		if _, err := s.AutoAsleepNeeds(ctx, nil); err != nil {
			b.Fatal(err)
		}
	}
}
