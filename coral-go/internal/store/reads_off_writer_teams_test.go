package store

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Task #28923 (SQL audit 2.1): plain list and page reads of the git, schedule and team stores use the read connection, so a transaction that holds the writer does not stall them.

// holdWriter takes the writer's one connection in an open transaction until the test ends, and returns a context that gives a read two seconds to answer.
func holdWriter(t *testing.T, db *DB) context.Context {
	t.Helper()
	tx, err := db.BeginTxx(context.Background(), nil)
	require.NoError(t, err)
	t.Cleanup(func() { tx.Rollback() })
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func TestTeamReadsReturnWhileTheWriterIsHeld(t *testing.T) {
	db := openTestDB(t)
	s := NewTeamStore(db)
	bg := context.Background()
	team, err := s.CreateTeam(bg, &Team{Name: "t1", ConfigJSON: "{}"})
	require.NoError(t, err)
	_, err = s.CreateTeamMember(bg, &TeamMember{TeamID: team.ID, AgentName: "A", AgentConfigJSON: "{}"})
	require.NoError(t, err)
	ctx := holdWriter(t, db)
	teams, err := s.ListTeams(ctx, "")
	require.NoError(t, err)
	require.Len(t, teams, 1)
	teams, err = s.ListTeams(ctx, "running")
	require.NoError(t, err)
	require.Len(t, teams, 1)
	got, err := s.GetTeam(ctx, "t1")
	require.NoError(t, err)
	require.Len(t, got.Members, 1)
	active, err := s.GetActiveMembers(ctx, team.ID)
	require.NoError(t, err)
	require.Len(t, active, 1)
	counts, err := s.MemberCounts(ctx)
	require.NoError(t, err)
	require.Equal(t, MemberCount{Total: 1, Active: 1}, counts[team.ID])
}

func TestListTeamsHydratesConfigWithAStatusFilterToo(t *testing.T) {
	db := openTestDB(t)
	s := NewTeamStore(db)
	ctx := context.Background()
	_, err := s.CreateTeam(ctx, &Team{Name: "t1", ConfigJSON: `{"description":"d"}`})
	require.NoError(t, err)
	all, err := s.ListTeams(ctx, "")
	require.NoError(t, err)
	filtered, err := s.ListTeams(ctx, "running")
	require.NoError(t, err)
	require.Equal(t, all, filtered)
}

func TestMemberCountsCoverEmptySleepingAndActiveTeams(t *testing.T) {
	db := openTestDB(t)
	s := NewTeamStore(db)
	ctx := context.Background()
	empty, err := s.CreateTeam(ctx, &Team{Name: "empty", ConfigJSON: "{}"})
	require.NoError(t, err)
	mixed, err := s.CreateTeam(ctx, &Team{Name: "mixed", ConfigJSON: "{}"})
	require.NoError(t, err)
	for _, st := range []string{"active", "sleeping", "sleeping"} {
		_, err = s.CreateTeamMember(ctx, &TeamMember{TeamID: mixed.ID, AgentName: "A" + st, AgentConfigJSON: "{}", Status: st})
		require.NoError(t, err)
	}
	counts, err := s.MemberCounts(ctx)
	require.NoError(t, err)
	require.Equal(t, MemberCount{}, counts[empty.ID])
	require.Equal(t, MemberCount{Total: 3, Active: 1}, counts[mixed.ID])
}
