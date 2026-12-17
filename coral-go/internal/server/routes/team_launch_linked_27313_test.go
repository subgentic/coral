package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

type linkedRig struct {
	*orchRig
	parent, home, project string
}

// newLinkedRig is a team "team" whose Orchestrator may start new teams, a home folder of its own, and a project folder outside it.
func newLinkedRig(t *testing.T, grant map[string]any) *linkedRig {
	t.Helper()
	base := t.TempDir()
	home := filepath.Join(base, "home")
	project := filepath.Join(base, "project")
	require.NoError(t, os.MkdirAll(filepath.Join(home, ".ssh"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(project, ".claude"), 0o755)) // a .claude inside an ordinary project is allowed
	for _, env := range []string{"HOME", "USERPROFILE"} {
		t.Setenv(env, home)
	}
	for _, env := range []string{"APPDATA", "LOCALAPPDATA", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME"} {
		t.Setenv(env, filepath.Join(home, "env", env))
	}
	r := newOrchRig(t)
	b, err := r.h.bs.CreateBoard(context.Background(), "team", "")
	require.NoError(t, err)
	l := &linkedRig{orchRig: r, parent: b.ID, home: home, project: project}
	r.seat("Orchestrator", "Orchestrator", l.parent, "claude", false, 1)
	r.seat("Dev", "Developer", l.parent, "claude", false, 2)
	body := map[string]any{"enabled": true, "seat_session": r.sid["Orchestrator"], "teams_enabled": true}
	for k, v := range grant {
		body[k] = v
	}
	js, _ := json.Marshal(body)
	code, out := r.do("PUT", "/api/board/"+l.parent+"/orchestrator-grant", string(js), operatorClient, "")
	require.Equal(t, http.StatusOK, code, "%v", out)
	return l
}

func (l *linkedRig) start(who, name, dir string, extra map[string]any) (int, map[string]any) {
	l.t.Helper()
	body := map[string]any{"team_name": name, "working_dir": dir, "prompt": "Write the docs.", "members": []map[string]any{
		{"role": "Orchestrator", "agent_type": "claude"}, {"role": "Writer", "agent_type": "claude"}}}
	for k, v := range extra {
		body[k] = v
	}
	js, _ := json.Marshal(body)
	if who == "" {
		return l.do("POST", "/api/board/"+l.parent+"/teams", string(js), operatorClient, "")
	}
	return l.do("POST", "/api/board/"+l.parent+"/teams", string(js), nil, l.tok[who])
}

func (l *linkedRig) boardsNamed(name string) []board.Board {
	l.t.Helper()
	bs, err := l.h.bs.BoardsLabelledForLaunch(context.Background(), name)
	require.NoError(l.t, err)
	return bs
}

func (l *linkedRig) entries(b string) int {
	l.t.Helper()
	s, err := l.h.bs.GetBoardSettings(context.Background(), b)
	require.NoError(l.t, err)
	return len(s.CrossTeamAllowed)
}

func (l *linkedRig) nothingStarted(name string, before int) {
	l.t.Helper()
	assert.Empty(l.t, l.boardsNamed(name), "no team")
	assert.Len(l.t, l.term.sentCommands(), before, "no agent")
	assert.Zero(l.t, l.entries(l.parent), "no link")
	children, err := l.h.bs.TeamChildren(context.Background(), l.parent)
	require.NoError(l.t, err)
	assert.Empty(l.t, children, "no slot held")
}

// #27313 (design #27149): the seat starts a team in any project folder; it is recorded as its child and linked to it, and it starts with its own Orchestrator access off.
func TestTheSeatStartsALinkedTeam(t *testing.T) {
	l := newLinkedRig(t, nil)
	ctx := context.Background()
	status, out := l.start("Orchestrator", "Docs", l.project, nil)
	require.Equal(t, http.StatusOK, status, "%v", out)
	assert.Equal(t, true, out["linked"])
	child, _ := out["board_id"].(string)
	require.NotEmpty(t, child)
	parent, ok, err := l.h.bs.TeamParent(ctx, child)
	require.NoError(t, err)
	require.True(t, ok)
	assert.Equal(t, l.parent, parent)
	assert.True(t, l.h.bs.LaunchedPair(ctx, l.parent, child))
	assert.True(t, l.h.bs.LaunchedPair(ctx, child, l.parent))
	g, err := l.h.bs.GetOrchGrant(ctx, child)
	require.NoError(t, err)
	assert.False(t, g.Enabled, "the new team can't start agents")
	assert.False(t, g.TeamsEnabled, "or teams")
	agents, _ := out["agents"].([]any)
	require.Len(t, agents, 2, "%v", out)
	for _, a := range agents {
		assert.Nil(t, a.(map[string]any)["error"], "%v", a)
	}

	// #27315: the parent's board and log say it, Needs you has one notice with the full folder, and the new team says who started it.
	log, err := l.h.bs.LifecycleLog(ctx, l.parent, 20)
	require.NoError(t, err)
	require.NotEmpty(t, log)
	assert.Equal(t, "team", log[0].Kind)
	assert.Equal(t, "ok", log[0].Status)
	assert.Equal(t, "Docs", log[0].Target)
	msgs, err := l.h.bs.ListMessages(ctx, l.parent, 50, 0, 0)
	require.NoError(t, err)
	said := ""
	for _, m := range msgs {
		said += m.Content + "\n"
	}
	assert.Contains(t, said, "started the team Docs (2 agents in ")
	items, err := TeamLaunchNoticeItems(l.h.bs, l.h.ss, time.Now)(ctx)
	require.NoError(t, err)
	require.Len(t, items, 1)
	assert.Equal(t, "team_launch", items[0].Kind)
	assert.Equal(t, child, items[0].Team)
	assert.Equal(t, "The Orchestrator on team started the team Docs (2 agents) and linked them", items[0].Line)
	assert.Contains(t, items[0].Detail, filepath.Base(l.project))
	assert.NotContains(t, items[0].Detail, "another team", "nothing else works there")
	later, err := TeamLaunchNoticeItems(l.h.bs, l.h.ss, func() time.Time { return time.Now().Add(25 * time.Hour) })(ctx)
	require.NoError(t, err)
	assert.Empty(t, later, "a day later the notice is gone")
	_, grant := l.do("GET", "/api/board/"+child+"/orchestrator-grant", "", operatorClient, "")
	assert.Equal(t, "team", grant["started_by"])
}

// #27481: a folder path cannot mention anyone on the parent's board, and another team that reaches the folder by a symlink still counts as working there.
func TestTheLinkedTeamLineMentionsNobodyAndSeesASymlinkedFolder(t *testing.T) {
	l := newLinkedRig(t, nil)
	ctx := context.Background()
	folder := filepath.Join(l.project, "@all")
	require.NoError(t, os.MkdirAll(folder, 0o755))
	status, out := l.start("Orchestrator", "Docs", folder, nil)
	require.Equal(t, http.StatusOK, status, "%v", out)

	msgs, err := l.h.bs.ListMessages(ctx, l.parent, 50, 0, 0)
	require.NoError(t, err)
	said := ""
	for _, m := range msgs {
		said += m.Content + "\n"
	}
	assert.Contains(t, said, "started the team Docs (2 agents in ")
	assert.NotContains(t, said, "@all")
	log, err := l.h.bs.LifecycleLog(ctx, l.parent, 20)
	require.NoError(t, err)
	require.NotEmpty(t, log)
	assert.NotContains(t, log[0].Note, "@")

	link := filepath.Join(t.TempDir(), "elsewhere")
	if err := os.Symlink(folder, link); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	other := "other"
	require.NoError(t, l.ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: "eeeeeeee-7481-0000-0000-000000000001", AgentType: "claude", AgentName: "Dev", WorkingDir: link, BoardName: &other}))
	items, err := TeamLaunchNoticeItems(l.h.bs, l.h.ss, time.Now)(ctx)
	require.NoError(t, err)
	require.Len(t, items, 1)
	assert.Contains(t, items[0].Detail, "(another team already works here)")
}

func TestOnlyASeatWithTheSwitchStartsATeam(t *testing.T) {
	for name, c := range map[string]struct {
		grant     map[string]any
		who, code string
	}{
		"the switch is off":   {grant: map[string]any{"teams_enabled": false}, who: "Orchestrator", code: "teams_switch_off"},
		"the main one is off": {grant: map[string]any{"enabled": false, "teams_enabled": false}, who: "Orchestrator", code: "orchestrator_switch_off"},
		"another member":      {who: "Dev", code: "not_the_seat"},
		"the Operator":        {who: "", code: "agent_only"},
	} {
		t.Run(name, func(t *testing.T) {
			l := newLinkedRig(t, c.grant)
			before := len(l.term.sentCommands())
			status, out := l.start(c.who, "Docs", l.project, nil)
			assert.Equal(t, http.StatusForbidden, status, "%v", out)
			assert.Equal(t, c.code, out["code"], "%v", out)
			l.nothingStarted("Docs", before)
		})
	}
	t.Run("a roles-only team", func(t *testing.T) {
		l := newLinkedRig(t, nil)
		yes := true
		_, err := l.h.bs.UpdateBoardSettings(context.Background(), l.parent, board.BoardSettingsUpdate{RolesOnly: &yes})
		require.NoError(t, err)
		before := len(l.term.sentCommands())
		status, out := l.start("Orchestrator", "Docs", l.project, nil)
		assert.Equal(t, http.StatusForbidden, status, "%v", out)
		assert.Equal(t, "team_roles_only", out["code"])
		l.nothingStarted("Docs", before)
	})
}

func TestALinkedTeamRequestIsOnlyWhatTheSeatMaySay(t *testing.T) {
	l := newLinkedRig(t, nil)
	before := len(l.term.sentCommands())
	member := func(roles ...string) map[string]any {
		var ms []map[string]any
		for _, r := range roles {
			ms = append(ms, map[string]any{"role": r, "agent_type": "claude"})
		}
		return map[string]any{"members": ms}
	}
	for name, extra := range map[string]map[string]any{
		"flags":               {"flags": []string{"--dangerously-skip-permissions"}},
		"another computer":    {"board_server": "mini"},
		"an existing board":   {"board_id": l.parent},
		"a member's flags":    {"members": []map[string]any{{"role": "Orchestrator", "flags": []string{"--dangerously-skip-permissions"}}}},
		"no Orchestrator":     member("Writer"),
		"two Orchestrators":   member("Orchestrator", "Docs Orchestrator"),
		"one role twice":      member("Orchestrator", "Writer", "writer"),
		"the Operator's name": member("Orchestrator", "Operator"),
		"a terminal":          {"members": []map[string]any{{"role": "Orchestrator", "agent_type": "terminal"}}},
		"no members":          member(),
	} {
		t.Run(name, func(t *testing.T) {
			status, out := l.start("Orchestrator", "Docs", l.project, extra)
			assert.Equal(t, http.StatusBadRequest, status, "%v", out)
			l.nothingStarted("Docs", before)
		})
	}
}

func TestTheFolderOfALinkedTeam(t *testing.T) {
	l := newLinkedRig(t, nil)
	before := len(l.term.sentCommands())
	withData := filepath.Join(filepath.Dir(l.project), "has-data")
	require.NoError(t, os.MkdirAll(filepath.Join(withData, ".coral"), 0o755))
	// Security's SHOULD on #27313: the folders that hold other tools' sign-ins.
	for _, name := range []string{".local", ".kube", ".docker", ".azure"} {
		require.NoError(t, os.MkdirAll(filepath.Join(l.home, name, "share"), 0o755))
	}
	refused := map[string]string{
		"the home folder":            l.home,
		"a folder holding the home":  filepath.Dir(l.home),
		"the filesystem root":        string(filepath.Separator),
		"the key folder":             filepath.Join(l.home, ".ssh"),
		"a folder with a .coral":     withData,
		"a .coral":                   filepath.Join(withData, ".coral"),
		"Coral's data folder":        l.h.cfg.CoralDir(),
		"a folder that is not there": filepath.Join(l.project, "nope"),
		"a relative path":            "project",
		"a network path":             `\\host\share`,
		"the .local folder":          filepath.Join(l.home, ".local"),
		"inside .local":              filepath.Join(l.home, ".local", "share"),
		"the .kube folder":           filepath.Join(l.home, ".kube"),
		"the .docker folder":         filepath.Join(l.home, ".docker"),
		"the .azure folder":          filepath.Join(l.home, ".azure"),
	}
	if link := filepath.Join(filepath.Dir(l.project), "link"); os.Symlink(filepath.Join(l.home, ".ssh"), link) == nil {
		refused["a link to the key folder"] = link
	}
	for name, dir := range refused {
		t.Run(name, func(t *testing.T) {
			status, out := l.start("Orchestrator", "Docs", dir, nil)
			assert.NotEqual(t, http.StatusOK, status, "%v", out)
			assert.Equal(t, "folder_refused", out["code"], "%v", out)
			l.nothingStarted("Docs", before)
		})
	}
}

func TestALinkedTeamThatStartsNobodyLeavesNothing(t *testing.T) {
	t.Run("the parent's live limit is used up", func(t *testing.T) {
		l := newLinkedRig(t, map[string]any{"max_live": 1})
		before := len(l.term.sentCommands())
		status, out := l.start("Orchestrator", "Docs", l.project, nil)
		assert.NotEqual(t, http.StatusOK, status, "%v", out)
		l.nothingStarted("Docs", before)
	})
	t.Run("a name that is taken", func(t *testing.T) {
		l := newLinkedRig(t, nil)
		before := len(l.term.sentCommands())
		status, out := l.start("Orchestrator", "team", l.project, nil)
		assert.Equal(t, http.StatusConflict, status, "%v", out)
		assert.Equal(t, "board_name_exists", out["code"])
		assert.Nil(t, out["candidates"])
		assert.Len(t, l.term.sentCommands(), before)
		assert.Zero(t, l.entries(l.parent))
	})
	t.Run("as many teams as the Operator allows", func(t *testing.T) {
		l := newLinkedRig(t, map[string]any{"max_teams": 1})
		status, out := l.start("Orchestrator", "Docs", l.project, nil)
		require.Equal(t, http.StatusOK, status, "%v", out)
		before := len(l.term.sentCommands())
		status, out = l.start("Orchestrator", "More", l.project, nil)
		assert.Equal(t, http.StatusConflict, status, "%v", out)
		assert.Equal(t, "team_limit", out["code"])
		assert.Empty(t, l.boardsNamed("More"))
		assert.Len(t, l.term.sentCommands(), before)
		assert.Equal(t, 1, l.entries(l.parent), "the first team's link stays, and no other was written")
	})
}
