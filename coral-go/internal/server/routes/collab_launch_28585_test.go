package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

const (
	collabOne = "hub-uid-0123456789abcdef0123456789abcdef"
	collabTwo = "hub-uid-fedcba9876543210fedcba9876543210"
)

// collabReq is a request the connector stamped for a server collaborator on an owner route; owner is the same request as the owner's.
func collabReq(t *testing.T, method, path, id string) *http.Request {
	t.Helper()
	r := hubReq(t, method, path, "", "hub-user-1234abcd")
	r.Header.Del(tunnel.HubRoleHeader)
	r.Header.Set(tunnel.HubServerCollabHeader, id)
	r.Header.Set(tunnel.HubCollabEpochHeader, "3")
	return r
}

func TestACollaboratorIsRecognisedOnlyFromTheConnectorsStamp(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	id, ok := collabCaller(collabReq(t, "POST", "/api/sessions/launch", collabOne))
	require.True(t, ok)
	assert.Equal(t, collabOne, id)
	_, ok = collabCaller(hubReq(t, "POST", "/api/sessions/launch", "owner", "hub-user-1234abcd"))
	assert.False(t, ok, "the owner is not a collaborator")
	r, _ := http.NewRequest("POST", "/api/sessions/launch", nil)
	r.Header.Set(tunnel.HubServerCollabHeader, collabOne) // no connector secret: a header any process can send
	r.Header.Set(tunnel.HubCollabEpochHeader, "3")
	_, ok = collabCaller(r)
	assert.False(t, ok)
}

// Task #28585: a collaborator's launch is the computer's default and nothing more, for the restrictive and the Full Access default alike (the default is the saved one; the body names none).
func TestACollaboratorsLaunchCannotAskForMoreThanTheDefault(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	for name, over := range map[string]map[string]bool{
		"flags":             collabLaunchOverrides([]string{"--dangerously-skip-permissions"}, nil, false, false, false, "", false, false, false, false, "", false, ""),
		"capabilities":      collabLaunchOverrides(nil, nil, true, false, false, "", false, false, false, false, "", false, ""),
		"tools":             collabLaunchOverrides(nil, []string{"Bash"}, false, false, false, "", false, false, false, false, "", false, ""),
		"hooks":             collabLaunchOverrides(nil, nil, false, true, false, "", false, false, false, false, "", false, ""),
		"full access mode":  collabLaunchOverrides(nil, nil, false, false, false, "bypassPermissions", false, false, false, false, "", false, ""),
		"custom mode":       collabLaunchOverrides(nil, nil, false, false, false, "custom:abc", false, false, false, false, "", false, ""),
		"keep full access":  collabLaunchOverrides(nil, nil, false, false, false, "", true, false, false, false, "", false, ""),
		"trust folder":      collabLaunchOverrides(nil, nil, false, false, false, "", false, true, false, false, "", false, ""),
		"confirm home":      collabLaunchOverrides(nil, nil, false, false, false, "", false, false, true, false, "", false, ""),
		"another computer":  collabLaunchOverrides(nil, nil, false, false, false, "", false, false, false, false, "other", false, ""),
		"worktree":          collabLaunchOverrides(nil, nil, false, false, false, "", false, false, false, false, "", true, ""),
		"checkout a branch": collabLaunchOverrides(nil, nil, false, false, false, "", false, false, false, false, "", false, "main"),
	} {
		w := httptest.NewRecorder()
		assert.True(t, refuseCollabOverrides(w, collabReq(t, "POST", "/api/sessions/launch", collabOne), over), name)
		assert.Equal(t, http.StatusForbidden, w.Code, name)
		assert.Contains(t, w.Body.String(), "collab_launch_override", name)
		w = httptest.NewRecorder()
		assert.False(t, refuseCollabOverrides(w, hubReq(t, "POST", "/api/sessions/launch", "owner", "hub-user-1234abcd"), over), name+": the owner's launch is as before")
	}
	none := collabLaunchOverrides(nil, nil, false, false, false, "default", false, false, false, false, "local", false, "")
	assert.False(t, refuseCollabOverrides(httptest.NewRecorder(), collabReq(t, "POST", "/api/sessions/launch", collabOne), none), "the default, named or not, is allowed")

	team := launchTeamRequest{Agents: []launchTeamAgent{{Name: "a", PermissionMode: "custom:x"}, {Name: "b", ReviewsOnly: true}}, RolesOnly: true, Worktree: true}
	over := collabTeamOverrides(team)
	assert.True(t, over["agents.permission_mode"] && over["agents.review_settings"] && over["workers"] && over["worktree"])
	assert.NotContains(t, over, "auto_launch", "the team body has no auto_launch field to carry")
}

// A collaborator may end any team or agent on the server (Operator-approved); who started it is kept apart from who acted: creator from the launch record, "unrecorded" when none or ambiguous.
func TestACollaboratorsCreatorIsKeptApartFromTheActor(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, _ := teamArtifactServer(t)
	ctx := context.Background()
	require.NoError(t, h.bs.RecordCollabLaunch(ctx, collabOne, "team", "alpha"))
	require.NoError(t, h.bs.RecordCollabLaunch(ctx, collabOne, "session", "sess-1"))
	require.NoError(t, h.bs.RecordCollabLaunch(ctx, collabOne, "team", "twice"))
	require.NoError(t, h.bs.RecordCollabLaunch(ctx, collabTwo, "team", "twice"))
	r := collabReq(t, "POST", "/api/sessions/live/team/alpha/kill", collabTwo)
	assert.Equal(t, collabOne, collabCreator(r, h.bs, "team", "alpha", ""), "the creator, not the acting collaborator")
	assert.Equal(t, collabOne, collabCreator(r, h.bs, "session", "sess-1", ""))
	assert.Equal(t, collabOne, collabCreator(r, h.bs, "session", "sess-9", "alpha"), "an agent on their team")
	assert.Equal(t, "unrecorded", collabCreator(r, h.bs, "team", "made-by-the-owner", ""))
	assert.Equal(t, "unrecorded", collabCreator(r, h.bs, "team", "twice", ""), "an ambiguous record names nobody")
}

// Team deletion through the Hub: the owner as before, a collaborator for any team with the server and the team named, any other Hub caller refused; a local call is as before.
func TestTeamDeletionThroughTheHubNeedsTheOwnerOrTheCollaboratorAndTheConfirmation(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, _ := teamArtifactServer(t)
	require.NoError(t, h.bs.RecordCollabLaunch(context.Background(), collabOne, "team", "alpha"))
	call := func(r *http.Request, name, body string) (bool, *httptest.ResponseRecorder) {
		r2 := r.Clone(context.Background())
		r2.Body = http.NoBody
		if body != "" {
			r2.Body = nopCloser{strings.NewReader(body)}
			r2.ContentLength = int64(len(body))
		}
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("name", name)
		r2 = r2.WithContext(context.WithValue(r2.Context(), chi.RouteCtxKey, rctx))
		w := httptest.NewRecorder()
		return refuseTeamDeleteCaller(w, r2, h.bs, name), w
	}
	ok := `{"confirm_server":"Work-Mac","confirm_team":"alpha"}`
	c := collabReq(t, "DELETE", "/api/teams/detail/alpha", collabOne)
	refused, w := call(c, "alpha", "")
	assert.True(t, refused)
	assert.Contains(t, w.Body.String(), "confirm_required", "no confirmation")
	refused, w = call(c, "alpha", `{"confirm_server":"work-mac"}`)
	assert.True(t, refused)
	assert.Contains(t, w.Body.String(), "confirm_required", "the team is not named")
	refused, w = call(c, "alpha", `{"confirm_server":"  ","confirm_team":"alpha"}`)
	assert.True(t, refused)
	assert.Contains(t, w.Body.String(), "confirm_required", "a blank server label")
	refused, w = call(c, "alpha", `{"confirm_server":"work-mac","confirm_team":"Alpha"}`)
	assert.True(t, refused)
	assert.Contains(t, w.Body.String(), "confirm_mismatch", "the team name is exact")
	refused, _ = call(c, "alpha", ok)
	assert.False(t, refused, "started by them and confirmed")
	refused, _ = call(collabReq(t, "DELETE", "/api/teams/detail/beta", collabOne), "beta", strings.Replace(ok, "alpha", "beta", 1))
	assert.False(t, refused, "a team the owner made, confirmed")
	refused, w = call(collabReq(t, "DELETE", "/api/teams/detail/beta", collabOne), "beta", "")
	assert.True(t, refused, "a team the owner made, without the confirmation")
	assert.Contains(t, w.Body.String(), "confirm_required")
	refused, _ = call(collabReq(t, "DELETE", "/api/teams/detail/alpha", collabTwo), "alpha", ok)
	assert.False(t, refused, "another collaborator's team, confirmed")
	refused, w = call(hubReq(t, "DELETE", "/api/teams/detail/alpha", "grantee", "hub-user-9999ffff"), "alpha", ok)
	assert.True(t, refused)
	assert.Contains(t, w.Body.String(), "owner_only")
	refused, _ = call(hubReq(t, "DELETE", "/api/teams/detail/alpha", "owner", "hub-user-1234abcd"), "alpha", "")
	assert.False(t, refused, "the owner as before")
	local, _ := http.NewRequest("DELETE", "/api/teams/detail/alpha", nil)
	refused, _ = call(local, "alpha", "")
	assert.False(t, refused, "a local call is as before")
}
