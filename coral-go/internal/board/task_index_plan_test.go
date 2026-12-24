package board

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #28921 (SQL audit 1.2, 1.3): the reads that cross every board (DueTaskReminders, ReleaseLapsedParks, CurrentTasks) use a small index, not a scan of every task, and ActorsOfMany seeks by board.

func planOf(t *testing.T, s *Store, q string, args ...any) string {
	t.Helper()
	rows, err := s.db.Queryx("EXPLAIN QUERY PLAN "+q, args...)
	require.NoError(t, err)
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		require.NoError(t, rows.Scan(&id, &parent, &unused, &detail))
		plan = append(plan, detail)
	}
	return strings.Join(plan, " | ")
}

func seedManyTasks(t *testing.T, s *Store) {
	t.Helper()
	_, err := s.db.Exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
		INSERT INTO board_tasks (board_id, title, status, priority, created_by, assigned_to, created_at, remind_at, parked_reason, parked_until)
		SELECT 'team' || (i % 5), 't', CASE WHEN i % 50 = 0 THEN 'in_progress' WHEN i % 7 = 0 THEN 'pending' ELSE 'completed' END, 'medium', 'Orchestrator', CASE WHEN i % 7 = 0 THEN 'Dev' ELSE NULL END, '2026-10-20T08:00:00Z',
		CASE WHEN i % 500 = 0 THEN '2026-12-30T08:00:00Z' END, CASE WHEN i % 500 = 1 THEN 'wait' END, CASE WHEN i % 500 = 1 THEN '2026-12-30T08:00:00Z' END FROM n`)
	require.NoError(t, err)
	_, err = s.db.Exec(`ANALYZE`)
	require.NoError(t, err)
}

func TestReminderParkAndCurrentTaskReadsUseTheirIndexes(t *testing.T) {
	s := testStore(t)
	seedManyTasks(t, s)
	remind := planOf(t, s, `SELECT id FROM board_tasks WHERE remind_at IS NOT NULL AND reminded_at IS NULL AND remind_at <= ? ORDER BY remind_at, id`, "2027-01-01T00:00:00Z")
	require.Contains(t, remind, "idx_board_tasks_remind", remind)
	park := planOf(t, s, `SELECT id, board_id FROM board_tasks WHERE status = 'in_progress' AND `+lapsedParkSQL)
	require.Contains(t, park, "idx_board_tasks_parked_until", park)
	cur := planOf(t, s, `SELECT id FROM board_tasks WHERE status IN ('in_progress', 'pending') AND assigned_to IS NOT NULL`)
	require.Contains(t, cur, "idx_board_tasks_status_session", cur)
	require.NotContains(t, cur, "SCAN board_tasks", cur)
}

func TestActorsOfManySeeksByBoardAndSkipsTheQueryForNoBoards(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	require.NoError(t, s.NoteActor(ctx, "team", ActorTaskEdit, "7", "2", "Operator"))
	got, err := s.ActorsOfMany(ctx, nil, []string{ActorTaskEdit}, []string{"7"})
	require.NoError(t, err)
	require.Empty(t, got, "no boards, no rows")
	// more boards than one statement holds still answers
	boards := []string{"team"}
	for i := 0; i < 700; i++ {
		boards = append(boards, fmt.Sprintf("b%d", i))
	}
	got, err = s.ActorsOfMany(ctx, boards, []string{ActorTaskEdit}, []string{"7"})
	require.NoError(t, err)
	require.Len(t, got[ActorKey("team", ActorTaskEdit, "7")], 1)
	args := []any{"team", ActorTaskEdit, "7"}
	require.Contains(t, planOf(t, s, actorsOfManySQL(1, 1, 1), args...), "idx_record_actors_ref")
}
