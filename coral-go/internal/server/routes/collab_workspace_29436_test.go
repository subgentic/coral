package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
)

// launchAs is a launch body sent through Launch as the given request's caller.
func launchAs(t *testing.T, h *SessionsHandler, base *http.Request, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(base.Method, base.URL.Path, strings.NewReader(body))
	req.Header = base.Header.Clone()
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = base.RemoteAddr
	w := httptest.NewRecorder()
	h.Launch(w, req)
	return w
}

// Task #29436: a collaborator makes a team while the boards table is under its cap of 20, counted from the rows; the 21st is refused and nothing is made; the owner's launch is as before.
func TestACollaboratorMakesTeamsOnlyUnderTheBoardCapCountedFromTheRows(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, _, _ := setupSessionsTestServerWithConfig(t, config.Load(t.TempDir()))
	ctx := context.Background()
	for i := 0; i < collabMaxBoards-1; i++ {
		_, err := h.bs.CreateBoard(ctx, "owner-team-"+string(rune('a'+i)), "tester") // the owner's own teams count: the cap is the table's
		require.NoError(t, err)
	}
	mk := func(r *http.Request, name string) (*httptest.ResponseRecorder, string) {
		w := httptest.NewRecorder()
		r, _ = withCollabFacts(r)
		key, _, ok := h.launchBoardWith(w, r, "", name, false, false)
		if ok {
			return w, key
		}
		return w, ""
	}
	_, key := mk(collabReq(t, "POST", "/api/sessions/launch", collabOne), "last-place")
	require.NotEmpty(t, key, "the 20th team is made")
	w, key := mk(collabReq(t, "POST", "/api/sessions/launch", collabOne), "one-too-many")
	assert.Empty(t, key)
	assert.Equal(t, http.StatusForbidden, w.Code)
	assert.Contains(t, w.Body.String(), "collab_board_limit")
	_, err := h.bs.GetBoard(ctx, "one-too-many")
	assert.Error(t, err, "the refused team was not made")
	ids, err := h.bs.BoardKeys(ctx)
	require.NoError(t, err)
	assert.Len(t, ids, collabMaxBoards)

	// the owner's launch has no such cap
	w = httptest.NewRecorder()
	_, _, ok := h.launchBoardWith(w, hubReq(t, "POST", "/api/sessions/launch", "owner", "hub-user-1234abcd"), "", "owners-21st", false, false)
	assert.True(t, ok, "the owner's launch is as before: %s", w.Body.String())

	// the Activity row says what was made
	r, f := withCollabFacts(collabReq(t, "POST", "/api/sessions/launch", collabOne))
	f.createdTeam, f.renamedFrom, f.renamedTo, f.worktree, f.skills = true, "alpha", "alpha-2026-12-25", "fix", 2
	assert.Equal(t, "workspace:created_team,renamed_team:alpha->alpha-2026-12-25,worktree:fix,skills:2", collabFactsOf(r).note())
	_, nf := withCollabFacts(hubReq(t, "POST", "/api/sessions/launch", "owner", "hub-user-1234abcd"))
	assert.Nil(t, nf, "no facts for the owner")
	assert.Equal(t, "", (*collabFacts)(nil).note())
}

// A collaborator's rename_old_board relabels the old team and says both names; a team with live agents is not renamed.
func TestACollaboratorsRenameOfAnOldTeamNamesBothLabels(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, _, _ := setupSessionsTestServerWithConfig(t, config.Load(t.TempDir()))
	ctx := context.Background()
	old, err := h.bs.CreateBoard(ctx, "alpha", "tester")
	require.NoError(t, err)
	_, err = h.bs.Subscribe(ctx, old.ID, "Dev", "Developer", "claude-alpha-dev", nil, "all") // a member makes the board "in use", so the name is taken
	require.NoError(t, err)
	r, f := withCollabFacts(collabReq(t, "POST", "/api/sessions/launch", collabOne))
	w := httptest.NewRecorder()
	key, created, ok := h.launchBoardWith(w, r, "", "alpha", false, true)
	require.True(t, ok, w.Body.String())
	assert.True(t, created)
	assert.NotEqual(t, old.ID, key)
	assert.Equal(t, "alpha", f.renamedFrom)
	assert.Regexp(t, `^alpha-\d{4}-\d{2}-\d{2}$`, f.renamedTo)
	assert.Contains(t, f.note(), "renamed_team:alpha->alpha-")
	b, err := h.bs.GetBoard(ctx, old.ID)
	require.NoError(t, err)
	assert.Equal(t, f.renamedTo, b.Label)
}

// A stream revoked mid-flow has its request context cancelled: the write does not complete, no team and no worktree is made.
func TestARevokedCollaboratorsLaunchWritesNothing(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, _, ss := setupSessionsTestServerWithConfig(t, config.Load(t.TempDir()))
	require.NoError(t, ss.SetSetting(context.Background(), "launch_in_worktree", "true"))
	repo := worktreeRepo(t)
	t.Setenv("CORAL_PROJECT_ROOTS", filepath.Dir(realOf(t, repo)))
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // the Hub revoked the person (or their epoch went stale) and the stream's context ended
	r := collabReq(t, "POST", "/api/sessions/launch", collabOne).WithContext(ctx)
	r, _ = withCollabFacts(r)
	_, _, ok := h.launchBoardWith(httptest.NewRecorder(), r, "", "revoked-team", false, false)
	assert.False(t, ok, "no team is made for an ended stream")
	ids, err := h.bs.BoardKeys(context.Background())
	require.NoError(t, err)
	assert.Empty(t, ids)
	w := httptest.NewRecorder()
	_, ok = h.placeLaunchOnBranch(w, r, repo, &launchNewWorktree{Name: "gone", Base: "main"}, "", false)
	assert.False(t, ok, "no worktree is made for an ended stream")
	assert.NoDirExists(t, filepath.Join(defaultWorktreeDir(realOf(t, repo)), "gone"))
}

// Task #29436: a collaborator's worktree starts from an existing local branch only, in Coral's own folder, and each person has at most five.
func TestACollaboratorsWorktreeIsOnAnExistingBranchInCoralsFolderAndCappedPerPerson(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, _, ss := setupSessionsTestServerWithConfig(t, config.Load(t.TempDir()))
	require.NoError(t, ss.SetSetting(context.Background(), "launch_in_worktree", "true"))
	repo := worktreeRepo(t)
	root := realOf(t, repo)
	t.Setenv("CORAL_PROJECT_ROOTS", filepath.Dir(root)) // a Hub caller is held to the projects (strictBounds): the repository sits in one
	place := func(id, name, base string) (*httptest.ResponseRecorder, string, bool) {
		r, _ := withCollabFacts(collabReq(t, "POST", "/api/sessions/launch", id))
		w := httptest.NewRecorder()
		p, ok := h.placeLaunchOnBranch(w, r, repo, &launchNewWorktree{Name: name, Base: base}, "", false)
		return w, p, ok
	}
	for _, base := range []string{"", "nope", "-main", "--help", "ma", "ma*", "../main", "main..x", "mai n", "main\n", "origin/main", "refs/heads/main"} {
		w, _, ok := place(collabOne, "w-bad", base)
		assert.False(t, ok, "base %q", base)
		assert.Equal(t, http.StatusForbidden, w.Code, "base %q", base)
		assert.Contains(t, w.Body.String(), "collab_worktree_base", "base %q", base)
	}
	assert.NoDirExists(t, filepath.Join(defaultWorktreeDir(root), "w-bad"), "a refused base makes nothing")

	// a path of their own is a launch override, never reached
	assert.True(t, collabWorktreeShapeBad(&launchNewWorktree{Name: "x", Base: "main", Path: "/etc"}))
	assert.True(t, collabWorktreeShapeBad(&launchNewWorktree{Name: "x"}), "no base named")
	assert.False(t, collabWorktreeShapeBad(&launchNewWorktree{Name: "x", Base: "main"}))
	assert.False(t, collabWorktreeShapeBad(nil))

	for i := 0; i < collabMaxWorktrees; i++ {
		name := "w-" + string(rune('a'+i))
		w, p, ok := place(collabOne, name, "main")
		require.True(t, ok, "%s: %s", name, w.Body.String())
		assert.Equal(t, filepath.Join(defaultWorktreeDir(root), name), p, "Coral's own folder")
	}
	w, _, ok := place(collabOne, "w-sixth", "main")
	assert.False(t, ok)
	assert.Equal(t, http.StatusForbidden, w.Code)
	assert.Contains(t, w.Body.String(), "collab_worktree_limit")
	assert.NoDirExists(t, filepath.Join(defaultWorktreeDir(root), "w-sixth"))

	// per person: another collaborator still has their five
	_, _, ok = place(collabTwo, "w-two", "main")
	assert.True(t, ok, "one person's worktrees do not use up another's places")

	// counted from what stands: a worktree whose folder is gone is not counted
	require.NoError(t, os.RemoveAll(filepath.Join(defaultWorktreeDir(root), "w-a")))
	assert.Equal(t, collabMaxWorktrees-1, h.collabWorktreeCount(context.Background(), collabOne))

	// the owner's worktree is not capped or held to an existing base
	rr := httptest.NewRecorder()
	_, ok = h.placeLaunchOnBranch(rr, hubReq(t, "POST", "/api/sessions/launch", "owner", "hub-user-1234abcd"), repo, &launchNewWorktree{Name: "owners"}, "", false)
	assert.True(t, ok, rr.Body.String())
}

// What a collaborator still may not set in a launch, with the Launch grant, is refused whole before anything is made; the same bodies are not refused as overrides for the owner. Skills must be approved.
func TestACollaboratorsLaunchStillRefusesEveryHostTrustBoundary(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, _, _ := setupSessionsTestServerWithConfig(t, config.Load(t.TempDir()))
	for name, body := range map[string]string{
		"keep full access":     `{"working_dir":"/w","agent_type":"claude","keep_full_access":true}`,
		"bypass mode":          `{"working_dir":"/w","agent_type":"claude","permission_mode":"bypassPermissions"}`,
		"dangerous flag":       `{"working_dir":"/w","agent_type":"claude","flags":["--dangerously-skip-permissions"]}`,
		"trust folder":         `{"working_dir":"/w","agent_type":"claude","trust_folder":true}`,
		"confirm home":         `{"working_dir":"/w","agent_type":"claude","confirm_home_folder":true}`,
		"confirm checkout":     `{"working_dir":"/w","agent_type":"claude","confirm_checkout":true}`,
		"tools":                `{"working_dir":"/w","agent_type":"claude","tools":["Bash"]}`,
		"hooks":                `{"working_dir":"/w","agent_type":"claude","hooks":{"x":1}}`,
		"mcp":                  `{"working_dir":"/w","agent_type":"claude","mcpServers":{"x":{}}}`,
		"capabilities":         `{"working_dir":"/w","agent_type":"claude","capabilities":{}}`,
		"create folder":        `{"working_dir":"/w","agent_type":"claude","create_dir":true}`,
		"checkout branch":      `{"working_dir":"/w","agent_type":"claude","checkout_branch":"main"}`,
		"worktree own path":    `{"working_dir":"/w","agent_type":"claude","new_worktree":{"name":"x","base":"main","path":"/etc/x"}}`,
		"worktree no base":     `{"working_dir":"/w","agent_type":"claude","new_worktree":{"name":"x"}}`,
		"worktree task":        `{"working_dir":"/w","agent_type":"claude","worktree_task":5}`,
		"second board of name": `{"working_dir":"/w","agent_type":"claude","board_name":"t","new_board":true}`,
		"another computer":     `{"working_dir":"/w","agent_type":"claude","board_server":"other"}`,
	} {
		w := launchAs(t, h, collabReq(t, "POST", "/api/sessions/launch", collabOne), body)
		assert.Equal(t, http.StatusForbidden, w.Code, name+": "+w.Body.String())
		assert.Contains(t, w.Body.String(), "collab_launch_override", name)
	}
	// an unapproved or unknown skill is a 400 before anything is made
	w := launchAs(t, h, collabReq(t, "POST", "/api/sessions/launch", collabOne), `{"working_dir":"/w","agent_type":"claude","board_name":"skilled","skills":["not-installed"]}`)
	assert.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), `"field":"skills"`)
	ids, err := h.bs.BoardKeys(context.Background())
	require.NoError(t, err)
	assert.Empty(t, ids, "the team was not made for a launch whose skill was refused")
}
