package board_test

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// Task #29611: the name rules a Coral Hub person's own name meets, here beats self, and the read-time check.

func TestANameIsNeverAnAddressOrARoleThePersonCouldPassForOrAnotherPersonsName(t *testing.T) {
	bs, err := boardtest.Open(t.TempDir() + "/b.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	ctx := context.Background()
	bad := []string{
		"dana@example.com", "dana＠example", "@dana", "see http://x", "ｈｔｔｐ：／／ｘ", "foo.com", "a.co.uk", "sub.domain.org", "ｆｏｏ．ｃｏｍ", "foo。com", "Dana foo.com",
		"Admin", "administrator", "Owner", "Hub", "Guide", "Collaborator", "Moderator", "Everyone", "You", "Аdmin", "0wner",
		"Operator", "Coral",
	}
	for _, n := range bad {
		_, err := bs.CheckPersonName(ctx, n)
		require.Error(t, err, "%q", n)
	}
	for _, n := range []string{"Dana Kim", "J. R. Smith", "Dr. Who", "Mr.", "Ana-Maria", "Zoë O'Neil", "Hub Smith", "Youssef"} {
		_, err := bs.CheckPersonName(ctx, n)
		require.NoError(t, err, "%q", n)
	}
	// another person's name, or a look-alike of it, at any link or at this computer
	require.NoError(t, bs.SetHubPersonName(ctx, "lnk-0000000a", "hub-user-00000001", "Dana Kim", board.NameSetBySelf))
	for _, n := range []string{"Dana Kim", "dana  kim", "Ｄana Kim"} {
		_, err := bs.CheckPersonNameFor(ctx, n, "lnk-0000000b", "hub-user-00000002")
		require.ErrorIs(t, err, board.ErrNameTaken, "%q", n)
		require.NotContains(t, err.Error(), "lnk-", "never says whose")
	}
	got, err := bs.CheckPersonNameFor(ctx, "Dana Kim", "lnk-0000000a", "hub-user-00000001")
	require.NoError(t, err, "a person may keep their own name")
	require.Equal(t, "Dana Kim", got)
	_, err = bs.CheckPersonNameFor(ctx, "Dana Kim", board.PersonLocal, "")
	require.ErrorIs(t, err, board.ErrNameTaken, "the person at this computer too")
}

func TestHereBeatsSelfAndNoPairIsNoRow(t *testing.T) {
	bs, err := boardtest.Open(t.TempDir() + "/b.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	ctx := context.Background()
	const l, u = "lnk-0000000b", "hub-user-00000001"
	require.NoError(t, bs.SetSelfPersonName(ctx, l, u, "Dana"))
	name, by, err := bs.HubPersonRow(ctx, l, u)
	require.NoError(t, err)
	require.Equal(t, [2]string{"Dana", board.NameSetBySelf}, [2]string{name, by})
	require.NoError(t, bs.SetSelfPersonName(ctx, l, u, "Dana K"), "self over self")
	require.NoError(t, bs.SetHubPersonName(ctx, l, u, "Op's Name", board.NameSetHere))
	require.ErrorIs(t, bs.SetSelfPersonName(ctx, l, u, "Mine"), board.ErrNameSetHere)
	name, by, _ = bs.HubPersonRow(ctx, l, u)
	require.Equal(t, [2]string{"Op's Name", board.NameSetHere}, [2]string{name, by}, "unchanged")
	require.Error(t, bs.SetSelfPersonName(ctx, "", u, "X"))
	require.Error(t, bs.SetSelfPersonName(ctx, l, "", "X"), "a stamp with no person is never a link-wide row")
	name, _, _ = bs.HubPersonRow(ctx, l, "")
	require.Empty(t, name)
}

func TestAStoredNameIsShownOnlyWhileItPassesTheRulesToday(t *testing.T) {
	for _, n := range []string{"Dana Kim", "Zoë", strings.Repeat("a", 40)} {
		require.True(t, board.ValidDisplayName(n), n)
	}
	for _, n := range []string{"", "foo.com", "dana@x", "Admin", "Operator", "a<b", "ctl\x07", "Dana\u200b", " Dana", "Dana  Kim", strings.Repeat("a", 41), "hub-user-0000abcd", "Орerator"} {
		require.False(t, board.ValidDisplayName(n), "%q", n)
	}
}
