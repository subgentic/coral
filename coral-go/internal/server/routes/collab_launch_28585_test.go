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
		"flags":             collabLaunchOverrides([]string{"--dangerously-skip-permissions"}, nil, false, false, false, "", false, false, false, false, "", false, "", nil, false),
		"capabilities":      collabLaunchOverrides(nil, nil, true, false, false, "", false, false, false, false, "", false, "", nil, false),
		"tools":             collabLaunchOverrides(nil, []string{"Bash"}, false, false, false, "", false, false, false, false, "", false, "", nil, false),
		"hooks":             collabLaunchOverrides(nil, nil, false, true, false, "", false, false, false, false, "", false, "", nil, false),
		"full access mode":  collabLaunchOverrides(nil, nil, false, false, false, "bypassPermissions", false, false, false, false, "", false, "", nil, false),
		"custom mode":       collabLaunchOverrides(nil, nil, false, false, false, "custom:abc", false, false, false, false, "", false, "", nil, false),
		"keep full access":  collabLaunchOverrides(nil, nil, false, false, false, "", true, false, false, false, "", false, "", nil, false),
		"trust folder":      collabLaunchOverrides(nil, nil, false, false, false, "", false, true, false, false, "", false, "", nil, false),
		"confirm home":      collabLaunchOverrides(nil, nil, false, false, false, "", false, false, true, false, "", false, "", nil, false),
		"another computer":  collabLaunchOverrides(nil, nil, false, false, false, "", false, false, false, false, "other", false, "", nil, false),
		"worktree":          collabLaunchOverrides(nil, nil, false, false, false, "", false, false, false, false, "", true, "", nil, false),
		"checkout a branch": collabLaunchOverrides(nil, nil, false, false, false, "", false, false, false, false, "", false, "main", nil, false),
	} {
		w := httptest.NewRecorder()
		assert.True(t, refuseCollabOverrides(w, collabReq(t, "POST", "/api/sessions/launch", collabOne), over), name)
		assert.Equal(t, http.StatusForbidden, w.Code, name)
		assert.Contains(t, w.Body.String(), "collab_launch_override", name)
		w = httptest.NewRecorder()
		assert.False(t, refuseCollabOverrides(w, hubReq(t, "POST", "/api/sessions/launch", "owner", "hub-user-1234abcd"), over), name+": the owner's launch is as before")
	}
	none := collabLaunchOverrides(nil, nil, false, false, false, "default", false, false, false, false, "local", false, "", nil, false)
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
	owner := hubReq(t, "DELETE", "/api/teams/detail/alpha", "owner", "hub-user-1234abcd")
	refused, w = call(owner, "alpha", "")
	assert.True(t, refused, "the owner through the Hub gives the confirmations too")
	assert.Contains(t, w.Body.String(), "confirm_required")
	refused, _ = call(owner, "alpha", ok)
	assert.False(t, refused, "the owner, confirmed")
	local, _ := http.NewRequest("DELETE", "/api/teams/detail/alpha", nil)
	refused, _ = call(local, "alpha", "")
	assert.False(t, refused, "a local call is as before")
}

// Task #28585 (Security, QA2): a collaborator's launch body is an allowlist. terminal, an unknown type and an empty type are refused for a single launch and for each team member; the folder is never
// made, no skills, backend, resume, worktree task, new or renamed team, workers, presets, custom instructions, base branch or reminders; the plain default is allowed.
func TestACollaboratorsLaunchBodyIsAnAllowlist(t *testing.T) {
	type single struct {
		WorkingDir      string   `json:"working_dir"`
		AgentType       string   `json:"agent_type"`
		DisplayName     string   `json:"display_name"`
		Prompt          string   `json:"prompt"`
		CreateDir       bool     `json:"create_dir"`
		CreateNewFolder bool     `json:"create_new_folder"`
		Skills          []string `json:"skills"`
		Backend         string   `json:"backend"`
		ResumeSessionID string   `json:"resume_session_id"`
		WorktreeTask    int64    `json:"worktree_task"`
		NewBoard        bool     `json:"new_board"`
		RenameOldBoard  bool     `json:"rename_old_board"`
		FutureField     string   `json:"a_field_added_later"`
	}
	ok := single{WorkingDir: "/w", AgentType: "claude", DisplayName: "dev", Prompt: "hi"}
	assert.Empty(t, collabUnlisted(ok, collabLaunchAllowed, true), "the plain default")
	for name, b := range map[string]single{
		"terminal":      {AgentType: "terminal"},
		"Terminal case": {AgentType: " Terminal "},
		"unknown type":  {AgentType: "shell-of-the-future"},
		"empty type":    {},
		"create_dir":    {AgentType: "claude", CreateDir: true},
		"new folder":    {AgentType: "claude", CreateNewFolder: true},
		"skills":        {AgentType: "claude", Skills: []string{"x"}},
		"backend":       {AgentType: "claude", Backend: "x"},
		"resume":        {AgentType: "claude", ResumeSessionID: "s"},
		"worktree task": {AgentType: "claude", WorktreeTask: 4},
		"new board":     {AgentType: "claude", NewBoard: true},
		"rename board":  {AgentType: "claude", RenameOldBoard: true},
		"future field":  {AgentType: "claude", FutureField: "x"},
	} {
		assert.NotEmpty(t, collabUnlisted(b, collabLaunchAllowed, true), name)
	}

	team := func(mod func(*launchTeamRequest)) map[string]bool {
		r := launchTeamRequest{BoardName: "t", Agents: []launchTeamAgent{{Name: "a", AgentType: "claude", Prompt: "p"}}}
		if mod != nil {
			mod(&r)
		}
		return collabTeamOverrides(r)
	}
	for k, v := range team(nil) {
		assert.False(t, v, "the plain team default: "+k)
	}
	for name, mod := range map[string]func(*launchTeamRequest){
		"member terminal":  func(r *launchTeamRequest) { r.Agents[0].AgentType = "terminal" },
		"member unknown":   func(r *launchTeamRequest) { r.Agents[0].AgentType = "x" },
		"member empty":     func(r *launchTeamRequest) { r.Agents[0].AgentType = "" },
		"member skills":    func(r *launchTeamRequest) { r.Agents[0].Skills = []string{"s"} },
		"member reminders": func(r *launchTeamRequest) { r.Agents[0].Reminders = []templateReminder{{}} },
		"create_dir":       func(r *launchTeamRequest) { r.CreateDir = true },
		"backend":          func(r *launchTeamRequest) { r.Backend = "x" },
		"base branch":      func(r *launchTeamRequest) { r.BaseBranch = "main" },
		"new board":        func(r *launchTeamRequest) { r.NewBoard = true },
		"top terminal":     func(r *launchTeamRequest) { r.AgentType = "terminal" },
		"presets": func(r *launchTeamRequest) {
			r.WorkflowPresets = append(r.WorkflowPresets, struct {
				ID           string `json:"id"`
				Name         string `json:"name"`
				Instructions string `json:"instructions"`
				Builtin      bool   `json:"builtin"`
			}{ID: "p"})
		},
	} {
		refused := false
		for _, v := range team(mod) {
			refused = refused || v
		}
		assert.True(t, refused, name)
	}
}

// Task #28710: a collaborator's typed input is recorded under their own id, never as the Operator; the owner's and a local request's stay "Operator".
func TestACollaboratorsTypedInputIsNeverRecordedAsTheOperator(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	assert.Equal(t, "collab:"+collabOne, inputActorFor(collabReq(t, "POST", "/api/sessions/live/a/send", collabOne)))
	assert.Equal(t, "Operator", inputActorFor(hubReq(t, "POST", "/api/sessions/live/a/send", "owner", "hub-user-1234abcd")))
	local, _ := http.NewRequest("POST", "/api/sessions/live/a/send", nil)
	assert.Equal(t, "Operator", inputActorFor(local))
}
