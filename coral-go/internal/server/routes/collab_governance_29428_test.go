package routes

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29428, "server_collab_governance/1": a server collaborator changes a team's two goal rules and reads its lifecycle log. These tests are the server's side; the connector's (who is
// stamped, at which level, and what a revoke ends) is pkg/tunnel/hubcollab_governance_29428_test.go.

const governanceBoard = "team"

// governanceRouter is the settings route as the server mounts it for a Hub caller: the actor step's name for one, and the Activity recorder.
func governanceRouter(h *BoardHandler) http.Handler {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorHub, Name: "Operator"})
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub)))
		})
	})
	r.Use(ActivityRecorder(h.bs, nil))
	r.Put("/api/board/{project}/settings", h.UpdateBoardSettings)
	return r
}

func governancePut(t *testing.T, router http.Handler, base *http.Request, body string) (int, map[string]any) {
	t.Helper()
	w := hubCall(t, router, base, body)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func governanceEnv(t *testing.T) (*BoardHandler, http.Handler) {
	t.Helper()
	holdSettingsNotices(t)
	withLabel(t, "hub-user-1234abcd", nil)
	_, h := setupBoardTestServer(t)
	_, err := h.bs.Subscribe(context.Background(), governanceBoard, "Lead", "Orchestrator", "", nil, "all")
	require.NoError(t, err)
	h.hubCrossTeamLock = func(context.Context) (bool, error) { return true, nil }
	return h, governanceRouter(h)
}

func governanceRules(t *testing.T, h *BoardHandler) (requireGoal, goalRequests bool) {
	t.Helper()
	s, err := h.bs.GetBoardSettings(context.Background(), governanceBoard)
	require.NoError(t, err)
	return s.RequireGoal, s.GoalRequests
}

const governancePath = "/api/board/" + governanceBoard + "/settings"

// A stamped collaborator turns both goal rules on, and every record of it names them by their own id: the board's settings log, the Operator-actions row, the Operator's Activity and the
// notice on the board. Never the owner's label, never "Operator".
func TestACollaboratorChangesTheGoalRulesAndEveryRecordNamesThem(t *testing.T) {
	h, router := governanceEnv(t)
	ctx := context.Background()

	code, out := governancePut(t, router, collabReq(t, "PUT", governancePath, collabOne), `{"subscriber_id":"Operator","require_goal":true,"goal_requests":true}`)
	require.Equal(t, 200, code, "%v", out)
	rg, gr := governanceRules(t, h)
	assert.True(t, rg)
	assert.True(t, gr)

	log, err := h.bs.ListLog(ctx, governanceBoard)
	require.NoError(t, err)
	fields := map[string]string{}
	for _, e := range log {
		fields[e.Field] = e.Actor + " " + e.Old + ">" + e.New
	}
	assert.Equal(t, map[string]string{"require_goal": "collab:" + collabOne + " false>true", "goal_requests": "collab:" + collabOne + " false>true"}, fields, "the settings log names the collaborator")

	actions, err := h.bs.RecentHubOperatorActions(ctx, 10)
	require.NoError(t, err)
	require.Len(t, actions, 1)
	assert.Equal(t, "collab:"+collabOne, actions[0].HubUserID)
	assert.Equal(t, "hub-user-1234abcd", actions[0].HubUser, "the label they are shown by")
	assert.Equal(t, governancePath, actions[0].Path)

	rows, err := h.bs.ListActivity(ctx, board.ActivityFilter{Action: board.ActCollabAction, Limit: 10})
	require.NoError(t, err)
	require.Len(t, rows, 1, "one row of the Operator's Activity")
	assert.Equal(t, "collab:"+collabOne, rows[0].Actor)
	assert.Equal(t, "hub", rows[0].Source)
	assert.Equal(t, "team_rules", rows[0].ItemKind)
	assert.Equal(t, governanceBoard, rows[0].ItemID)

	msgs, err := h.bs.ListMessages(ctx, governanceBoard, 50, 0, 0)
	require.NoError(t, err)
	var notices []string
	for _, m := range msgs {
		if strings.Contains(m.Content, "collab:"+collabOne) {
			notices = append(notices, m.Content)
		}
	}
	require.Len(t, notices, 2, "one notice on the board for each rule: %v", msgs)
	for _, n := range notices {
		assert.Contains(t, n, "A server collaborator, a person the owner invited and not the Operator")
		assert.NotContains(t, n, "Coral Hub's owner")
	}

	// the owner's own change through the Hub is recorded as before: under their label
	code, out = governancePut(t, router, hubReq(t, "PUT", governancePath, "owner", "hub-user-1234abcd"), `{"subscriber_id":"Operator","require_goal":false}`)
	require.Equal(t, 200, code, "%v", out)
	log, err = h.bs.ListLog(ctx, governanceBoard)
	require.NoError(t, err)
	var owners []string
	for _, e := range log {
		if e.Field == "require_goal" && e.New == "false" {
			owners = append(owners, e.Actor)
		}
	}
	assert.Equal(t, []string{"hub-user-1234abcd"}, owners)
	rows, err = h.bs.ListActivity(ctx, board.ActivityFilter{Action: board.ActCollabAction, Limit: 10})
	require.NoError(t, err)
	assert.Len(t, rows, 1, "the owner's change adds no collaborator row")
}

// Fail closed: the computer's own lock for these settings off or unreadable, a body that names a cross-team setting, a stamp that is not whole, and a plain Hub guest. Each is refused and
// nothing is saved or recorded.
func TestACollaboratorsGoalRuleChangeIsRefusedWhenAnythingIsMissing(t *testing.T) {
	h, router := governanceEnv(t)
	ctx := context.Background()
	const both = `{"subscriber_id":"Operator","require_goal":true,"goal_requests":true}`
	unchanged := func(why string) {
		t.Helper()
		rg, gr := governanceRules(t, h)
		assert.False(t, rg, why)
		assert.False(t, gr, why)
		log, err := h.bs.ListLog(ctx, governanceBoard)
		require.NoError(t, err)
		for _, e := range log {
			assert.Equal(t, board.LogEditRefused, e.Kind, "%s: only the count of refused edits is in the settings log: %+v", why, e)
		}
		rows, err := h.bs.ListActivity(ctx, board.ActivityFilter{Action: board.ActCollabAction, Limit: 10})
		require.NoError(t, err)
		assert.Empty(t, rows, why)
	}

	for name, lock := range map[string]func(context.Context) (bool, error){
		"the lock is off":        func(context.Context) (bool, error) { return false, nil },
		"the lock is unreadable": func(context.Context) (bool, error) { return true, errors.New("locked") },
	} {
		h.hubCrossTeamLock = lock
		code, out := governancePut(t, router, collabReq(t, "PUT", governancePath, collabOne), both)
		assert.Equal(t, 403, code, name)
		assert.Equal(t, "hub_changes_off", out["code"], name)
		unchanged(name)
	}
	h.hubCrossTeamLock = nil
	code, out := governancePut(t, router, collabReq(t, "PUT", governancePath, collabOne), both)
	assert.Equal(t, 403, code, "no lock wired")
	assert.Equal(t, "hub_changes_off", out["code"])
	unchanged("no lock wired")
	h.hubCrossTeamLock = func(context.Context) (bool, error) { return true, nil }

	// the links between teams and accounts stay the owner's own, alone or beside a goal rule
	for _, body := range []string{
		`{"subscriber_id":"Operator","cross_team_messaging":true}`,
		`{"subscriber_id":"Operator","cross_team_artifacts":true}`,
		`{"subscriber_id":"Operator","cross_team_servers":[]}`,
		`{"subscriber_id":"Operator","cross_team_allowed":[]}`,
		`{"subscriber_id":"Operator","require_goal":true,"cross_team_messaging":true}`,
		`{"subscriber_id":"Operator","goal_requests":true,"cross_team_allowed":[]}`,
	} {
		code, out := governancePut(t, router, collabReq(t, "PUT", governancePath, collabOne), body)
		assert.Equal(t, 403, code, body)
		assert.Equal(t, "owner_only", out["code"], body)
		unchanged(body)
	}
	s, err := h.bs.GetBoardSettings(ctx, governanceBoard)
	require.NoError(t, err)
	assert.False(t, s.ArtifactsStored, "no cross-team switch was stored")
	assert.False(t, s.MessagingStored, "no cross-team switch was stored")

	// a stamp that is not whole is nobody, and a plain Hub guest is not a collaborator
	noEpoch := collabReq(t, "PUT", governancePath, collabOne)
	noEpoch.Header.Del(tunnel.HubCollabEpochHeader)
	badID := collabReq(t, "PUT", governancePath, "not-an-id")
	withOwner := collabReq(t, "PUT", governancePath, collabOne)
	withOwner.Header.Set(tunnel.HubRoleHeader, tunnel.HubRoleOwner)
	forged := collabReq(t, "PUT", governancePath, collabOne)
	forged.Header.Set(tunnel.ViaHeader, "1") // not the connector's secret
	for name, req := range map[string]*http.Request{
		"no epoch":                    noEpoch,
		"a malformed id":              badID,
		"a stamp beside the owner's":  withOwner,
		"a plain Hub guest":           hubReq(t, "PUT", governancePath, "", "hub-user-9999ffff"),
		"another account's owner":     hubReq(t, "PUT", governancePath, "owner", "hub-user-9999ffff"),
		"a stamp no connector signed": forged,
	} {
		code, _ := governancePut(t, router, req, both)
		assert.Equal(t, 403, code, name)
		unchanged(name)
	}
}

// The other owner-only team routes are refused to a stamped collaborator by their own handlers too, whatever the connector does.
func TestTheOwnersOwnTeamRoutesStillRefuseACollaborator(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, sh, _, _ := setupSessionsTestServer(t)
	_, bh := setupBoardTestServer(t)
	bh.hubCrossTeamLock = func(context.Context) (bool, error) { return true, nil }
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorHub, Name: "Operator"})
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub)))
		})
	})
	r.Put("/api/board/{project}/orchestrator-grant", sh.OrchestratorGrant)
	r.Post("/api/board/{project}/cross-team/enable", bh.HubCrossTeamEnable)
	r.Post("/api/board/{project}/cross-team/files/enable", bh.HubCrossTeamFilesEnable)
	for _, c := range []struct{ method, path, body string }{
		{"PUT", "/api/board/team/orchestrator-grant", `{"enabled":true}`},
		{"POST", "/api/board/team/cross-team/enable", `{}`},
		{"POST", "/api/board/team/cross-team/files/enable", `{}`},
	} {
		w := hubCall(t, r, collabReq(t, c.method, c.path, collabOne), c.body)
		assert.Equal(t, http.StatusForbidden, w.Code, c.path+": "+w.Body.String())
		assert.Contains(t, w.Body.String(), "owner_only", c.path)
	}
	g, err := sh.bs.GetOrchGrant(context.Background(), "team")
	require.NoError(t, err)
	assert.False(t, g.Enabled)
	s, err := bh.bs.GetBoardSettings(context.Background(), "team")
	require.NoError(t, err)
	assert.False(t, s.ArtifactsStored, "no cross-team switch was stored")
	assert.False(t, s.MessagingStored, "no cross-team switch was stored")
}

// The lifecycle log as a collaborator reads it: the rows of an ordinary team without their notes, no row that names the Chief team, and never the Chief team's own log. The owner reads all
// of it, as before.
func TestACollaboratorReadsTheLifecycleLogWithoutNotesOrTheChiefTeam(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, _, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	require.NoError(t, ss.SetSetting(ctx, "chief_team", "Chief of Staff"))
	seed := func(project, kind, target, status, note string) {
		t.Helper()
		id, err := h.bs.ReserveLifecycle(ctx, project, kind, "Orchestrator", target, nil)
		require.NoError(t, err)
		require.NoError(t, h.bs.FinishLifecycle(ctx, id, status, note))
	}
	seed("team", "wake", "Dev", "ok", "")
	seed("team", "stop", "Dev", "failed", "exec: /Users/owner/secret-project/run.sh --prompt 'the plan is PROMPT_TEXT'")
	seed("team", "team", "chief of staff", "ok", "started for the Operator")
	seed("Chief of Staff", "wake", "Assistant", "ok", "PROMPT_TEXT")

	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorHub, Name: "Operator"})
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub)))
		})
	})
	r.Get("/api/board/{project}/lifecycle-log", h.LifecycleLog)
	read := func(req *http.Request) (int, string, []board.LifecycleEntry) {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var rows []board.LifecycleEntry
		_ = json.Unmarshal(w.Body.Bytes(), &rows)
		return w.Code, w.Body.String(), rows
	}

	code, raw, rows := read(collabReq(t, "GET", "/api/board/team/lifecycle-log", collabOne))
	require.Equal(t, 200, code, raw)
	var got []string
	for _, e := range rows {
		got = append(got, e.Kind+" "+e.Target+" "+e.Status)
		assert.Empty(t, e.Note)
	}
	assert.ElementsMatch(t, []string{"wake Dev ok", "stop Dev failed"}, got, "the Chief team's row is left out")
	for _, never := range []string{"PROMPT_TEXT", "secret-project", "started for the Operator", "hief of"} {
		assert.NotContains(t, raw, never)
	}

	for _, path := range []string{"/api/board/Chief%20of%20Staff/lifecycle-log", "/api/board/chief%20of%20staff/lifecycle-log"} {
		code, raw, _ = read(collabReq(t, "GET", path, collabOne))
		assert.Equal(t, 403, code, path)
		assert.Contains(t, raw, "owner_only", path)
		assert.NotContains(t, raw, "PROMPT_TEXT", path)
		assert.NotContains(t, raw, "Assistant", path)
	}

	// the owner, through the Hub: every row and every note, the Chief team's too
	code, raw, rows = read(hubReq(t, "GET", "/api/board/team/lifecycle-log", "owner", "hub-user-1234abcd"))
	require.Equal(t, 200, code, raw)
	assert.Len(t, rows, 3)
	assert.Contains(t, raw, "PROMPT_TEXT")
	code, raw, _ = read(hubReq(t, "GET", "/api/board/Chief%20of%20Staff/lifecycle-log", "owner", "hub-user-1234abcd"))
	assert.Equal(t, 200, code, raw)

	// not a collaborator: refused as before
	noEpoch := collabReq(t, "GET", "/api/board/team/lifecycle-log", collabOne)
	noEpoch.Header.Del(tunnel.HubCollabEpochHeader)
	for name, req := range map[string]*http.Request{"a plain Hub guest": hubReq(t, "GET", "/api/board/team/lifecycle-log", "", "hub-user-9999ffff"), "half a stamp": noEpoch} {
		code, raw, _ = read(req)
		assert.Equal(t, 403, code, name)
		assert.NotContains(t, raw, "Dev", name)
	}
}

// Which team is Chief's is read fail closed: unreadable settings or an unreadable board refuse a collaborator; a team is Chief's by its id or by its label, whatever the case.
func TestTheCollaboratorsLifecycleScopeFailsClosed(t *testing.T) {
	label := func(l string, err error) func(string) (string, error) {
		return func(string) (string, error) { return l, err }
	}
	chief := map[string]string{"chief_team": " Chief of Staff "}
	for _, c := range []struct {
		name     string
		settings map[string]string
		err      error
		project  string
		labelOf  func(string) (string, error)
		refused  bool
	}{
		{"settings unreadable", nil, errors.New("locked"), "team", label("", nil), true},
		{"no settings at all", nil, nil, "team", label("", nil), true},
		{"no Chief team recorded", map[string]string{}, nil, "team", label("", errors.New("never asked")), false},
		{"an ordinary team", chief, nil, "team", label("Team", nil), false},
		{"the Chief team by id", chief, nil, "chief of staff", label("", nil), true},
		{"the Chief team by label", chief, nil, "b-1234", label("CHIEF OF STAFF", nil), true},
		{"the board is unreadable", chief, nil, "b-1234", label("", errors.New("locked")), true},
	} {
		_, refused := collabLifecycleScope(c.settings, c.err, c.project, c.labelOf)
		assert.Equal(t, c.refused, refused, c.name)
	}
	rows := collabLifecycleRows([]board.LifecycleEntry{
		{Kind: "wake", Target: "Dev", Note: "words", Project: "team"},
		{Kind: "team", Target: " chief of staff ", Project: "team"},
		{Kind: "wake", Target: "Assistant", Project: "Chief of Staff"},
	}, "Chief of Staff")
	require.Len(t, rows, 1)
	assert.Equal(t, board.LifecycleEntry{Kind: "wake", Target: "Dev", Project: "team"}, rows[0])
	assert.Len(t, collabLifecycleRows([]board.LifecycleEntry{{Kind: "wake", Target: "Dev", Note: "n"}}, ""), 1)
}
