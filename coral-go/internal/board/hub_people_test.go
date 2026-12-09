package board

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #25340: the name rules, the person key and where it is filled.

func TestCleanPersonNameRules(t *testing.T) {
	ok := map[string]string{
		"Dana":                     "Dana",
		"  Dana   Kim  ":           "Dana Kim",
		"Ｄａｎａ":                     "Dana", // NFKC folds the fullwidth letters
		"Zoë O'Neil-Ng":            "Zoë O'Neil-Ng",
		strings.Repeat("a", 40):    strings.Repeat("a", 40),
		strings.Repeat("é", 40):    strings.Repeat("é", 40), // characters, not bytes
		"dana@example.com (admin)": "dana@example.com (admin)",
	}
	for in, want := range ok {
		got, err := CleanPersonName(in)
		require.NoError(t, err, "%q", in)
		require.Equal(t, want, got, "%q", in)
	}
	bad := []string{"", "   ", strings.Repeat("a", 41), "<b>Dana</b>", "Dana>", "Dana\nKim", "Dana\rKim", "Dana\u2028Kim", "Dana\u202eKim", "Da\u200bna", "Dana\x07", "Dana\ue000", string([]byte{0xff, 'D'})}
	for _, in := range bad {
		_, err := CleanPersonName(in)
		var e ErrPersonName
		require.True(t, errors.As(err, &e), "%q must be refused", in)
		require.NotEmpty(t, e.Why)
	}
}

func TestCheckPersonNameRefusesCoralAndAgentNames(t *testing.T) {
	s := newPeopleStore(t)
	ctx := context.Background()
	_, err := s.Subscribe(ctx, "team", "Lead Developer", "Lead Developer", "", nil, "")
	require.NoError(t, err)
	for _, n := range []string{"Operator", "operator", "ＯＰＥＲＡＴＯＲ", "Orchestrator", "Coral", "this computer", "lead developer", "Lead  Developer"} {
		_, err := s.CheckPersonName(ctx, n)
		var e ErrPersonName
		require.True(t, errors.As(err, &e), "%q must be refused", n)
	}
	got, err := s.CheckPersonName(ctx, "Dana")
	require.NoError(t, err)
	require.Equal(t, "Dana", got)
}

func TestPersonKeyIsOpaquePerPairAndPerInstall(t *testing.T) {
	ctx := context.Background()
	a, b := newPeopleStore(t), newPeopleStore(t)
	k1, err := a.PersonKey(ctx, "lnk-00000001", "hub-user-0000000a")
	require.NoError(t, err)
	k1again, _ := a.PersonKey(ctx, "lnk-00000001", "hub-user-0000000a")
	k2, _ := a.PersonKey(ctx, "lnk-00000002", "hub-user-0000000a") // the same Hub person id on another link is another person
	k3, _ := a.PersonKey(ctx, "lnk-00000001", "hub-user-0000000b")
	other, _ := b.PersonKey(ctx, "lnk-00000001", "hub-user-0000000a")
	require.Regexp(t, `^p-[0-9a-f]{16}$`, k1)
	require.Equal(t, k1, k1again)
	require.NotEqual(t, k1, k2)
	require.NotEqual(t, k1, k3)
	require.NotEqual(t, k1, other, "the key is under each install's own secret")
	require.NotContains(t, k1, "lnk-")
	require.NotContains(t, k1, "hub-user")
}

func TestMessagesCarryThePersonKeyNeverTheName(t *testing.T) {
	s := newPeopleStore(t)
	ctx := context.Background()
	require.NoError(t, s.SetHubPersonName(ctx, "lnk-00000001", "hub-user-0000000a", "Dana Kim", NameSetBySelf))
	require.NoError(t, s.SetHubPersonName(ctx, PersonLocal, "", "Sam", NameSetBySelf))
	hub := WithActionVia(ctx, ActionVia{LinkID: "lnk-00000001", HubUser: "hub-user-0000000a"})
	posted, err := s.PostHubMessage(hub, "team", "hub-user-0000000a", "from the Hub", nil, true)
	require.NoError(t, err)
	want, _ := s.PersonKey(ctx, "lnk-00000001", "hub-user-0000000a")
	require.Equal(t, want, posted.Person)
	_, err = s.PostMessage(ctx, "team", "Operator", "at this computer", nil)
	require.NoError(t, err)
	_, err = s.PostMessage(ctx, "team", "Lead Developer", "an agent", nil)
	require.NoError(t, err)
	_, err = s.PostSystemMessage(ctx, "team", "Operator", "Coral itself", nil)
	require.NoError(t, err)

	msgs, err := s.ListMessages(ctx, "team", 50, 0, 0)
	require.NoError(t, err)
	require.Len(t, msgs, 4)
	require.Equal(t, []string{want, PersonLocal, "", ""}, []string{msgs[0].Person, msgs[1].Person, msgs[2].Person, msgs[3].Person})
	one, err := s.GetMessageByID(ctx, "team", msgs[0].ID)
	require.NoError(t, err)
	require.Equal(t, want, one.Person)
	after, err := s.ListMessagesAfter(ctx, "team", 0, 50)
	require.NoError(t, err)
	require.Equal(t, want, after[0].Person)

	// What any reader of the board (an agent included) gets: the key, never a name, an email or the stamp.
	raw, err := json.Marshal(msgs)
	require.NoError(t, err)
	for _, never := range []string{"Dana", "Sam", "lnk-00000001", "via_link", "via_hub_user"} {
		require.NotContains(t, string(raw), never)
	}
	read, err := s.ReadMessages(ctx, "team", "Lead Developer", 50, true)
	require.NoError(t, err)
	raw, _ = json.Marshal(read)
	require.NotContains(t, string(raw), "Dana")
}

func TestHubPeopleAllAndForgetOfLink(t *testing.T) {
	s := newPeopleStore(t)
	ctx := context.Background()
	require.NoError(t, s.SetHubPersonName(ctx, "lnk-00000001", "hub-user-0000000a", "Dana", NameSetBySelf))
	hub := WithActionVia(ctx, ActionVia{LinkID: "lnk-00000002", HubUser: "hub-user-0000000c"})
	_, err := s.PostHubMessage(hub, "team", "hub-user-0000000c", "unnamed", nil, true)
	require.NoError(t, err)
	all, err := s.HubPeopleAll(ctx, "2000-01-01T00:00:00Z")
	require.NoError(t, err)
	require.Len(t, all, 3, "the named person, the unnamed sender and the person at this computer")
	require.Equal(t, "lnk-00000002", all[0].LinkID, "a person who did something comes before one who only has a name")
	require.Equal(t, 1, all[0].Today)
	require.NotEmpty(t, all[0].First)
	require.Equal(t, PersonLocal, all[2].LinkID)
	k, _ := s.PersonKey(ctx, "lnk-00000002", "hub-user-0000000c")
	p, ok, err := s.HubPersonByKey(ctx, k)
	require.NoError(t, err)
	require.True(t, ok)
	require.Equal(t, "lnk-00000002", p.LinkID)
	require.Equal(t, "", p.Name)
	_, ok, _ = s.HubPersonByKey(ctx, "p-0000000000000000")
	require.False(t, ok)

	require.NoError(t, s.SetHubPersonName(ctx, "lnk-00000001", "hub-user-0000000a", "Dana Kim", NameSetBySelf))
	n, _ := s.HubPersonName(ctx, "lnk-00000001", "hub-user-0000000a")
	require.Equal(t, "Dana Kim", n, "a rename replaces the name")
	require.NoError(t, s.ForgetHubPeopleOfLink(ctx, "lnk-00000001"))
	n, _ = s.HubPersonName(ctx, "lnk-00000001", "hub-user-0000000a")
	require.Equal(t, "", n, "a removed link's names go with it")
}

func newPeopleStore(t *testing.T) *Store { t.Helper(); return testStore(t) }

// Mock part 10: posts made before this change stay "Operator". The cutoff is the newest message at the first open of a build with bylines, and it never moves.
func TestPostsFromBeforeBylinesCarryNoPerson(t *testing.T) {
	s := newPeopleStore(t)
	ctx := context.Background()
	old, err := s.PostMessage(ctx, "team", "Operator", "before", nil)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `DELETE FROM hub_people_since`) // as if this board file was made by an earlier release
	require.NoError(t, err)
	require.NoError(t, s.ensureHubPeopleSchema(ctx))
	require.NoError(t, s.ensureHubPeopleSchema(ctx)) // a later open does not move it
	newer, err := s.PostMessage(ctx, "team", "Operator", "after", nil)
	require.NoError(t, err)
	require.Equal(t, PersonLocal, newer.Person)
	msgs, err := s.ListMessages(ctx, "team", 50, 0, 0)
	require.NoError(t, err)
	require.Equal(t, old.ID, msgs[0].ID)
	require.Equal(t, "", msgs[0].Person)
	require.Equal(t, PersonLocal, msgs[1].Person)
}
