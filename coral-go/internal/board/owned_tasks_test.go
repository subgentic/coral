package board

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

// ownedFixture is a board the size of the live one: thousands of tasks, nearly all done, and 40 agents who each hold a few open ones.
func ownedFixture(tb testing.TB, done int) (*Store, []string) {
	tb.Helper()
	s, err := NewStoreWithKey(filepath.Join(tb.TempDir(), "b.db"), "")
	require.NoError(tb, err)
	tb.Cleanup(func() { s.Close() })
	ctx := context.Background()
	var names []string
	for i := 0; i < 40; i++ {
		n := fmt.Sprintf("Agent %d", i)
		names = append(names, n)
		_, err := s.Subscribe(ctx, "team", n, "Dev", "claude-"+n, nil, "all")
		require.NoError(tb, err)
	}
	for i := 0; i < done; i++ {
		_, err := s.CreateTask(ctx, "team", fmt.Sprintf("old %d", i), "body", "medium", "Orchestrator", names[i%40])
		require.NoError(tb, err)
	}
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'completed' WHERE board_id = 'team'`)
	require.NoError(tb, err)
	for i := 0; i < 60; i++ {
		_, err := s.CreateTask(ctx, "team", fmt.Sprintf("open %d", i), "", "medium", "Orchestrator", names[i%40])
		require.NoError(tb, err)
	}
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'in_progress' WHERE board_id = 'team' AND title LIKE 'open 1%'`)
	require.NoError(tb, err)
	return s, names
}

// The cheap read answers as the full list does: the same open owned tasks, no done ones, no unowned ones.
func TestOwnedOpenTasksAreTheOpenOwnedTasksOfTheFullList(t *testing.T) {
	s, _ := ownedFixture(t, 50)
	ctx := context.Background()
	_, err := s.CreateTask(ctx, "team", "nobody's", "", "medium", "Orchestrator")
	require.NoError(t, err)
	all, err := s.ListTasks(ctx, "team")
	require.NoError(t, err)
	want := map[OwnedTask]int{}
	for _, tk := range all {
		if tk.AssignedTo != nil && *tk.AssignedTo != "" && (tk.Status == "pending" || tk.Status == "blocked" || tk.Status == "in_progress" || tk.Status == "review" || tk.Status == "review_pending") {
			want[OwnedTask{AssignedTo: *tk.AssignedTo, Status: tk.Status, GoalHeld: tk.GoalHeld}]++
		}
	}
	got := map[OwnedTask]int{}
	rows, err := s.OwnedOpenTasks(ctx, "team")
	require.NoError(t, err)
	for _, r := range rows {
		got[OwnedTask{AssignedTo: r.AssignedTo, Status: r.Status, GoalHeld: r.GoalHeld}]++
	}
	require.Equal(t, want, got)
	require.NotEmpty(t, got)
}

// One auto-sleep pass asks "does this agent hold a task" for each of 40 agents. The old way listed and decoded every task each time; the new one reads only the open owned rows.
func BenchmarkAutoSleepPassOldListTasksPerAgent(b *testing.B) {
	s, names := ownedFixture(b, 3000)
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for _, n := range names {
			tasks, _ := s.ListTasks(ctx, "team")
			for _, t := range tasks {
				if t.AssignedTo != nil && SameIdentity(*t.AssignedTo, n) && (t.Status == "in_progress" || t.Status == "review" || t.Status == "pending" && !t.GoalHeld) {
					break
				}
			}
		}
	}
}

func BenchmarkAutoSleepPassOwnedOpenTasksPerAgent(b *testing.B) {
	s, names := ownedFixture(b, 3000)
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for _, n := range names {
			tasks, _ := s.OwnedOpenTasks(ctx, "team")
			for _, t := range tasks {
				if SameIdentity(t.AssignedTo, n) && (t.Status == "in_progress" || t.Status == "review" || t.Status == "pending" && !t.GoalHeld) {
					break
				}
			}
		}
	}
}
