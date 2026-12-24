package board

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/stretchr/testify/require"
)

// Task #29054: every team's pools in one read, for the Queues page.

func overviewOf(t *testing.T, s *Store) map[string]PoolOverview {
	t.Helper()
	all, err := s.PoolsOverview(context.Background())
	require.NoError(t, err)
	out := map[string]PoolOverview{}
	for _, p := range all {
		out[p.Board+"/"+p.Name] = p
	}
	require.Len(t, out, len(all), "a pool is listed once")
	return out
}

func stateOf(p PoolOverview) map[string]string {
	out := map[string]string{}
	for _, m := range p.Members {
		out[m.Name] = m.State
	}
	return out
}

func pooledTask(t *testing.T, s *Store, board, title, priority string, pool int64) *Task {
	t.Helper()
	task, err := s.CreateTask(context.Background(), board, title, "", priority, "Operator")
	require.NoError(t, err)
	require.NoError(t, s.SetTaskPool(context.Background(), board, task.ID, &pool))
	return task
}

func TestPoolsOverviewListsEveryBoardsPoolsWithMembersAndCounts(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	sess, err := sqlx.Open("sqlite", filepath.Join(t.TempDir(), "sessions.db"))
	require.NoError(t, err)
	t.Cleanup(func() { sess.Close() })
	sess.MustExec(`CREATE TABLE live_sessions (session_id TEXT PRIMARY KEY, is_sleeping INTEGER NOT NULL DEFAULT 0, sleep_reason TEXT, is_archived INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', stopped_at TEXT)`)
	s.SetSessionsDB(sess)

	for _, m := range [][3]string{{"alpha", "Orchestrator", "Orchestrator"}, {"alpha", "Dev A", "Developer"}, {"alpha", "Dev B", "Developer"}, {"alpha", "Dev C", "Developer"}, {"alpha", "Dev D", "Developer"},
		{"beta", "Dev A", "Developer"}, {"beta", "Writer", "Writer"}} {
		_, err := sub(s, ctx, m[0], m[1], m[2])
		require.NoError(t, err)
		sess.MustExec(`INSERT OR IGNORE INTO live_sessions (session_id) VALUES (?)`, m[1])
	}
	_, err = s.Subscribe(ctx, "alpha", "Dev E", "Developer", "", nil, "") // a member with no session
	require.NoError(t, err)
	sess.MustExec(`UPDATE live_sessions SET is_sleeping = 1, sleep_reason = 'idle' WHERE session_id = 'Dev B'`)
	sess.MustExec(`UPDATE live_sessions SET is_archived = 1 WHERE session_id = 'Dev D'`)

	backend, err := s.CreatePool(ctx, "alpha", "Backend")
	require.NoError(t, err)
	for _, m := range []string{"Dev A", "Dev B", "Dev D", "Dev E"} {
		require.NoError(t, s.AddPoolMember(ctx, "alpha", backend.ID, m))
	}
	docs, err := s.CreatePool(ctx, "beta", "Docs")
	require.NoError(t, err)
	require.NoError(t, s.AddPoolMember(ctx, "beta", docs.ID, "Writer"))

	goal, err := s.CreateGoal(ctx, "alpha", GoalInput{Title: "Faster builds", CreatedBy: "Operator"})
	require.NoError(t, err)
	backlog, err := s.CreateGoal(ctx, "alpha", GoalInput{Title: "Someday", State: "proposed", CreatedBy: "Operator"})
	require.NoError(t, err)

	low := pooledTask(t, s, "alpha", "Tidy the logs", "low", backend.ID)
	high := pooledTask(t, s, "alpha", "Fix the cache", "high", backend.ID)
	require.NoError(t, s.SetTaskGoal(ctx, "alpha", high.ID, &goal.ID))
	parked := pooledTask(t, s, "alpha", "Wait for the vendor", "critical", backend.ID)
	_, err = s.ParkTask(ctx, "alpha", parked.ID, "waiting on the vendor", time.Time{})
	require.NoError(t, err)
	held := pooledTask(t, s, "alpha", "A someday task", "medium", backend.ID)
	require.NoError(t, s.SetTaskGoal(ctx, "alpha", held.ID, &backlog.ID))
	pooledTask(t, s, "beta", "Write the guide", "medium", docs.ID)

	// Dev A works on a task on alpha; on beta the same name has nothing in progress.
	mine, err := s.CreateTask(ctx, "alpha", "Ship the endpoint", "", "high", "Operator", "Dev A")
	require.NoError(t, err)
	_, err = s.ClaimTask(ctx, "alpha", "Dev A", mine.ID)
	require.NoError(t, err)

	got := overviewOf(t, s)
	b := got["alpha/Backend"]
	require.Equal(t, backend.ID, b.ID)
	require.False(t, b.Builtin)
	require.Equal(t, map[string]string{"Dev A": PoolMemberWorking, "Dev B": PoolMemberSleeping, "Dev D": PoolMemberOffline, "Dev E": PoolMemberOffline}, stateOf(b))
	for _, m := range b.Members {
		if m.Name == "Dev A" {
			require.Equal(t, mine.ID, m.TaskID)
			require.Equal(t, "Ship the endpoint", m.TaskTitle)
		} else {
			require.Zero(t, m.TaskID, m.Name)
		}
	}
	require.Equal(t, 2, b.QueuedCount, "the parked task and the one held in a backlog goal are not ready")
	require.Equal(t, 2, b.ParkedCount)
	require.Equal(t, 1, b.InProgressCount)
	require.Len(t, b.QueuedTasks, 2)
	require.Equal(t, high.ID, b.QueuedTasks[0].ID, "highest priority first")
	require.Equal(t, "high", b.QueuedTasks[0].Priority)
	require.Equal(t, goal.ID, b.QueuedTasks[0].GoalID)
	require.Equal(t, "Faster builds", b.QueuedTasks[0].GoalTitle)
	require.NotEmpty(t, b.QueuedTasks[0].CreatedAt)
	require.Equal(t, low.ID, b.QueuedTasks[1].ID)
	require.Zero(t, b.QueuedTasks[1].GoalID)

	team := got["alpha/Team"]
	require.True(t, team.Builtin)
	require.Equal(t, map[string]string{"Dev A": PoolMemberWorking, "Dev B": PoolMemberSleeping, "Dev C": PoolMemberIdle, "Dev D": PoolMemberOffline, "Dev E": PoolMemberOffline}, stateOf(team), "Team is every member but the Orchestrator")
	require.Equal(t, 1, team.InProgressCount)
	require.Empty(t, team.QueuedTasks)
	require.NotNil(t, team.QueuedTasks, "an empty list, not null")

	d := got["beta/Docs"]
	require.Equal(t, map[string]string{"Writer": PoolMemberIdle}, stateOf(d))
	require.Equal(t, 1, d.QueuedCount)
	require.Equal(t, "Write the guide", d.QueuedTasks[0].Title)
	require.Zero(t, d.ParkedCount)
	require.Zero(t, d.InProgressCount)
	require.Equal(t, map[string]string{"Dev A": PoolMemberIdle, "Writer": PoolMemberIdle}, stateOf(got["beta/Team"]), "a name is working only on the board where its task is")

	// The order: by board, Team first, then by name.
	all, err := s.PoolsOverview(ctx)
	require.NoError(t, err)
	var order []string
	for _, p := range all {
		order = append(order, p.Board+"/"+p.Name)
	}
	require.Equal(t, []string{"alpha/Team", "alpha/Backend", "beta/Team", "beta/Docs"}, order)

	// An archived board is left out.
	require.NoError(t, s.SetBoardArchived(ctx, "beta", true))
	got = overviewOf(t, s)
	require.NotContains(t, got, "beta/Docs")
	require.NotContains(t, got, "beta/Team")
	require.Contains(t, got, "alpha/Backend")
}

// A board whose pools were never read has no Team row yet; the overview shows its Team pool and writes nothing.
func TestPoolsOverviewShowsATeamPoolWithNoRowAndWritesNothing(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	for _, m := range []string{"Dev A", "Dev B"} {
		_, err := sub(s, ctx, "gamma", m, "Developer")
		require.NoError(t, err)
	}
	_, err := s.CreatePool(ctx, "delta", "Solo") // a board with no members: making a pool there made its Team row too
	require.NoError(t, err)

	all, err := s.PoolsOverview(ctx)
	require.NoError(t, err)
	var order []string
	for _, p := range all {
		order = append(order, fmt.Sprintf("%s/%s/%d", p.Board, p.Name, len(p.Members)))
	}
	require.Equal(t, []string{"delta/Team/0", "delta/Solo/0", "gamma/Team/2"}, order)
	team := all[2]
	require.Zero(t, team.ID, "no row yet")
	require.True(t, team.Builtin)
	// With no sessions database every member with a session is idle.
	require.Equal(t, map[string]string{"Dev A": PoolMemberIdle, "Dev B": PoolMemberIdle}, stateOf(team))

	var rows int
	require.NoError(t, s.db.GetContext(ctx, &rows, `SELECT COUNT(*) FROM board_pools WHERE board_id = 'gamma'`))
	require.Zero(t, rows, "the read made no Team row")
}

// The list of waiting tasks is capped; the count is not. The number of statements does not grow with the boards.
func TestPoolsOverviewCapsTheWaitingListAndKeepsTheCount(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	_, err := sub(s, ctx, "alpha", "Dev A", "Developer")
	require.NoError(t, err)
	p, err := s.CreatePool(ctx, "alpha", "Backend")
	require.NoError(t, err)
	for i := 0; i < PoolQueuedMax+5; i++ {
		pooledTask(t, s, "alpha", fmt.Sprintf("Task %d", i), "medium", p.ID)
	}
	got := overviewOf(t, s)["alpha/Backend"]
	require.Len(t, got.QueuedTasks, PoolQueuedMax)
	require.Equal(t, PoolQueuedMax+5, got.QueuedCount)
	require.Equal(t, "Task 0", got.QueuedTasks[0].Title, "oldest first within a priority")
}
