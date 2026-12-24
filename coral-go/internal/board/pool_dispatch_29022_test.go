package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #29022: a task of a named pool goes only to a member of that pool, and keeps its pool when it is let go.

func backendPoolTeam(t *testing.T) (*Store, *int64) {
	t.Helper()
	ctx := context.Background()
	s := poolTeam(t)
	_, err := sub(s, ctx, "team", "Security Reviewer", "Security Reviewer")
	require.NoError(t, err)
	pool, err := s.CreatePool(ctx, "team", "Backend")
	require.NoError(t, err)
	require.NoError(t, s.AddPoolMember(ctx, "team", pool.ID, "Dev A"))
	return s, &pool.ID
}

// (a) A bare claim by an agent outside the pool never takes the pool's task, not by routing and not when the member is busy.
func TestNamedPoolTaskNeverGoesToAnAgentOutsideThePool(t *testing.T) {
	ctx := context.Background()
	s, pool := backendPoolTeam(t)
	busy, err := s.CreateTask(ctx, "team", "busy", "", "medium", "Orchestrator", "Dev A") // the only member is busy
	require.NoError(t, err)
	_, err = s.ClaimTask(ctx, "team", "Dev A", busy.ID)
	require.NoError(t, err)
	task := poolTask(t, s, "backend work", "high", pool)

	routed, err := s.RoutePoolTasks(ctx, "team", nil)
	require.NoError(t, err)
	require.Empty(t, routed, "no free member of the pool: it waits")

	for _, outsider := range []string{"Security Reviewer", "Dev B"} {
		got, err := s.ClaimTask(ctx, "team", outsider)
		require.NoError(t, err)
		require.Nil(t, got, outsider+" is not in the Backend pool and gets nothing")
	}
	require.Equal(t, "", assignedTo(t, s, task.ID))
	got, _ := s.GetTask(ctx, "team", task.ID)
	require.NotNil(t, got.PoolID)
	require.Equal(t, *pool, *got.PoolID, "still waiting in its pool")
}

// A member's bare claim does take it, and a task of the built-in Team pool is still anyone's.
func TestAPoolMemberClaimsItsPoolsTaskAndTeamTasksStayOpen(t *testing.T) {
	ctx := context.Background()
	s, pool := backendPoolTeam(t)
	task := poolTask(t, s, "backend work", "high", pool)
	team := poolTask(t, s, "for anyone", "low", teamPoolID(t, s))

	got, err := s.ClaimTask(ctx, "team", "Dev A")
	require.NoError(t, err)
	require.NotNil(t, got)
	require.Equal(t, task.ID, got.ID)

	other, err := s.ClaimTask(ctx, "team", "Dev B")
	require.NoError(t, err)
	require.NotNil(t, other)
	require.Equal(t, team.ID, other.ID, "Dev B (outside Backend) takes the Team task, not the Backend one")
}

// (b) Releasing a claimed pool task puts it back in the same pool.
func TestReleasingAPoolTaskKeepsItsPool(t *testing.T) {
	ctx := context.Background()
	s, pool := backendPoolTeam(t)
	task := poolTask(t, s, "backend work", "high", pool)
	got, err := s.ClaimTask(ctx, "team", "Dev A", task.ID)
	require.NoError(t, err)
	require.NotNil(t, got)
	require.Nil(t, got.PoolID, "while it is somebody's it has an assignee, not a pool")

	released, err := s.ReleaseTask(ctx, "team", task.ID, false)
	require.NoError(t, err)
	require.NotNil(t, released.PoolID, "the pool survives the release")
	require.Equal(t, *pool, *released.PoolID)
	require.Equal(t, "", assignedTo(t, s, task.ID))

	out, err := s.ClaimTask(ctx, "team", "Security Reviewer")
	require.NoError(t, err)
	require.Nil(t, out, "and the outsider still cannot take it")

	// a release that keeps the assignee leaves the pool off
	again, err := s.ClaimTask(ctx, "team", "Dev A", task.ID)
	require.NoError(t, err)
	require.NotNil(t, again)
	kept, err := s.ReleaseTask(ctx, "team", task.ID, true)
	require.NoError(t, err)
	require.Nil(t, kept.PoolID)
	require.Equal(t, "Dev A", assignedTo(t, s, task.ID))
}

// Taking a task off its pool by hand (a pool of none) forgets the home: a later release does not bring it back.
func TestTakingATaskOffItsPoolForgetsTheHome(t *testing.T) {
	ctx := context.Background()
	s, pool := backendPoolTeam(t)
	task := poolTask(t, s, "backend work", "high", pool)
	_, err := s.ClaimTask(ctx, "team", "Dev A", task.ID)
	require.NoError(t, err)
	require.NoError(t, s.SetTaskPool(ctx, "team", task.ID, nil))
	released, err := s.ReleaseTask(ctx, "team", task.ID, false)
	require.NoError(t, err)
	require.Nil(t, released.PoolID)
}
