package board_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// Task #29631 (Hub #382644): self-named rows keyed by a person's 128-bit id are bounded, per link and over every link; a row that is there can always be renamed; legacy label rows are not counted and not touched.
func personID(i int) string { return fmt.Sprintf("hub-person-v1-%032x", i) }

func TestTheSelfNamedPersonIdRowsAreCappedPerLinkAndOverallAndOnlyNewRowsNeedRoom(t *testing.T) {
	bs, err := boardtest.Open(t.TempDir() + "/b.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	ctx := context.Background()
	// 1,000 legacy label rows and 20 rows the person at this computer named do not use the room
	for i := 0; i < 20; i++ {
		require.NoError(t, bs.SetHubPersonName(ctx, "lnk-0000000a", personID(90000+i), fmt.Sprintf("Named Here %d", i), board.NameSetHere))
	}
	for i := 0; i < 50; i++ {
		require.NoError(t, bs.SetHubPersonName(ctx, "lnk-0000000a", fmt.Sprintf("hub-user-%08x", i), fmt.Sprintf("Legacy %d", i), board.NameSetBySelf))
	}
	// fill link a to its cap with id-keyed self rows
	for i := 0; i < board.MaxSelfNamedPerLink; i++ {
		require.NoError(t, bs.SetSelfPersonName(ctx, "lnk-0000000a", personID(i), fmt.Sprintf("Person A%d", i)))
	}
	require.ErrorIs(t, bs.SetSelfPersonName(ctx, "lnk-0000000a", personID(5000), "One More"), board.ErrTooManyPeople)
	n, _ := bs.HubPersonName(ctx, "lnk-0000000a", personID(5000))
	require.Empty(t, n, "nothing was written")
	require.NoError(t, bs.SetSelfPersonName(ctx, "lnk-0000000a", personID(3), "Renamed Three"), "a row that is there is renamed without room")
	// another link has its own room, up to the overall cap
	links := []string{"lnk-0000000b", "lnk-0000000c", "lnk-0000000d"}
	count := board.MaxSelfNamedPerLink
	for _, l := range links {
		for i := 0; i < board.MaxSelfNamedPerLink && count < board.MaxSelfNamedOverall; i++ {
			require.NoError(t, bs.SetSelfPersonName(ctx, l, personID(10000+count), fmt.Sprintf("Person %s%d", l[len(l)-1:], i)))
			count++
		}
	}
	require.Equal(t, board.MaxSelfNamedOverall, count)
	require.ErrorIs(t, bs.SetSelfPersonName(ctx, "lnk-0000000e", personID(20000), "Over The Overall"), board.ErrTooManyPeople, "a link with room of its own is still held by the overall cap")
	require.NoError(t, bs.SetSelfPersonName(ctx, "lnk-0000000b", personID(10000+board.MaxSelfNamedPerLink), "Renamed On B"), "and a row that is there still renames")
}

func TestTwoPersonIdsOnOneLabelAreTwoRowsAndALegacyRowIsNotMerged(t *testing.T) {
	bs, err := boardtest.Open(t.TempDir() + "/b.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	ctx := context.Background()
	const label = "hub-user-0000face"
	require.NoError(t, bs.SetHubPersonName(ctx, "lnk-0000000a", label, "Old Name", board.NameSetHere))
	require.NoError(t, bs.SetSelfPersonName(ctx, "lnk-0000000a", personID(1), "Dana Kim"))
	require.NoError(t, bs.SetSelfPersonName(ctx, "lnk-0000000a", personID(2), "Eli Park"))
	for id, want := range map[string]string{label: "Old Name", personID(1): "Dana Kim", personID(2): "Eli Park"} {
		n, err := bs.HubPersonName(ctx, "lnk-0000000a", id)
		require.NoError(t, err)
		require.Equal(t, want, n, id)
	}
	k0, _ := bs.PersonKey(ctx, "lnk-0000000a", label)
	k1, _ := bs.PersonKey(ctx, "lnk-0000000a", personID(1))
	k2, _ := bs.PersonKey(ctx, "lnk-0000000a", personID(2))
	require.Len(t, map[string]bool{k0: true, k1: true, k2: true}, 3, "three people, three keys")
	_, setBy, _ := bs.HubPersonRow(ctx, "lnk-0000000a", label)
	require.Equal(t, board.NameSetHere, setBy, "the here override stays on the legacy row")
	// a new person cannot take the other's name, and never learns whose it is
	_, err = bs.CheckPersonNameFor(ctx, "dana kim", "lnk-0000000a", personID(2))
	require.ErrorIs(t, err, board.ErrNameTaken)
}
