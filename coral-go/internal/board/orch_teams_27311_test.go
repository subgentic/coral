package board

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27311: the "Start new teams" switch of the grant and the record of which team started which.

func TestTheNewTeamsSwitchIsOffByDefaultAndNeverOnWithoutTheMainSwitch(t *testing.T) {
	s := orchStore(t)
	ctx := context.Background()
	g, err := s.GetOrchGrant(ctx, "team")
	require.NoError(t, err)
	assert.False(t, g.TeamsEnabled, "a team with no row: off")
	assert.Equal(t, DefaultOrchMaxTeams, g.MaxTeams)

	// the seeds a new team gets never turn it on
	_, err = s.SeedOrchGrant(ctx, "seeded", "sess-1")
	require.NoError(t, err)
	require.NoError(t, s.SeedOrchGrantOff(ctx, "seeded-off"))
	for _, p := range []string{"seeded", "seeded-off"} {
		g, _ = s.GetOrchGrant(ctx, p)
		assert.False(t, g.TeamsEnabled, p+": a seeded grant has new teams off")
		assert.Equal(t, DefaultOrchMaxTeams, g.MaxTeams, p)
	}

	ok := OrchGrant{Project: "team", Enabled: true, TeamsEnabled: true, MaxTeams: 4, SeatSession: "s", MaxPerHour: 5, MaxLive: 5, IdleMin: 5}
	require.NoError(t, s.SetOrchGrant(ctx, ok, "Operator"))
	g, _ = s.GetOrchGrant(ctx, "team")
	assert.True(t, g.TeamsEnabled)
	assert.Equal(t, 4, g.MaxTeams)

	// the main switch off: the new-teams switch is stored off with it, and a row that says otherwise reads off
	off := ok
	off.Enabled = false
	require.NoError(t, s.SetOrchGrant(ctx, off, "Operator"))
	g, _ = s.GetOrchGrant(ctx, "team")
	assert.False(t, g.TeamsEnabled, "off with the main switch")
	_, err = s.db.ExecContext(ctx, `UPDATE board_orch_grant SET teams_enabled = 1 WHERE project = 'team'`)
	require.NoError(t, err)
	g, _ = s.GetOrchGrant(ctx, "team")
	assert.False(t, g.TeamsEnabled, "a row with the main switch off never reads as on")

	for _, n := range []int{-1, MaxOrchMaxTeams + 1} {
		bad := ok
		bad.MaxTeams = n
		assert.True(t, errors.Is(s.SetOrchGrant(ctx, bad, "Operator"), ErrOrchGrantInvalid), "teams at once %d", n)
	}
	zero := ok
	zero.MaxTeams = 0
	require.NoError(t, s.SetOrchGrant(ctx, zero, "Operator"))
	g, _ = s.GetOrchGrant(ctx, "team")
	assert.Equal(t, DefaultOrchMaxTeams, g.MaxTeams, "none given: the default")
}

func TestTheTeamSlotsAreReservedInOneStatementArchivedTeamsFreeOneAndRemovedTeamsLeaveNoRecord(t *testing.T) {
	s := orchStore(t)
	ctx := context.Background()
	const max = 2
	var wg sync.WaitGroup
	var mu sync.Mutex
	passed, limited := 0, 0
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			err := s.ReserveTeamChild(ctx, "parent", "child-"+string(rune('a'+i)), "seat", max)
			mu.Lock()
			defer mu.Unlock()
			switch {
			case err == nil:
				passed++
			case errors.Is(err, ErrTeamLimit):
				limited++
			default:
				t.Errorf("unexpected: %v", err)
			}
		}(i)
	}
	wg.Wait()
	assert.Equal(t, max, passed, "twelve requests at once start exactly two teams")
	assert.Equal(t, 12-max, limited)
	kids, err := s.TeamChildren(ctx, "parent")
	require.NoError(t, err)
	require.Len(t, kids, max)
	first := kids[0].Child

	parent, ok, err := s.TeamParent(ctx, first)
	require.NoError(t, err)
	assert.True(t, ok)
	assert.Equal(t, "parent", parent)
	_, ok, _ = s.TeamParent(ctx, "an-operator-team")
	assert.False(t, ok, "a team the Operator made has no parent")

	// a team has one parent and a name is reserved once
	assert.True(t, errors.Is(s.ReserveTeamChild(ctx, "other", first, "seat", 5), ErrTeamChildExists))
	assert.True(t, errors.Is(s.ReserveTeamChild(ctx, "parent", "late", "seat", max), ErrTeamLimit), "full")

	// archiving a child frees its slot; restoring it takes the slot again (the record stays)
	require.NoError(t, s.SetBoardArchived(ctx, first, true))
	require.NoError(t, s.ReserveTeamChild(ctx, "parent", "late", "seat", max))
	assert.True(t, errors.Is(s.ReserveTeamChild(ctx, "parent", "later", "seat", max), ErrTeamLimit))

	// a launch that failed before it made anything gives its slot back
	require.NoError(t, s.ReleaseTeamChild(ctx, "late"))
	require.NoError(t, s.ReserveTeamChild(ctx, "parent", "later", "seat", max))

	// a team is never its own parent, and a limit below one is refused
	assert.Error(t, s.ReserveTeamChild(ctx, "x", "x", "seat", 2))
	assert.Error(t, s.ReserveTeamChild(ctx, "x", "y", "seat", 0))

	// removing the child team removes its record, so a team made again under the name has no parent; removing the parent removes the rest
	require.NoError(t, s.DeleteProject(ctx, "later"))
	_, ok, _ = s.TeamParent(ctx, "later")
	assert.False(t, ok)
	require.NoError(t, s.DeleteProject(ctx, "parent"))
	kids, _ = s.TeamChildren(ctx, "parent")
	assert.Empty(t, kids)
}
