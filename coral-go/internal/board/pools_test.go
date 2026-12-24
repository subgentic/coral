package board

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

func poolTeam(t *testing.T) *Store {
	t.Helper()
	s := testStore(t)
	ctx := context.Background()
	for _, m := range [][2]string{{"Orchestrator", "Orchestrator"}, {"Dev A", "Developer"}, {"Dev B", "Developer"}} {
		_, err := sub(s, ctx, "team", m[0], m[1])
		require.NoError(t, err)
	}
	return s
}

// Every board has the built-in Team pool: every member except Orchestrators; it cannot be changed or deleted.
func TestTeamPoolIsBuiltIn(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	pools, err := s.ListPools(ctx, "team")
	require.NoError(t, err)
	require.Len(t, pools, 1)
	require.Equal(t, "Team", pools[0].Name)
	require.True(t, pools[0].Builtin)
	require.ElementsMatch(t, []string{"Dev A", "Dev B"}, pools[0].Members)

	id := pools[0].ID
	require.ErrorIs(t, s.DeletePool(ctx, "team", id), ErrPoolBuiltin)
	require.ErrorIs(t, s.RenamePool(ctx, "team", id, "Everyone"), ErrPoolBuiltin)
	require.ErrorIs(t, s.AddPoolMember(ctx, "team", id, "Dev A"), ErrPoolBuiltin)
	require.ErrorIs(t, s.RemovePoolMember(ctx, "team", id, "Dev A"), ErrPoolBuiltin)
	_, err = s.CreatePool(ctx, "team", " team ")
	require.ErrorIs(t, err, ErrPoolName, "the name Team is taken, in any case")

	// A member who joins later is in Team with no change.
	_, err = sub(s, ctx, "team", "Dev C", "Developer")
	require.NoError(t, err)
	pools, _ = s.ListPools(ctx, "team")
	require.ElementsMatch(t, []string{"Dev A", "Dev B", "Dev C"}, pools[0].Members)
}

func TestPoolCrud(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	p, err := s.CreatePool(ctx, "team", "Backend")
	require.NoError(t, err)
	require.False(t, p.Builtin)
	require.Empty(t, p.Members)
	_, err = s.CreatePool(ctx, "team", "backend")
	require.ErrorIs(t, err, ErrPoolName, "names are unique per board, in any case")
	_, err = s.CreatePool(ctx, "team", "  ")
	require.ErrorIs(t, err, ErrPoolName)
	_, err = s.CreatePool(ctx, "other", "Backend")
	require.NoError(t, err, "another board may use the name")

	require.NoError(t, s.AddPoolMember(ctx, "team", p.ID, "Dev A"))
	require.NoError(t, s.AddPoolMember(ctx, "team", p.ID, "Dev A"), "adding twice is a no-op")
	require.ErrorIs(t, s.AddPoolMember(ctx, "team", p.ID, "Nobody"), ErrPoolMember, "a member must be on the board")
	require.NoError(t, s.AddPoolMember(ctx, "team", p.ID, "Dev B"))
	got, err := s.GetPool(ctx, "team", p.ID)
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"Dev A", "Dev B"}, got.Members)

	require.NoError(t, s.RemovePoolMember(ctx, "team", p.ID, "Dev A"))
	got, _ = s.GetPool(ctx, "team", p.ID)
	require.Equal(t, []string{"Dev B"}, got.Members)

	require.NoError(t, s.RenamePool(ctx, "team", p.ID, "Servers"))
	got, _ = s.GetPool(ctx, "team", p.ID)
	require.Equal(t, "Servers", got.Name)
	require.Equal(t, []string{"Dev B"}, got.Members, "members are ids: a rename keeps them")

	_, err = s.GetPool(ctx, "other", p.ID)
	require.ErrorIs(t, err, ErrPoolNotFound, "a pool is per board")
	require.ErrorIs(t, s.DeletePool(ctx, "other", p.ID), ErrPoolNotFound)
	require.NoError(t, s.DeletePool(ctx, "team", p.ID))
	_, err = s.GetPool(ctx, "team", p.ID)
	require.ErrorIs(t, err, ErrPoolNotFound)
}

// A task carries a pool instead of an assignee; never both.
func TestTaskPoolAndAssigneeAreExclusive(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	p, err := s.CreatePool(ctx, "team", "Backend")
	require.NoError(t, err)

	_, err = s.CreateTaskWithOpts(ctx, "team", "both", "", "", "Operator", &CreateTaskOpts{PoolID: &p.ID}, "Dev A")
	require.ErrorIs(t, err, ErrPoolAndAssignee)

	task, err := s.CreateTaskWithOpts(ctx, "team", "pooled", "", "", "Operator", &CreateTaskOpts{PoolID: &p.ID})
	require.NoError(t, err)
	require.NotNil(t, task.Pool)
	require.Equal(t, "Backend", *task.Pool)
	got, err := s.GetTask(ctx, "team", task.ID)
	require.NoError(t, err)
	require.Nil(t, got.AssignedTo)
	require.Equal(t, "Backend", *got.Pool)
	require.Equal(t, p.ID, *got.PoolID)

	// A rename shows on the task.
	require.NoError(t, s.RenamePool(ctx, "team", p.ID, "Servers"))
	got, _ = s.GetTask(ctx, "team", task.ID)
	require.Equal(t, "Servers", *got.Pool)

	// Assigning a pooled task to someone clears the pool (any path: the claim too). A bare claim only offers it to a member of the pool (task #29022).
	require.NoError(t, s.AddPoolMember(ctx, "team", p.ID, "Dev A"))
	_, err = s.ClaimTask(ctx, "team", "Dev A")
	require.NoError(t, err)
	got, _ = s.GetTask(ctx, "team", task.ID)
	require.Nil(t, got.Pool, "a claimed task has an assignee, not a pool")

	// Putting a pool on an assigned task is refused.
	other, err := s.CreateTaskWithOpts(ctx, "team", "assigned", "", "", "Operator", nil, "Dev B")
	require.NoError(t, err)
	require.ErrorIs(t, s.SetTaskPool(ctx, "team", other.ID, &p.ID), ErrPoolAndAssignee)

	// SetTaskPool on an unassigned task, then clear it.
	free, err := s.CreateTaskWithOpts(ctx, "team", "free", "", "", "Operator", nil)
	require.NoError(t, err)
	require.NoError(t, s.SetTaskPool(ctx, "team", free.ID, &p.ID))
	got, _ = s.GetTask(ctx, "team", free.ID)
	require.Equal(t, "Servers", *got.Pool)
	require.NoError(t, s.SetTaskPool(ctx, "team", free.ID, nil))
	got, _ = s.GetTask(ctx, "team", free.ID)
	require.Nil(t, got.Pool)
	require.ErrorIs(t, s.SetTaskPool(ctx, "team", free.ID, ptrInt64(9999)), ErrPoolNotFound)

	// A pool another board owns cannot be put on this board's task.
	op, err := s.CreatePool(ctx, "other", "Elsewhere")
	require.NoError(t, err)
	require.ErrorIs(t, s.SetTaskPool(ctx, "team", free.ID, &op.ID), ErrPoolNotFound)
}

// Deleting a pool takes it off its tasks.
func TestDeletePoolFreesItsTasks(t *testing.T) {
	ctx := context.Background()
	s := poolTeam(t)
	p, _ := s.CreatePool(ctx, "team", "Backend")
	task, err := s.CreateTaskWithOpts(ctx, "team", "pooled", "", "", "Operator", &CreateTaskOpts{PoolID: &p.ID})
	require.NoError(t, err)
	require.NoError(t, s.DeletePool(ctx, "team", p.ID))
	got, _ := s.GetTask(ctx, "team", task.ID)
	require.Nil(t, got.Pool)
}

// A previous-release-shaped database (no pool tables) upgrades with no pools but Team, and its tasks are untouched.
func TestPoolsMigrationOnPreviousReleaseDB(t *testing.T) {
	ctx := context.Background()
	for _, version := range []string{"v1.4.80", "v1.4.110"} {
		t.Run(version, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "messageboard.db")
			loadDump(t, path, filepath.Join("testdata", "migration", version, "messageboard.sql"))
			require.Equal(t, "0", scalar(t, path, "SELECT count(*) FROM sqlite_master WHERE name LIKE 'board_%pool%'"))
			before := scalar(t, path, "SELECT count(*) FROM board_tasks")
			s, err := NewStoreWithKey(path, "")
			require.NoError(t, err)
			defer s.Close()
			require.Equal(t, before, scalar(t, path, "SELECT count(*) FROM board_tasks"))
			require.Equal(t, "0", scalar(t, path, "SELECT count(*) FROM board_task_pools"))
			var boards []string
			require.NoError(t, s.db.SelectContext(ctx, &boards, "SELECT DISTINCT board_id FROM board_tasks"))
			for _, b := range boards {
				pools, err := s.ListPools(ctx, b)
				require.NoError(t, err)
				require.Len(t, pools, 1, b)
				require.True(t, pools[0].Builtin)
			}
			// Opening again changes nothing.
			require.NoError(t, s.Close())
			s, err = NewStoreWithKey(path, "")
			require.NoError(t, err)
			defer s.Close()
		})
	}
}

func ptrInt64(v int64) *int64 { return &v }
