package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29404 (Security's SHOULD on #29398): GET /api/people and GET /api/record-actors answer a Hub person who holds grants on some teams with those teams only, not with the whole computer.

const (
	scopeSigner = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	userA       = "hub-user-000000a1" // acted on team1
	userB       = "hub-user-000000b2" // acted on team2
	userC       = "hub-user-000000c3" // the caller: a view grant on team1
	userFree    = "hub-user-000000d4" // never given a grant: the link's own role
)

// grantedTeamsRig has two teams, a person on each, and the sessions of each.
func grantedTeamsRig(t *testing.T) *peopleRig {
	t.Helper()
	p := newPeopleRig(t)
	p.r.Get("/api/record-actors", p.h.RecordActors)
	ctx := context.Background()
	for _, team := range []string{"team1", "team2"} {
		_, err := p.bs.Subscribe(ctx, team, "Dev", "Backend Dev", "s-"+team, nil, "")
		require.NoError(t, err)
	}
	as := func(user string) context.Context {
		return board.WithActionVia(ctx, board.ActionVia{LinkID: selfLink, HubUser: user})
	}
	require.NoError(t, p.bs.NoteActor(as(userA), "team1", board.ActorArtifactDecision, "digest-1", "approved", "Operator"))
	require.NoError(t, p.bs.NoteActor(as(userB), "team2", board.ActorArtifactDecision, "digest-2", "approved", "Operator"))
	_, _, err := p.bs.NoteInputActor(as(userA), "session-1", "Operator", "input")
	require.NoError(t, err)
	_, _, err = p.bs.NoteInputActor(as(userB), "session-2", "Operator", "input")
	require.NoError(t, err)
	was := artifactCircle.SessionBoard
	artifactCircle.SessionBoard = func(_ context.Context, id string) (string, error) {
		return map[string]string{"session-1": "team1", "session-2": "team2"}[id], nil
	}
	t.Cleanup(func() { artifactCircle.SessionBoard = was })
	_, err = p.bs.CreateMemberGrant(ctx, board.NewMemberGrant{LinkID: selfLink, HubUser: userC, Level: board.MemberLevelView, ScopeKind: board.MemberScopeBoard, ScopeID: "team1", BoardID: "team1",
		Label: "Cy", Days: 7, SignedBy: scopeSigner, Nonce: "0000000000000000000001", Ts: time.Now().Unix()})
	require.NoError(t, err)
	return p
}

func peopleKeys(t *testing.T, out map[string]any) map[string]bool {
	t.Helper()
	keys := map[string]bool{}
	for _, one := range out["people"].([]any) {
		keys[one.(map[string]any)["key"].(string)] = true
	}
	return keys
}

func TestPeopleOfAGrantedTeamOnlyAndTheCallersOwnKey(t *testing.T) {
	p := grantedTeamsRig(t)
	ctx := context.Background()
	keyOf := func(user string) string {
		k, err := p.bs.PersonKey(ctx, selfLink, user)
		require.NoError(t, err)
		return k
	}
	get := func(user string) (int, map[string]any) {
		return p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people", nil), selfLink, user))
	}

	code, out := get(userC)
	require.Equal(t, http.StatusOK, code)
	keys := peopleKeys(t, out)
	require.True(t, keys[keyOf(userA)], "the person who acted on the granted team is listed")
	require.False(t, keys[keyOf(userB)], "a person who acted only on another team is not")
	require.True(t, keys[keyOf(userC)], "the caller's own key stays, before they have done anything")
	require.Equal(t, keyOf(userC), out["me"])
	for _, one := range out["people"].([]any) {
		require.Len(t, one.(map[string]any), 5, "the trimmed Hub view: key, name, from, kind, n")
	}

	// A person the link's role decides (never given a grant) and the dashboard still read the whole computer.
	code, out = get(userFree)
	require.Equal(t, http.StatusOK, code)
	keys = peopleKeys(t, out)
	require.True(t, keys[keyOf(userA)] && keys[keyOf(userB)], "no grant on the link: the computer's own people, as before")
	code, out = p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/people", nil)))
	require.Equal(t, http.StatusOK, code)
	keys = peopleKeys(t, out)
	require.True(t, keys[keyOf(userA)] && keys[keyOf(userB)], "this computer's dashboard reads everyone")
}

func TestPeopleOfAPersonWhoseGrantsEndedAreOnlyTheirOwn(t *testing.T) {
	p := grantedTeamsRig(t)
	ctx := context.Background()
	gs, err := p.bs.ListMemberGrants(ctx, "team1", time.Now())
	require.NoError(t, err)
	require.Len(t, gs, 1)
	_, err = p.bs.RevokeMemberGrant(ctx, gs[0].GrantID, time.Now())
	require.NoError(t, err)
	code, out := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people", nil), selfLink, userC))
	require.Equal(t, http.StatusOK, code)
	keyA, _ := p.bs.PersonKey(ctx, selfLink, userA)
	require.False(t, peopleKeys(t, out)[keyA], "an ended grant gives no team's people")
}

func TestRecordActorsRefusesATeamOutsideTheGrant(t *testing.T) {
	p := grantedTeamsRig(t)
	get := func(user, query string) int {
		code, _ := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/record-actors?"+query, nil), selfLink, user))
		return code
	}
	require.Equal(t, http.StatusOK, get(userC, "kind=artifact_decision&ref=digest-1&board=team1"), "the granted team's file")
	require.Equal(t, http.StatusForbidden, get(userC, "kind=artifact_decision&ref=digest-2&board=team2"), "another team's file")
	require.Equal(t, http.StatusForbidden, get(userC, "kind=artifact_decision&refs=digest-1,digest-2&board=team2"), "several refs of another team")
	require.Equal(t, http.StatusOK, get(userC, "kind=terminal_input&ref=session-1"), "a session of the granted team")
	require.Equal(t, http.StatusForbidden, get(userC, "kind=terminal_input&ref=session-2"), "a session of another team")
	require.Equal(t, http.StatusForbidden, get(userC, "kind=terminal_input&refs=session-1,session-2"), "one session of another team refuses all")
	require.Equal(t, http.StatusForbidden, get(userC, "kind=terminal_input&ref=session-unknown"), "a session whose team is not known is not covered")

	// Unchanged for a person the link's role decides and for the dashboard.
	require.Equal(t, http.StatusOK, get(userFree, "kind=artifact_decision&ref=digest-2&board=team2"))
	require.Equal(t, http.StatusOK, get(userFree, "kind=terminal_input&ref=session-2"))
	code, _ := p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/record-actors?kind=artifact_decision&ref=digest-2&board=team2", nil)))
	require.Equal(t, http.StatusOK, code)
}

func TestFullGrantReadsEveryTeamsPeopleAndActors(t *testing.T) {
	board.AllowMemberGatesForTest(t)
	p := grantedTeamsRig(t)
	_, err := p.bs.CreateMemberGrant(context.Background(), board.NewMemberGrant{LinkID: selfLink, HubUser: userFree, Level: board.MemberLevelFull, ScopeKind: board.MemberScopeComputer,
		Label: "Fay", Days: 3, SignedBy: scopeSigner, Nonce: "0000000000000000000002", Ts: time.Now().Unix()})
	require.NoError(t, err)
	code, _ := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/record-actors?kind=artifact_decision&ref=digest-2&board=team2", nil), selfLink, userFree))
	require.Equal(t, http.StatusOK, code, "a Full grant is the whole computer")
	_, out := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people", nil), selfLink, userFree))
	keyB, _ := p.bs.PersonKey(context.Background(), selfLink, userB)
	require.True(t, peopleKeys(t, out)[keyB])
}
