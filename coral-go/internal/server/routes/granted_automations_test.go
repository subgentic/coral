package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// #27679: what a team's Orchestrator may make itself under the Operator's automations switch.

type grantRig struct {
	h     *BoardHandler
	sched *store.ScheduleStore
	repo  string
	other string
}

const seatSession = "sid-claude-orch" // checkAsSession's id for the session claude-orch

func newGrantRig(t *testing.T) *grantRig {
	t.Helper()
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	for _, s := range []struct{ board, id, title, session string }{{"team", "Orchestrator", "Orchestrator", "claude-orch"}, {"team", "Dev", "Developer", "claude-dev"}, {"other", "Orchestrator", "Orchestrator", "claude-orch2"}} {
		_, err := h.bs.Subscribe(ctx, s.board, s.id, s.title, s.session, nil, "all")
		require.NoError(t, err)
	}
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "g.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	repo, err := filepath.EvalSymlinks(t.TempDir())
	require.NoError(t, err)
	other, err := filepath.EvalSymlinks(t.TempDir())
	require.NoError(t, err)
	for _, dir := range []string{repo, other} {
		for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "first"}} {
			cmd := exec.Command("git", args...)
			cmd.Dir = dir
			out, err := cmd.CombinedOutput()
			require.NoError(t, err, string(out))
		}
	}
	teams := store.NewTeamStore(db)
	_, err = teams.CreateTeam(ctx, &store.Team{Name: "team", ConfigJSON: "{}", WorkingDir: repo})
	require.NoError(t, err)
	_, err = teams.CreateTeam(ctx, &store.Team{Name: "other", ConfigJSON: "{}", WorkingDir: other})
	require.NoError(t, err)
	h.SetAutomations(store.NewWorkflowStore(db), teams, nil)
	sched := store.NewScheduleStore(db)
	h.SetGrantedAutomations(sched)
	rg := &grantRig{h: h, sched: sched, repo: repo, other: other}
	rg.grant(t, func(g *board.OrchGrant) {})
	return rg
}

// grant saves the team's grant with the switch on and the seat the session claude-orch, then lets mod change it.
func (rg *grantRig) grant(t *testing.T, mod func(*board.OrchGrant)) {
	t.Helper()
	g := board.OrchGrant{Project: "team", Enabled: true, AutomationsEnabled: true, SeatSession: seatSession, MaxPerHour: 10, MaxLive: 8, IdleMin: 5,
		AutomationsMax: board.DefaultAutomationsMax, AutomationsMinIntervalMin: board.DefaultAutomationsMinInterval, AutomationsShellNeedsApproval: true}
	mod(&g)
	require.NoError(t, rg.h.bs.SetOrchGrant(context.Background(), g, "Operator"))
}

func (rg *grantRig) call(method, body, id string, mod func(*http.Request), fn http.HandlerFunc) (int, map[string]any) {
	req := httptest.NewRequest(method, "/x", bytes.NewReader([]byte(body)))
	req.Header.Set("Content-Type", "application/json")
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("project", "team")
	if id != "" {
		rctx.URLParams.Add("id", id)
	}
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	if mod != nil {
		mod(req)
	}
	rec := httptest.NewRecorder()
	fn(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func (rg *grantRig) create(body string) (int, map[string]any) {
	return rg.call("POST", body, "", checkAsSession("claude-orch"), rg.h.CreateGrantedJob)
}

func jobBody(name, cron string) string {
	return `{"name":"` + name + `","cron_expr":"` + cron + `","prompt":"build the dmg and say how it went"}`
}

func grantedIDText(out map[string]any) string {
	return strings.TrimSuffix(strings.TrimSpace(grantedJSONNumber(out["id"])), ".0")
}

func grantedJSONNumber(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestOnlyTheSeatOfATeamWhoseSwitchIsOnMayMakeAJob(t *testing.T) {
	rg := newGrantRig(t)
	body := jobBody("hourly-build", "0 * * * *")

	code, out := rg.call("POST", body, "", checkAsSession("claude-dev"), rg.h.CreateGrantedJob)
	assert.Equal(t, http.StatusForbidden, code, "a member that is not the seat: %v", out)
	code, out = rg.call("POST", body, "", nil, rg.h.CreateGrantedJob)
	assert.Equal(t, http.StatusForbidden, code, "the Operator uses Automations, not this route: %v", out)
	code, out = rg.call("POST", body, "", checkAsSession("claude-orch2"), rg.h.CreateGrantedJob)
	assert.Equal(t, http.StatusForbidden, code, "the Orchestrator of another team: %v", out)

	rg.grant(t, func(g *board.OrchGrant) { g.AutomationsEnabled = false })
	code, out = rg.create(body)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "automations_not_enabled", out["code"], "the seat is told it is the switch")
	rg.grant(t, func(g *board.OrchGrant) { g.Enabled = false })
	code, _ = rg.create(body)
	assert.Equal(t, http.StatusForbidden, code, "the main switch off holds it too")
	rg.grant(t, func(g *board.OrchGrant) { g.SeatSession = "sid-someone-else" })
	code, _ = rg.create(body)
	assert.Equal(t, http.StatusForbidden, code, "the seat is the session the Operator named, not any Orchestrator")

	ids, err := rg.sched.GrantedIDs(context.Background(), store.GrantedJob, "team")
	require.NoError(t, err)
	assert.Empty(t, ids, "nothing was made")
}

func TestAJobTheSeatMakesIsAPlainPromptJobInTheTeamsFolder(t *testing.T) {
	rg := newGrantRig(t)
	code, out := rg.create(jobBody("hourly-build", "0 * * * *"))
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, "Orchestrator (team)", out["made_by"])
	id := grantedIDText(out)

	job, err := rg.sched.GetScheduledJob(context.Background(), 1)
	require.NoError(t, err)
	require.NotNil(t, job)
	assert.Equal(t, "prompt", job.JobType)
	assert.Equal(t, "claude", job.AgentType)
	assert.Equal(t, rg.repo, job.RepoPath, "the team's own folder")
	assert.Empty(t, job.Flags)
	assert.Zero(t, job.TrustWorktree)
	assert.Zero(t, job.NoWorktree)
	assert.Nil(t, job.WorkflowID)
	assert.Equal(t, 1, job.Enabled)
	assert.Equal(t, "1", id)

	msgs, err := rg.h.bs.ListMessages(context.Background(), "team", 50, 0, 0)
	require.NoError(t, err)
	var said bool
	for _, m := range msgs {
		said = said || strings.Contains(m.Content, "The Orchestrator made the scheduled job \"hourly-build\"")
	}
	assert.True(t, said, "a notice is on the team's board")
}

func TestAJobTakesNoFieldThatWidensWhatRuns(t *testing.T) {
	rg := newGrantRig(t)
	for _, extra := range []string{`"flags":"--dangerously-skip-permissions"`, `"trust_worktree":1`, `"no_worktree":1`, `"agent_type":"codex"`, `"workflow_id":3`, `"job_type":"workflow"`, `"command":"rm -rf /"`, `"cleanup_worktree":0`} {
		body := strings.TrimSuffix(jobBody("hourly-build", "0 * * * *"), "}") + "," + extra + "}"
		code, out := rg.create(body)
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", extra, out)
	}
	jobs, err := rg.sched.ListScheduledJobs(context.Background(), false)
	require.NoError(t, err)
	assert.Empty(t, jobs, "none was made")
}

func TestAJobRunsInTheTeamsFolderOrOneInsideIt(t *testing.T) {
	rg := newGrantRig(t)
	for _, path := range []string{rg.other, "/", t.TempDir(), rg.repo + "/../" + filepath.Base(rg.other)} {
		code, out := rg.create(`{"name":"x","cron_expr":"0 * * * *","prompt":"p","repo_path":"` + path + `"}`)
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", path, out)
	}
	code, out := rg.create(`{"name":"x","cron_expr":"0 * * * *","prompt":"p","repo_path":"` + rg.repo + `"}`)
	assert.Equal(t, http.StatusOK, code, out)
}

func TestTheLimitsAreTheOperatorsSettingsAndZeroRemovesThem(t *testing.T) {
	rg := newGrantRig(t)
	code, out := rg.create(jobBody("often", "*/2 * * * *"))
	assert.Equal(t, http.StatusBadRequest, code, "every 2 minutes is under the default 5: %v", out)
	assert.Contains(t, out["error"], "5 minutes")
	code, out = rg.create(jobBody("five", "*/5 * * * *"))
	assert.Equal(t, http.StatusOK, code, out)

	rg.grant(t, func(g *board.OrchGrant) { g.AutomationsMinIntervalMin = 0 })
	code, out = rg.create(jobBody("often", "*/2 * * * *"))
	assert.Equal(t, http.StatusOK, code, "0 removes the floor: %v", out)
	rg.grant(t, func(g *board.OrchGrant) { g.AutomationsMinIntervalMin = 30 })
	code, _ = rg.create(jobBody("often2", "*/15 * * * *"))
	assert.Equal(t, http.StatusBadRequest, code, "the floor is the Operator's number")

	rg.grant(t, func(g *board.OrchGrant) { g.AutomationsMax = 2 })
	code, out = rg.create(jobBody("third", "0 * * * *"))
	assert.Equal(t, http.StatusConflict, code, "two are held, the limit is two: %v", out)
	rg.grant(t, func(g *board.OrchGrant) { g.AutomationsMax = 0 })
	code, out = rg.create(jobBody("third", "0 * * * *"))
	assert.Equal(t, http.StatusOK, code, "0 removes the count limit: %v", out)
	jobs, err := rg.sched.ListScheduledJobs(context.Background(), false)
	require.NoError(t, err)
	assert.Len(t, jobs, 3, "the refused ones left nothing behind")
}

func TestTheSeatSeesAndChangesOnlyWhatItMade(t *testing.T) {
	rg := newGrantRig(t)
	ctx := context.Background()
	operator, err := rg.sched.CreateScheduledJob(ctx, &store.ScheduledJob{Name: "operators", CronExpr: "0 9 * * *", Timezone: "UTC", AgentType: "claude", RepoPath: rg.repo, Prompt: "the Operator's private prompt", JobType: "prompt", Enabled: 1})
	require.NoError(t, err)
	foreign, err := rg.sched.CreateScheduledJob(ctx, &store.ScheduledJob{Name: "theirs", CronExpr: "0 9 * * *", Timezone: "UTC", AgentType: "claude", RepoPath: rg.other, Prompt: "another team's", JobType: "prompt", Enabled: 1})
	require.NoError(t, err)
	require.NoError(t, rg.sched.MarkGranted(ctx, store.GrantedJob, foreign.ID, "other", "sid-other", 10))
	code, mine := rg.create(jobBody("mine", "0 * * * *"))
	require.Equal(t, http.StatusOK, code, mine)

	code, list := rg.call("GET", "", "", checkAsSession("claude-orch"), rg.h.GrantedJobs)
	require.Equal(t, http.StatusOK, code)
	raw, _ := json.Marshal(list)
	assert.Contains(t, string(raw), "mine")
	assert.NotContains(t, string(raw), "operators")
	assert.NotContains(t, string(raw), "private prompt")
	assert.NotContains(t, string(raw), "theirs")

	for _, victim := range []*store.ScheduledJob{operator, foreign} {
		id := grantedIDText(map[string]any{"id": victim.ID})
		for name, fn := range map[string]http.HandlerFunc{"read": rg.h.GrantedJob, "runs": rg.h.GrantedJobRuns, "toggle": rg.h.ToggleGrantedJob, "run": rg.h.RunGrantedJob, "delete": rg.h.DeleteGrantedJob, "change": rg.h.ChangeGrantedJob} {
			method := "POST"
			if name == "read" || name == "runs" {
				method = "GET"
			}
			code, out := rg.call(method, `{"prompt":"changed"}`, id, checkAsSession("claude-orch"), fn)
			assert.Equal(t, http.StatusNotFound, code, "%s of %s: %v", name, victim.Name, out)
		}
		got, err := rg.sched.GetScheduledJob(ctx, victim.ID)
		require.NoError(t, err)
		require.NotNil(t, got, "still there")
		assert.Equal(t, 1, got.Enabled)
		assert.NotEqual(t, "changed", got.Prompt)
	}
}

func TestTheSeatChangesTogglesAndDeletesItsOwnJob(t *testing.T) {
	rg := newGrantRig(t)
	ctx := context.Background()
	code, made := rg.create(jobBody("mine", "0 * * * *"))
	require.Equal(t, http.StatusOK, code, made)
	id := grantedIDText(made)

	code, out := rg.call("PUT", `{"prompt":"new words","cron_expr":"*/10 * * * *","enabled":false}`, id, checkAsSession("claude-orch"), rg.h.ChangeGrantedJob)
	require.Equal(t, http.StatusOK, code, out)
	job, _ := rg.sched.GetScheduledJob(ctx, 1)
	assert.Equal(t, "new words", job.Prompt)
	assert.Equal(t, "*/10 * * * *", job.CronExpr)
	assert.Zero(t, job.Enabled)
	code, out = rg.call("PUT", `{"flags":"--x"}`, id, checkAsSession("claude-orch"), rg.h.ChangeGrantedJob)
	assert.Equal(t, http.StatusBadRequest, code, "a change takes no flags either: %v", out)
	code, out = rg.call("PUT", `{"cron_expr":"* * * * *"}`, id, checkAsSession("claude-orch"), rg.h.ChangeGrantedJob)
	assert.Equal(t, http.StatusBadRequest, code, "nor a faster schedule than the floor: %v", out)

	code, out = rg.call("POST", "", id, checkAsSession("claude-orch"), rg.h.ToggleGrantedJob)
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, true, out["enabled"])

	code, _ = rg.call("DELETE", "", id, checkAsSession("claude-orch"), rg.h.DeleteGrantedJob)
	require.Equal(t, http.StatusOK, code)
	gone, err := rg.sched.GetScheduledJob(ctx, 1)
	require.NoError(t, err)
	assert.Nil(t, gone)
	owner, mine, err := rg.sched.GrantedBoard(ctx, store.GrantedJob, 1)
	require.NoError(t, err)
	assert.False(t, mine, "the record went with the job (%q)", owner)
}
