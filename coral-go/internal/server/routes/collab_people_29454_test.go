package routes

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29454 (Hub #379628, "server_collab_people/1"): a verified server collaborator reads every team's people and record actors, whatever grants they hold, held or never had. A request that is not
// stamped as one (revoked, or an ordinary guest) keeps the scope of its grants.

const collabUser = "hub-user-1234abcd" // the label collabReq stamps

// collabGrant gives the collaborator's Hub person a View grant on team1 (the narrow access an ordinary guest has).
func collabGrant(t *testing.T, p *peopleRig, nonce string) board.MemberGrant {
	t.Helper()
	g, err := p.bs.CreateMemberGrant(context.Background(), board.NewMemberGrant{LinkID: selfLink, HubUser: collabUser, Level: board.MemberLevelView, ScopeKind: board.MemberScopeBoard, ScopeID: "team1", BoardID: "team1",
		Label: "Col", Days: 7, SignedBy: scopeSigner, Nonce: nonce, Ts: time.Now().Unix()})
	require.NoError(t, err)
	return *g
}

// expireGrant moves a grant's expiry into the past, as time does.
func expireGrant(t *testing.T, p *peopleRig, id string) {
	t.Helper()
	db, err := sql.Open("sqlite", p.bsPath)
	require.NoError(t, err)
	defer db.Close()
	res, err := db.Exec(`UPDATE member_grant SET expires_at = ? WHERE grant_id = ?`, time.Now().Add(-time.Hour).UTC().Format(time.RFC3339), id)
	require.NoError(t, err)
	n, _ := res.RowsAffected()
	require.EqualValues(t, 1, n)
}

// asCollab is the request as the connector delivers a stamped collaborator's; asStaleCollab is the same person after revocation: the stamp is gone and only the Hub person label remains.
func asCollab(t *testing.T, p *peopleRig, path string) *http.Request {
	t.Helper()
	return peopleStamped(tunneledHub(collabReq(t, http.MethodGet, path, collabOne)), selfLink, collabUser)
}

func asStaleCollab(t *testing.T, path string) *http.Request {
	t.Helper()
	r := hubReq(t, http.MethodGet, path, "", collabUser) // no collaborator headers: ordinary Hub traffic
	return peopleStamped(tunneledHub(r), selfLink, collabUser)
}

func tunneledHub(r *http.Request) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerHub))
}

func TestACollaboratorReadsEveryTeamsPeopleAndActorsWhateverTheirGrants(t *testing.T) {
	withLabel(t, collabUser, nil)
	board.AllowMemberGatesForTest(t)
	ctx := context.Background()
	for _, tc := range []struct {
		name  string
		setup func(t *testing.T, p *peopleRig)
	}{
		{"no grants", func(t *testing.T, p *peopleRig) {}},
		{"an active view grant on one team", func(t *testing.T, p *peopleRig) { collabGrant(t, p, "0000000000000000000010") }},
		{"an expired view grant", func(t *testing.T, p *peopleRig) {
			expireGrant(t, p, collabGrant(t, p, "0000000000000000000011").GrantID)
		}},
		{"an ended (revoked) view grant", func(t *testing.T, p *peopleRig) {
			g := collabGrant(t, p, "0000000000000000000012")
			_, err := p.bs.RevokeMemberGrant(ctx, g.GrantID, time.Now())
			require.NoError(t, err)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := grantedTeamsRig(t)
			tc.setup(t, p)
			keyA, _ := p.bs.PersonKey(ctx, selfLink, userA)
			keyB, _ := p.bs.PersonKey(ctx, selfLink, userB)
			mine, _ := p.bs.PersonKey(ctx, selfLink, collabUser)

			code, out := p.do(t, asCollab(t, p, "/api/people"))
			require.Equal(t, http.StatusOK, code)
			keys := peopleKeys(t, out)
			require.True(t, keys[keyA] && keys[keyB], "both teams' people")
			require.Equal(t, mine, out["me"], "me is the collaborator's own key")
			require.NotEqual(t, "local", out["me"])

			code, out = p.do(t, asCollab(t, p, "/api/people/me"))
			require.Equal(t, http.StatusOK, code)
			require.Contains(t, out, "name", "the collaborator's own name row, as for any stamped Hub person")

			for _, q := range []string{
				"kind=artifact_decision&ref=digest-2&board=team2",
				"kind=artifact_decision&refs=digest-1,digest-2&board=team2",
				"kind=terminal_input&ref=session-2",
				"kind=terminal_input&refs=session-1,session-2",
			} {
				code, _ = p.do(t, asCollab(t, p, "/api/record-actors?"+q))
				require.Equal(t, http.StatusOK, code, q)
			}
		})
	}
}

func TestACollaboratorWhoseStampIsGoneHasTheScopeOfTheirGrantsAgain(t *testing.T) {
	withLabel(t, collabUser, nil)
	board.AllowMemberGatesForTest(t)
	ctx := context.Background()
	p := grantedTeamsRig(t)
	g := collabGrant(t, p, "0000000000000000000020")
	keyA, _ := p.bs.PersonKey(ctx, selfLink, userA)
	keyB, _ := p.bs.PersonKey(ctx, selfLink, userB)

	// Stamped: everything. Not stamped (revoked, or the stale epoch's stream was refused and the person reconnected as a guest): team1's people and files only.
	_, out := p.do(t, asCollab(t, p, "/api/people"))
	require.True(t, peopleKeys(t, out)[keyB])
	code, out := p.do(t, asStaleCollab(t, "/api/people"))
	require.Equal(t, http.StatusOK, code)
	keys := peopleKeys(t, out)
	require.True(t, keys[keyA], "the granted team's people")
	require.False(t, keys[keyB], "another team's person is not read once the stamp is gone")
	code, _ = p.do(t, asStaleCollab(t, "/api/record-actors?kind=artifact_decision&ref=digest-2&board=team2"))
	require.Equal(t, http.StatusForbidden, code)
	code, _ = p.do(t, asStaleCollab(t, "/api/record-actors?kind=artifact_decision&refs=digest-1,digest-2&board=team2"))
	require.Equal(t, http.StatusForbidden, code)
	code, _ = p.do(t, asStaleCollab(t, "/api/record-actors?kind=artifact_decision&ref=digest-1&board=team1"))
	require.Equal(t, http.StatusOK, code, "their own grant still reads its team")

	// With the grant also ended, an unstamped person has only themselves.
	_, err := p.bs.RevokeMemberGrant(ctx, g.GrantID, time.Now())
	require.NoError(t, err)
	_, out = p.do(t, asStaleCollab(t, "/api/people"))
	keys = peopleKeys(t, out)
	require.False(t, keys[keyA] || keys[keyB])
}

func TestAnOrdinaryGuestIsNotMadeWiderByTheCollaboratorScope(t *testing.T) {
	withLabel(t, collabUser, nil)
	p := grantedTeamsRig(t)
	ctx := context.Background()
	keyB, _ := p.bs.PersonKey(ctx, selfLink, userB)
	// userC holds a View grant on team1 (grantedTeamsRig) and carries the owner's marker but no collaborator stamp: still team1 only.
	r := peopleStamped(tunneledHub(hubReq(t, http.MethodGet, "/api/people", "", userC)), selfLink, userC)
	code, out := p.do(t, r)
	require.Equal(t, http.StatusOK, code)
	require.False(t, peopleKeys(t, out)[keyB])
	// A forged pair of collaborator headers with no connector secret is not a collaborator.
	r = peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people", nil), selfLink, userC)
	r.Header.Set("X-Coral-Hub-Server-Collab", collabOne)
	r.Header.Set("X-Coral-Hub-Collab-Epoch", "3")
	_, out = p.do(t, r)
	require.False(t, peopleKeys(t, out)[keyB], "a header any process can send does not widen the scope")
}

// Coral Hub's contract for these reads (G5): a Hub person's query is closed, GET /api/people/me has exactly five fields, a typed input's text is never in a Hub reply, and no name comes from an email.
func TestAHubPersonsPeopleReadsTakeAClosedQuery(t *testing.T) {
	withLabel(t, collabUser, nil)
	p := grantedTeamsRig(t)
	get := func(path string) int {
		code, _ := p.do(t, asCollab(t, p, path))
		return code
	}
	for _, path := range []string{"/api/people", "/api/people/me"} {
		require.Equal(t, http.StatusOK, get(path), path)
		require.Equal(t, http.StatusBadRequest, get(path+"?x=1"), path+" takes no query")
		require.Equal(t, http.StatusBadRequest, get(path+"?"+"a"), path+" takes no query, even a bare key")
	}
	ok := []string{
		"kind=artifact_decision&ref=digest-1&board=team1",
		"kind=artifact_decision&refs=digest-1,digest-2&board=team1",
		"kind=artifact_version&ref=digest-1&board=team1",
		"kind=terminal_input&ref=session-1",
		"kind=terminal_input&refs=session-1,session-2",
		"kind=artifact_comment&ref=digest-1",
	}
	for _, q := range ok {
		require.Equal(t, http.StatusOK, get("/api/record-actors?"+q), q)
	}
	bad := map[string]string{
		"both ref and refs":              "kind=terminal_input&ref=session-1&refs=session-2",
		"neither ref nor refs":           "kind=terminal_input",
		"no kind":                        "ref=session-1",
		"unknown kind":                   "kind=nope&ref=a",
		"an unknown key":                 "kind=terminal_input&ref=session-1&x=1",
		"ref repeated":                   "kind=terminal_input&ref=session-1&ref=session-2",
		"kind repeated":                  "kind=terminal_input&kind=terminal_input&ref=session-1",
		"board repeated":                 "kind=artifact_decision&ref=a&board=team1&board=team2",
		"board for terminal_input":       "kind=terminal_input&ref=session-1&board=team1",
		"board for artifact_comment":     "kind=artifact_comment&ref=digest-1&board=team1",
		"no board for artifact_decision": "kind=artifact_decision&ref=digest-1",
		"no board for artifact_version":  "kind=artifact_version&ref=digest-1",
		"empty ref":                      "kind=terminal_input&ref=",
		"a space in ref":                 "kind=terminal_input&ref=a%20b",
		"a control character in ref":     "kind=terminal_input&ref=a%01b",
		"ref over 200":                   "kind=terminal_input&ref=" + strings.Repeat("a", 201),
		"an empty value in refs":         "kind=terminal_input&refs=a,,b",
		"a repeated value in refs":       "kind=terminal_input&refs=a,a",
		"a space in board":               "kind=artifact_decision&ref=a&board=te%20am",
		"more than 100 refs":             "kind=terminal_input&refs=" + strings.Join(manyRefs(101), ","),
	}
	for name, q := range bad {
		require.Equal(t, http.StatusBadRequest, get("/api/record-actors?"+q), name)
	}
	require.Equal(t, http.StatusOK, get("/api/record-actors?kind=terminal_input&refs="+strings.Join(manyRefs(100), ",")), "exactly 100 is allowed")
	// This computer's own dashboard keeps its looser query.
	code, _ := p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/record-actors?kind=terminal_input&ref=session-1&board=team1", nil)))
	require.Equal(t, http.StatusOK, code)
}

func manyRefs(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = "session-" + strconv.Itoa(i)
	}
	return out
}

func TestPeopleMeHasExactlyFiveFields(t *testing.T) {
	withLabel(t, collabUser, nil)
	p := grantedTeamsRig(t)
	for name, req := range map[string]*http.Request{"collaborator": asCollab(t, p, "/api/people/me"), "guest": asStaleCollab(t, "/api/people/me")} {
		code, out := p.do(t, req)
		require.Equal(t, http.StatusOK, code, name)
		keys := []string{}
		for k := range out {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		require.Equal(t, []string{"computer", "from", "kind", "max", "name"}, keys, name+": exactly these, and no key")
	}
}

func TestATypedInputsTextIsNotInAHubReply(t *testing.T) {
	withLabel(t, collabUser, nil)
	p := grantedTeamsRig(t)
	// The dashboard reads the detail (so the test is not vacuous); a Hub person's reply, single ref or several, has none.
	_, dash := p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/record-actors?kind=terminal_input&ref=session-1", nil)))
	rows := dash["actors"].([]any)
	require.NotEmpty(t, rows)
	require.Contains(t, rows[0].(map[string]any), "detail", "the dashboard's reply still carries it")
	for _, path := range []string{"/api/record-actors?kind=terminal_input&ref=session-1", "/api/record-actors?kind=terminal_input&refs=session-1,session-2"} {
		for name, req := range map[string]*http.Request{"collaborator": asCollab(t, p, path), "guest": asStaleCollab(t, path)} {
			w := httptest.NewRecorder()
			p.r.ServeHTTP(w, req)
			if name == "guest" && w.Code != http.StatusOK {
				continue // a guest of team1 is refused session-2: nothing to read
			}
			require.Equal(t, http.StatusOK, w.Code, name+" "+path)
			require.NotContains(t, w.Body.String(), `"detail"`, name+" "+path)
			require.Contains(t, w.Body.String(), `"person"`, "who typed it stays")
		}
	}
}

func TestACoralHubPersonsNameIsNotShownToAHubCaller(t *testing.T) {
	withLabel(t, collabUser, nil)
	p := grantedTeamsRig(t)
	ctx := context.Background()
	// A name that came from the Hub account (not typed at this computer) is an email on a Coral Hub link: it is blanked, never shown.
	require.NoError(t, p.bs.SetHubPersonName(ctx, managedLink, "hub-user-0000000c", "someone@example.test", board.NameSetBySelf))
	_, err := p.bs.PostHubMessage(board.WithActionVia(ctx, board.ActionVia{LinkID: managedLink, HubUser: "hub-user-0000000c"}), "team1", "hub-user-0000000c", "hi", nil, true)
	require.NoError(t, err)
	w := httptest.NewRecorder()
	p.r.ServeHTTP(w, asCollab(t, p, "/api/people"))
	require.Equal(t, http.StatusOK, w.Code)
	require.NotContains(t, w.Body.String(), "someone@example.test")
	require.NotContains(t, w.Body.String(), "@")
}
