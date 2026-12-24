package board

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #29022: a task given to a named pool reached agents outside the pool, and lost its pool when it was released.

// backendPool is poolTeam with a pool "Backend" of Dev A alone, and a reviewer who is in no named pool.
func backendPool(t *testing.T) (*Store, *int64) {
	t.Helper()
	ctx := context.Background()
	s := poolTeam(t)
	_, err := sub(s, ctx, "team", "Reviewer", "Security Reviewer")
	require.NoError(t, err)
	p, err := s.CreatePool(ctx, "team", "Backend")
	require.NoError(t, err)
	require.NoError(t, s.AddPoolMember(ctx, "team", p.ID, "Dev A"))
	return s, &p.ID
}

func poolOf(t *testing.T, s *Store, id int64) string {
	t.Helper()
	task, err := s.GetTask(context.Background(), "team", id)
	require.NoError(t, err)
	if task.Pool == nil {
		return ""
	}
	return *task.Pool
}

// (a) With every member of the pool busy, an idle agent outside the pool is neither routed the task, nor offered it, nor able to claim it: plainly or by its number.
func TestANamedPoolsTaskNeverGoesToAnAgentOutsideThePool(t *testing.T) {
	ctx := context.Background()
	s, backend := backendPool(t)
	busy, err := s.CreateTask(ctx, "team", "Dev A's own work", "", "medium", "Orchestrator", "Dev A")
	require.NoError(t, err)
	got, err := s.ClaimTask(ctx, "team", "Dev A")
	require.NoError(t, err)
	require.Equal(t, busy.ID, got.ID)

	task := poolTask(t, s, "backend work", "high", backend)

	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Empty(t, routed, "the only member is busy: the task waits")

	for _, outsider := range []string{"Reviewer", "Dev B"} {
		require.Nil(t, s.NextPendingTaskForSubscriber(ctx, "team", outsider), "%s is not told a task is available", outsider)
		ids, err := s.ClaimCandidates(ctx, "team", outsider, 0)
		require.NoError(t, err)
		require.NotContains(t, ids, task.ID)
		claimed, err := s.ClaimTask(ctx, "team", outsider)
		require.NoError(t, err)
		require.Nil(t, claimed, "%s's plain claim takes nothing", outsider)

		_, err = s.ClaimTask(ctx, "team", outsider, task.ID)
		var notIn *NotInPoolError
		require.True(t, errors.As(err, &notIn), "a claim by number is refused with the pool's name, got %v", err)
		require.Equal(t, "Backend", notIn.Pool)
		require.Contains(t, err.Error(), "not a member")
	}
	require.Equal(t, "", assignedTo(t, s, task.ID))
	require.Equal(t, "Backend", poolOf(t, s, task.ID), "it still waits in its pool")
}

// The guard is on the claim's own write, not only on the list it reads: a claim of a pool task by a non-member writes nothing.
func TestTheClaimWriteItselfRefusesANonMember(t *testing.T) {
	ctx := context.Background()
	s, backend := backendPool(t)
	task := poolTask(t, s, "backend work", "high", backend)
	ok, err := s.claimOne(ctx, "team", "Reviewer", task.ID, nowUTC())
	require.NoError(t, err)
	require.False(t, ok)
	require.Equal(t, "", assignedTo(t, s, task.ID))
}

// A member of the pool still takes its task: with a plain claim and by number. A task of the built-in Team pool, and one in no pool, stay open to everyone.
func TestAMemberStillClaimsItsPoolsTaskAndTeamTasksStayOpen(t *testing.T) {
	ctx := context.Background()
	s, backend := backendPool(t)
	task := poolTask(t, s, "backend work", "high", backend)
	next := s.NextPendingTaskForSubscriber(ctx, "team", "dev a") // a member's name in any case
	require.NotNil(t, next)
	require.Equal(t, task.ID, next.ID)
	got, err := s.ClaimTask(ctx, "team", "Dev A", task.ID)
	require.NoError(t, err)
	require.Equal(t, task.ID, got.ID)

	team := poolTask(t, s, "anyone's work", "medium", teamPoolID(t, s))
	got, err = s.ClaimTask(ctx, "team", "Reviewer")
	require.NoError(t, err)
	require.NotNil(t, got)
	require.Equal(t, team.ID, got.ID)

	loose, err := s.CreateTask(ctx, "team", "in no pool", "", "medium", "Orchestrator", "")
	require.NoError(t, err)
	got, err = s.ClaimTask(ctx, "team", "Dev B")
	require.NoError(t, err)
	require.NotNil(t, got)
	require.Equal(t, loose.ID, got.ID)
}

// (b) A released pool task is back in the same pool, whether a member claimed it or a routing pass gave it to them, and an outsider still cannot take it.
func TestAReleasedPoolTaskKeepsItsPool(t *testing.T) {
	ctx := context.Background()
	s, backend := backendPool(t)
	require.NoError(t, s.AddPoolMember(ctx, "team", *backend, "Dev B"))

	claimed := poolTask(t, s, "claimed then released", "high", backend)
	_, err := s.ClaimTask(ctx, "team", "Dev A", claimed.ID)
	require.NoError(t, err)
	released, err := s.ReleaseTask(ctx, "team", claimed.ID, false)
	require.NoError(t, err)
	require.NotNil(t, released.PoolID)
	require.Equal(t, *backend, *released.PoolID)
	require.Equal(t, "Backend", *released.Pool)
	c, err := s.ClaimTask(ctx, "team", "Reviewer")
	require.NoError(t, err)
	require.Nil(t, c)

	// The pass does not hand it straight back to the member who released it: the other member gets it.
	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Len(t, routed, 1)
	require.Equal(t, "Dev B", routed[0].Member)
	require.Equal(t, "Backend", routed[0].Pool)

	// Routed, not claimed, and released again: still Backend, and now Dev A may be given it.
	released, err = s.ReleaseTask(ctx, "team", claimed.ID, false)
	require.NoError(t, err)
	require.Equal(t, "Backend", *released.Pool)
	routed, err = s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Len(t, routed, 1)
	require.Equal(t, "Dev A", routed[0].Member)
}

// A release that keeps the owner keeps the owner: no pool. A task taken off its pool on purpose, or whose pool is deleted, has none to go back to. One that never was in a named pool is as before.
func TestReleaseReturnsOnlyToAPoolTheTaskStillHas(t *testing.T) {
	ctx := context.Background()
	s, backend := backendPool(t)

	kept := poolTask(t, s, "kept", "high", backend)
	_, err := s.ClaimTask(ctx, "team", "Dev A", kept.ID)
	require.NoError(t, err)
	r, err := s.ReleaseTask(ctx, "team", kept.ID, true)
	require.NoError(t, err)
	require.Nil(t, r.Pool)
	require.Equal(t, "Dev A", *r.AssignedTo)
	_, err = s.ClaimTask(ctx, "team", "Dev A", kept.ID)
	require.NoError(t, err)
	_, err = s.CompleteTask(ctx, "team", kept.ID, "Dev A", nil)
	require.NoError(t, err)

	off := poolTask(t, s, "taken off its pool", "high", backend)
	require.NoError(t, s.SetTaskPool(ctx, "team", off.ID, nil))
	_, err = s.ClaimTask(ctx, "team", "Dev B", off.ID)
	require.NoError(t, err)
	r, err = s.ReleaseTask(ctx, "team", off.ID, false)
	require.NoError(t, err)
	require.Nil(t, r.Pool)
	_, err = s.ClaimTask(ctx, "team", "Dev B", off.ID)
	require.NoError(t, err)
	_, err = s.CompleteTask(ctx, "team", off.ID, "Dev B", nil)
	require.NoError(t, err)

	team := poolTask(t, s, "team task", "high", teamPoolID(t, s))
	_, err = s.ClaimTask(ctx, "team", "Dev B", team.ID)
	require.NoError(t, err)
	r, err = s.ReleaseTask(ctx, "team", team.ID, false)
	require.NoError(t, err)
	require.Nil(t, r.Pool, "a Team task is released as before: unassigned, the Orchestrator is told")
	_, err = s.ClaimTask(ctx, "team", "Dev B", team.ID)
	require.NoError(t, err)
	_, err = s.CompleteTask(ctx, "team", team.ID, "Dev B", nil)
	require.NoError(t, err)

	gone := poolTask(t, s, "its pool is deleted", "high", backend)
	_, err = s.ClaimTask(ctx, "team", "Dev A", gone.ID)
	require.NoError(t, err)
	require.NoError(t, s.DeletePool(ctx, "team", *backend))
	r, err = s.ReleaseTask(ctx, "team", gone.ID, false)
	require.NoError(t, err)
	require.Nil(t, r.Pool)
	_, ok := s.LastPoolID(ctx, "team", gone.ID)
	require.False(t, ok)
}

// The Orchestrator's hand-off to a person, then that person's release: the task goes back to the pool it was given to, and LastPoolID names it for an unassign.
func TestATaskAssignedOutOfItsPoolComesBackOnRelease(t *testing.T) {
	ctx := context.Background()
	s, backend := backendPool(t)
	task := poolTask(t, s, "backend work", "high", backend)
	_, err := s.ReassignTaskBy(ctx, "team", task.ID, "Reviewer", "Orchestrator")
	require.NoError(t, err)
	require.Equal(t, "", poolOf(t, s, task.ID))
	id, ok := s.LastPoolID(ctx, "team", task.ID)
	require.True(t, ok)
	require.Equal(t, *backend, id)
	r, err := s.ReleaseTask(ctx, "team", task.ID, false)
	require.NoError(t, err)
	require.Equal(t, "Backend", *r.Pool)
}
