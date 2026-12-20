package board

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Pools 2 (goal #474): a task of a pool goes to exactly one free member.

func teamPoolID(t *testing.T, s *Store) *int64 {
	t.Helper()
	pools, err := s.ListPools(context.Background(), "team")
	require.NoError(t, err)
	id := pools[0].ID
	return &id
}

func poolTask(t *testing.T, s *Store, title, prio string, pool *int64) *Task {
	t.Helper()
	task, err := s.CreateTaskWithOpts(context.Background(), "team", title, "", prio, "Orchestrator", &CreateTaskOpts{PoolID: pool})
	require.NoError(t, err)
	return task
}

func assignedTo(t *testing.T, s *Store, id int64) string {
	t.Helper()
	task, err := s.GetTask(context.Background(), "team", id)
	require.NoError(t, err)
	if task.AssignedTo == nil {
		return ""
	}
	return *task.AssignedTo
}

// Rule 2: a pool task is assigned to one free member, and the assignment says which pool it came from.
func TestRoutePoolTaskAssignsOneFreeMember(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	task := poolTask(t, s, "work", "medium", teamPoolID(t, s))

	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Len(t, routed, 1)
	require.Equal(t, task.ID, routed[0].Task.ID)
	require.Equal(t, "Team", routed[0].Pool)
	require.Contains(t, []string{"Dev A", "Dev B"}, routed[0].Member)
	require.Equal(t, routed[0].Member, assignedTo(t, s, task.ID))

	again, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Empty(t, again, "an assigned task is not routed twice")
}

// Rule 3: with no free member the task waits (still unassigned, still in its pool) and is routed once a member frees up.
func TestRoutePoolTaskWaitsForAFreeMember(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	for _, who := range []string{"Dev A", "Dev B"} { // both are busy
		busy, err := s.CreateTask(ctx, "team", "busy "+who, "", "medium", "Orchestrator", who)
		require.NoError(t, err)
		_, err = s.ClaimTask(ctx, "team", who, busy.ID)
		require.NoError(t, err)
	}
	task := poolTask(t, s, "work", "medium", teamPoolID(t, s))
	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Empty(t, routed)
	require.Equal(t, "", assignedTo(t, s, task.ID))
	got, _ := s.GetTask(ctx, "team", task.ID)
	require.NotNil(t, got.Pool, "it stays in its pool while it waits")

	cur := s.ActiveTaskForSubscriber(ctx, "team", "Dev B")
	_, err = s.CompleteTask(ctx, "team", cur.ID, "Dev B", nil)
	require.NoError(t, err)
	routed, err = s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Len(t, routed, 1)
	require.Equal(t, "Dev B", routed[0].Member, "the member who freed up")
}

// Rule 1: who is free. An Orchestrator, an agent a callback skips (asleep, waiting on a person), one with a ready task already assigned, and one with a task in progress are not.
func TestRoutePoolTaskSkipsMembersWhoAreNotFree(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	_, err := sub(s, ctx, "team", "Dev C", "Developer")
	require.NoError(t, err)
	_, err = sub(s, ctx, "team", "Dev D", "Developer")
	require.NoError(t, err)

	inProg, err := s.CreateTask(ctx, "team", "a", "", "medium", "Orchestrator", "Dev A")
	require.NoError(t, err)
	_, err = s.ClaimTask(ctx, "team", "Dev A", inProg.ID)
	require.NoError(t, err)
	_, err = s.CreateTask(ctx, "team", "ready for B", "", "medium", "Orchestrator", "Dev B") // pending, assigned: B is not free
	require.NoError(t, err)

	skip := func(sub *Subscriber) bool { return sub.SubscriberID == "Dev C" } // C is asleep or at a prompt
	task := poolTask(t, s, "work", "medium", teamPoolID(t, s))
	routed, err := s.RoutePoolTasks(ctx, "team", skip)
	require.NoError(t, err)
	require.Len(t, routed, 1)
	require.Equal(t, "Dev D", routed[0].Member)
	require.Equal(t, "Dev D", assignedTo(t, s, task.ID))
}

// Rule 2: the highest priority task first, then the oldest; one task per member.
func TestRoutePoolTasksGoByPriorityThenAge(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t) // two free members
	pool := teamPoolID(t, s)
	low := poolTask(t, s, "low", "low", pool)
	old := poolTask(t, s, "old medium", "medium", pool)
	newer := poolTask(t, s, "new medium", "medium", pool)
	crit := poolTask(t, s, "critical", "critical", pool)

	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Len(t, routed, 2, "two free members: two tasks")
	require.Equal(t, crit.ID, routed[0].Task.ID)
	require.Equal(t, old.ID, routed[1].Task.ID)
	require.NotEqual(t, routed[0].Member, routed[1].Member, "one task per member")
	require.Equal(t, "", assignedTo(t, s, low.ID))
	require.Equal(t, "", assignedTo(t, s, newer.ID))
}

// Rule 2: the member idle longest gets it: the one whose last task finished first.
func TestRoutePoolTaskPicksTheLongestIdleMember(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	for _, who := range []string{"Dev B", "Dev A"} { // B finished first, then A
		tk, err := s.CreateTask(ctx, "team", "done by "+who, "", "medium", "Orchestrator", who)
		require.NoError(t, err)
		_, err = s.ClaimTask(ctx, "team", who, tk.ID)
		require.NoError(t, err)
		_, err = s.CompleteTask(ctx, "team", tk.ID, who, nil)
		require.NoError(t, err)
		_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET completed_at = ? WHERE id = ?`, map[string]string{"Dev B": "2026-12-01T10:00:00Z", "Dev A": "2026-12-01T11:00:00Z"}[who], tk.ID)
		require.NoError(t, err)
	}
	poolTask(t, s, "work", "medium", teamPoolID(t, s))
	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Len(t, routed, 1)
	require.Equal(t, "Dev B", routed[0].Member)
}

// Rule 4: a draft, a blocked, a parked task is never routed until it is ready.
func TestRoutePoolNeverRoutesDraftBlockedOrParkedTasks(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	pool := teamPoolID(t, s)
	draft, err := s.CreateTaskWithOpts(ctx, "team", "draft", "", "medium", "Orchestrator", &CreateTaskOpts{PoolID: pool, Draft: true})
	require.NoError(t, err)
	blocker, err := s.CreateTask(ctx, "team", "blocker", "", "low", "Orchestrator", "Dev A") // a ready task of A, so A is not free
	require.NoError(t, err)
	blocked, err := s.CreateTaskWithOpts(ctx, "team", "blocked", "", "medium", "Orchestrator", &CreateTaskOpts{PoolID: pool, BlockedBy: []TaskDep{{TaskID: blocker.ID, BoardID: "team"}}})
	require.NoError(t, err)
	parked := poolTask(t, s, "parked", "medium", pool)
	_, err = s.ParkTask(ctx, "team", parked.ID, "later", time.Now().Add(48*time.Hour))
	require.NoError(t, err)

	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Empty(t, routed)
	for _, id := range []int64{draft.ID, blocked.ID, parked.ID} {
		require.Equal(t, "", assignedTo(t, s, id))
	}

	_, err = s.UnparkTask(ctx, "team", parked.ID)
	require.NoError(t, err)
	routed, err = s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Len(t, routed, 1, "ready once it is unparked")
	require.Equal(t, parked.ID, routed[0].Task.ID)
}

// A task of a custom pool goes only to that pool's members.
func TestRoutePoolTaskGoesToAMemberOfItsPool(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	p, err := s.CreatePool(ctx, "team", "Backend")
	require.NoError(t, err)
	require.NoError(t, s.AddPoolMember(ctx, "team", p.ID, "Dev B"))
	poolTask(t, s, "work", "medium", &p.ID)
	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Len(t, routed, 1)
	require.Equal(t, "Dev B", routed[0].Member)
	require.Equal(t, "Backend", routed[0].Pool)
}

// Rule 5: two tasks freeing at once never land on one agent: many routing passes at the same moment give each member at most one task.
func TestRoutePoolRaceNeverGivesAMemberTwoTasks(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	pool := teamPoolID(t, s)
	for i := 0; i < 6; i++ {
		poolTask(t, s, "work", "medium", pool)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	got := map[string]int{}
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			routed, err := s.RoutePoolTasks(ctx, "team", nil)
			require.NoError(t, err)
			mu.Lock()
			for _, r := range routed {
				got[r.Member]++
			}
			mu.Unlock()
		}()
	}
	wg.Wait()
	require.Equal(t, map[string]int{"Dev A": 1, "Dev B": 1}, got)
	var n int
	require.NoError(t, s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_tasks WHERE board_id = 'team' AND assigned_to = 'Dev A'`))
	require.Equal(t, 1, n)
}

// Security's note on Pools 1: reading the pools of a board name nobody uses makes no row; the Team pool is made for a board that has members.
func TestReadingPoolsOfAnUnknownBoardWritesNothing(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	pools, err := s.ListPools(ctx, "nobody-uses-this")
	require.NoError(t, err)
	require.Empty(t, pools)
	_, err = s.GetPool(ctx, "nobody-uses-this", 1)
	require.Error(t, err)
	var n int
	require.NoError(t, s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_pools WHERE board_id = 'nobody-uses-this'`))
	require.Zero(t, n)
	pools, err = s.ListPools(ctx, "team")
	require.NoError(t, err)
	require.Len(t, pools, 1)
}
