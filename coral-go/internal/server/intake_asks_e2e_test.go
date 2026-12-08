package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #24794 (goal #382), on the real router: Automations > Asks reads GET /api/intakes and GET /api/intakes/{id}; an ask no playbook took is listed (and gives its place when a playbook takes it later);
// POST /api/intakes/{id}/callback/retry is the Operator's "Send again" and nobody else's, and a second press changes nothing.

func (e *intakeEnv) call(t *testing.T, method, path, body string, set func(*http.Request)) (int, map[string]any) {
	t.Helper()
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	req, _ := http.NewRequest(method, e.ts.URL+path, rd)
	req.Header.Set("Content-Type", "application/json")
	if set != nil {
		set(req)
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(b, &out)
	return resp.StatusCode, out
}

// dashboard is the Operator's own sign-in: the dashboard's cookie.
func (e *intakeEnv) dashboard(t *testing.T) func(*http.Request) {
	t.Helper()
	req, _ := http.NewRequest("POST", e.ts.URL+"/auth/key", strings.NewReader(`{"key":"`+e.key+`"}`))
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	cookies := resp.Cookies()
	return func(r *http.Request) {
		for _, c := range cookies {
			r.AddCookie(c)
		}
	}
}

func asksOf(t *testing.T, out map[string]any) []map[string]any {
	t.Helper()
	raw, _ := out["asks"].([]any)
	rows := make([]map[string]any, 0, len(raw))
	for _, r := range raw {
		rows = append(rows, r.(map[string]any))
	}
	return rows
}

func TestAsksListAnAskNoPlaybookTookUntilOneTakesIt(t *testing.T) {
	e := newIntakeEnv(t)

	// No playbook takes it: nothing starts, the ask is kept and listed under No playbook with its link and labels.
	body := `{"source":"linear","id":"ENG-9","title":"Rename the billing page","labels":["later"],"link":"https://linear.example/ENG-9"}`
	code, out := e.post(t, body, e.withKey)
	require.Equal(t, http.StatusUnprocessableEntity, code, out)
	assert.Equal(t, "no_playbook", out["code"])
	assert.NotEmpty(t, out["intake_id"])
	code, _ = e.post(t, body, e.withKey) // the same ask again is the same row
	require.Equal(t, http.StatusUnprocessableEntity, code)

	code, out = e.call(t, "GET", "/api/intakes", "", e.withKey)
	require.Equal(t, http.StatusOK, code, out)
	rows := asksOf(t, out)
	require.Len(t, rows, 1, "one ask, posted twice")
	assert.Equal(t, "no_playbook", rows[0]["status"])
	assert.Equal(t, "Rename the billing page", rows[0]["title"])
	assert.Equal(t, "https://linear.example/ENG-9", rows[0]["link"])
	assert.Equal(t, []any{"later"}, rows[0]["labels"])
	assert.Empty(t, rows[0]["board_id"], "no team")
	boards, err := e.srv.boardStore.ListProjects(context.Background())
	require.NoError(t, err)
	assert.Empty(t, boards, "no board was made")

	// Later it carries the label the feature playbook takes: the team starts and the row is the started ask, not a second one.
	code, out = e.post(t, `{"source":"linear","id":"ENG-9","title":"Rename the billing page","labels":["agent-ready"]}`, e.withKey)
	require.Equal(t, http.StatusCreated, code, out)
	code, out = e.call(t, "GET", "/api/intakes", "", e.withKey)
	require.Equal(t, http.StatusOK, code, out)
	rows = asksOf(t, out)
	require.Len(t, rows, 1)
	assert.Equal(t, "running", rows[0]["status"])
	assert.Equal(t, "feature", rows[0]["playbook"])
	assert.NotEmpty(t, rows[0]["team"])
	assert.EqualValues(t, 1, out["running"])
}

func TestAnAsksPageShowsItsRecordAndNeverItsSecretOrCallbackQuery(t *testing.T) {
	e := newIntakeEnv(t)
	// The feature playbook asks for two reviewers on each task, so the Operator has a rule to waive below.
	withRules := strings.ReplaceAll(intakeFeature, "%DIR%", e.work) + "tasks:\n  move:\n    review: { reviewers: 2 }\n"
	require.NoError(t, os.WriteFile(filepath.Join(e.srv.cfg.CoralDir(), "playbooks", "feature.yaml"), []byte(withRules), 0o600))
	code, out := e.post(t, `{"source":"linear","id":"ENG-812","title":"Export invoices as CSV","labels":["agent-ready"],"link":"https://linear.example/ENG-812","callback_url":"https://hooks.example.com/services/T0/B0/SECRET?token=abc"}`, e.withKey)
	require.Equal(t, http.StatusCreated, code, out)
	id, _ := out["intake_id"].(string)
	secret, _ := out["callback_secret"].(string)
	require.NotEmpty(t, id)
	require.NotEmpty(t, secret)

	code, page := e.call(t, "GET", "/api/intakes/"+id, "", e.withKey)
	require.Equal(t, http.StatusOK, code, page)
	ask := page["ask"].(map[string]any)
	assert.Equal(t, "running", ask["status"])
	assert.Equal(t, "hooks.example.com", ask["callback_to"], "the host only: a webhook secret can sit in the path")
	assert.Equal(t, "same", page["playbook_now"])
	assert.Equal(t, "api_key", ask["posted_with"], "the page says it came with the API key")
	assert.Equal(t, "coding-team", page["team_template"])
	assert.NotEmpty(t, page["team"])
	raw, _ := json.Marshal(page)
	assert.NotContains(t, string(raw), secret, "the secret is told once, in the reply that started the team")
	assert.NotContains(t, string(raw), "token=abc")
	assert.NotContains(t, string(raw), "SECRET", "no part of the callback's path: a webhook secret can sit there")
	assert.NotContains(t, string(raw), "/services/")
	assert.NotContains(t, string(raw), e.work, "no folder path")

	// The playbook file is edited: the ask keeps its version and says the file changed.
	pb := filepath.Join(e.srv.cfg.CoralDir(), "playbooks", "feature.yaml")
	b, err := os.ReadFile(pb)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(pb, append(b, []byte("# edited\n")...), 0o600))
	_, page = e.call(t, "GET", "/api/intakes/"+id, "", e.withKey)
	assert.Equal(t, "changed", page["playbook_now"])

	// The goal page asks which ask started its goal.
	board, _ := ask["board_id"].(string)
	goal, _ := ask["goal_id"].(float64)
	code, out = e.call(t, "GET", fmt.Sprintf("/api/intakes?board=%s&goal=%d", board, int(goal)), "", e.withKey)
	require.Equal(t, http.StatusOK, code, out)
	require.Len(t, asksOf(t, out), 1)
	assert.Equal(t, id, asksOf(t, out)[0]["id"])
	team, _ := page["team"].(string)
	require.NotEmpty(t, team)
	code, out = e.call(t, "GET", fmt.Sprintf("/api/intakes?board=%s&goal=%d", team, int(goal)), "", e.withKey)
	require.Equal(t, http.StatusOK, code, out)
	require.Len(t, asksOf(t, out), 1, "the goal page names its team, not the board id: the same ask")
	assert.Equal(t, id, asksOf(t, out)[0]["id"])
	code, out = e.call(t, "GET", fmt.Sprintf("/api/intakes?board=%s&goal=%d", board, int(goal)+1), "", e.withKey)
	require.Equal(t, http.StatusOK, code, out)
	assert.Empty(t, asksOf(t, out), "a goal no ask started has no line")
	code, _ = e.call(t, "GET", "/api/intakes?board="+board, "", e.withKey)
	assert.Equal(t, http.StatusBadRequest, code)

	// The Operator waives a rule on one of the goal's tasks (slice 2, #24790): the page lists it as an override, on the task and in the ask's record, and the list counts it.
	ctx := context.Background()
	task, err := e.srv.boardStore.CreateTask(ctx, board, "Help page for the export", "", "medium", "Orchestrator")
	require.NoError(t, err)
	gid := int64(goal)
	require.NoError(t, e.srv.boardStore.SetTaskGoal(ctx, board, task.ID, &gid))
	_, err = e.srv.boardStore.WaiveRule(ctx, board, task.ID, "reviewers", "The help pages live in the wiki", "Operator")
	require.NoError(t, err)
	_, page = e.call(t, "GET", "/api/intakes/"+id, "", e.withKey)
	ask = page["ask"].(map[string]any)
	assert.EqualValues(t, 1, ask["overrides"])
	waivers := ask["rule_waivers"].([]any)
	require.Len(t, waivers, 1)
	assert.Equal(t, "The help pages live in the wiki", waivers[0].(map[string]any)["reason"])
	var onTask []any
	for _, x := range ask["tasks"].([]any) {
		if tk := x.(map[string]any); tk["id"] == float64(task.ID) {
			onTask = tk["waivers"].([]any)
		}
	}
	require.Len(t, onTask, 1, "the waiver sits on its task")
	_, out = e.call(t, "GET", "/api/intakes", "", e.withKey)
	assert.EqualValues(t, 1, asksOf(t, out)[0]["overrides"], "the list counts the override")

	code, _ = e.call(t, "GET", "/api/intakes/in-nope", "", e.withKey)
	assert.Equal(t, http.StatusNotFound, code)

	// Not offered through Coral Hub.
	code, _ = e.call(t, "GET", "/api/intakes", "", func(r *http.Request) { e.withKey(r); r.Header.Set("X-Coral-Via-Tunnel", "1") })
	assert.NotEqual(t, http.StatusOK, code)
}

func TestSendAgainIsTheOperatorsAndASecondPressChangesNothing(t *testing.T) {
	e := newIntakeEnv(t)
	ctx := context.Background()
	code, out := e.post(t, `{"source":"linear","id":"ENG-5","title":"t","labels":["agent-ready"],"callback_url":"https://hooks.example/coral"}`, e.withKey)
	require.Equal(t, http.StatusCreated, code, out)
	id := out["intake_id"].(string)
	require.NoError(t, e.srv.boardStore.RecordCallbackAttempt(ctx, id, "failed", "", "the address answered 503"))
	path := "/api/intakes/" + id + "/callback/retry"

	agentTok, err := e.srv.db.MintSessionToken(ctx, "sid-dev", "claude-dev")
	require.NoError(t, err)
	op := e.dashboard(t)
	for name, set := range map[string]func(*http.Request){
		"no credential":       nil,
		"an agent's token":    func(r *http.Request) { r.Header.Set(store.SessionTokenHeader, agentTok) },
		"the API key":         e.withKey,
		"the Operator by Hub": func(r *http.Request) { op(r); r.Header.Set("X-Coral-Via-Tunnel", "1") },
	} {
		code, out := e.call(t, "POST", path, "", set)
		assert.Contains(t, []int{http.StatusForbidden, http.StatusUnauthorized}, code, "%s: %v", name, out)
	}
	in, err := e.srv.boardStore.GetIntake(ctx, id)
	require.NoError(t, err)
	assert.Equal(t, "failed", in.CallbackState, "a refused press changed nothing")

	code, out = e.call(t, "POST", path, "", op)
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, true, out["queued"])
	in, err = e.srv.boardStore.GetIntake(ctx, id)
	require.NoError(t, err)
	assert.Equal(t, "", in.CallbackState)
	assert.Equal(t, 0, in.CallbackAttempts, "the tries start over")
	assert.Empty(t, in.CallbackError)

	code, out = e.call(t, "POST", path, "", op)
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, false, out["queued"], "a second press changes nothing")

	// An ask with no callback has nothing to send again.
	code, out = e.post(t, `{"source":"linear","id":"ENG-6","title":"t","labels":["agent-ready"]}`, e.withKey)
	require.Equal(t, http.StatusCreated, code, out)
	code, _ = e.call(t, "POST", "/api/intakes/"+out["intake_id"].(string)+"/callback/retry", "", op)
	assert.Equal(t, http.StatusConflict, code)
}
