package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Spend queues, slice 10 (task #24845): hold_new_work, ask_operator, a goal's budget, and the Operator's approval of an Orchestrator's hold.

// spendHoldRig is the budget rig with the board's claim route and the Operator's button click mounted as the server wires them.
type spendHoldRig struct {
	*budgetRig
	bh    *BoardHandler
	goals map[string]GoalSpend
}

func newSpendHoldRig(t *testing.T) *spendHoldRig {
	g := &spendHoldRig{budgetRig: newBudgetRig(t), goals: map[string]GoalSpend{}}
	g.sh.GoalUsage = func(context.Context, string) (map[string]GoalSpend, error) { return g.goals, nil }
	g.bh = NewBoardHandler(g.bs)
	g.bh.SetSpendClaim(g.sh.ClaimCheck)
	g.bh.SetSpendButtons(g.sh.RunButton)
	g.r.(chi.Router).Post("/api/board/{project}/tasks/claim", g.bh.ClaimTask)
	g.subscribe("web", "Orchestrator", "Orchestrator", true)
	g.subscribe("web", "QA Engineer", "QA", false)
	g.subscribe("docs", "Docs Writer", "Writer", false)
	return g
}

// spendHoldQueue is a team budget of 1M tokens a day that tells at 80%, holds new work at 100% and asks the Operator then.
func spendHoldQueue(scope any) map[string]any {
	return map[string]any{"description": "Model tokens per day.",
		"limits": map[string]any{"budgets": []any{map[string]any{"name": "Web app team", "scope": scope, "per": "day", "amount": 1000000}}},
		"stages": []any{map[string]any{"key": "running"}, map[string]any{"key": "told", "at": 80}, map[string]any{"key": "waiting", "at": 100, "do": "hold_new_work"},
			map[string]any{"key": "asked", "at": 100, "do": "ask_operator", "offer": []any{map[string]any{"add": 500000}, "wait"}}}}
}

func (g *spendHoldRig) task(project, title string, goal int64) *board.Task {
	g.t.Helper()
	tk, err := g.bs.CreateTask(context.Background(), project, title, "", "high", "Orchestrator")
	require.NoError(g.t, err)
	if goal > 0 {
		require.NoError(g.t, g.bs.SetTaskGoal(context.Background(), project, tk.ID, &goal))
	}
	return tk
}

func (g *spendHoldRig) claim(project, who string, taskID int64) (int, map[string]any) {
	g.t.Helper()
	body := map[string]any{}
	if taskID > 0 {
		body["task_id"] = taskID
	}
	return g.do("token:"+who, "POST", "/api/board/"+project+"/tasks/claim", body)
}

func (g *spendHoldRig) show(name string) map[string]any {
	g.t.Helper()
	code, q := g.do("operator", "GET", "/api/spend-queues/"+strings.ReplaceAll(name, " ", "%20"), nil)
	require.Equal(g.t, 200, code, "%v", q)
	return q
}

// spendAsks are the open questions on the board whose buttons are spend buttons, with the buttons by action.
func (g *spendHoldRig) spendAsks(project string) map[int64]map[string]board.AskButton {
	g.t.Helper()
	ctx := context.Background()
	msgs, err := g.bs.ListMessages(ctx, project, 200, 0, 0)
	require.NoError(g.t, err)
	ids := []int64{}
	for _, m := range msgs {
		ids = append(ids, m.ID)
	}
	btns, err := g.bs.AskButtonsOf(ctx, project, ids)
	require.NoError(g.t, err)
	out := map[int64]map[string]board.AskButton{}
	for id, bs := range btns {
		if closed, _ := g.bs.AskIsClosed(ctx, project, id); closed {
			continue
		}
		for _, b := range bs {
			if board.IsSpendAction(b.Action) {
				if out[id] == nil {
					out[id] = map[string]board.AskButton{}
				}
				out[id][b.Action] = b
			}
		}
	}
	return out
}

func (g *spendHoldRig) click(project string, askID, buttonID int64, person bool) (int, map[string]any) {
	g.t.Helper()
	req := httptest.NewRequest("POST", "/x", bytes.NewReader([]byte("{}")))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("project", project)
	rctx.URLParams.Add("messageID", strconv.FormatInt(askID, 10))
	rctx.URLParams.Add("buttonID", strconv.FormatInt(buttonID, 10))
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	if person {
		req = asPerson(req)
	}
	rec := httptest.NewRecorder()
	g.bh.ClaimAskButton(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func spendMessageText(t *testing.T, bs *board.Store, project string, id int64) string {
	t.Helper()
	msgs, err := bs.ListMessages(context.Background(), project, 200, 0, 0)
	require.NoError(t, err)
	for _, m := range msgs {
		if m.ID == id {
			return m.Content
		}
	}
	t.Fatalf("no message %d on %s", id, project)
	return ""
}

func TestAUsedUpBudgetHoldsNewWorkAndKeepsTheAgentsPlace(t *testing.T) {
	g := newSpendHoldRig(t)
	code, out := g.do("operator", "PUT", "/api/spend-queues/Daily", spendHoldQueue(map[string]any{"team": "web"}))
	require.Equal(t, 201, code, "%v", out)
	assert.Contains(t, out["understood"], "At 100% new work in its scope waits (a running turn is never cut off). At 100% the Operator is asked once per period: add 500K, or let it wait. No model is switched.")
	tk := g.task("web", "Run the full browser suite", 0)
	other := g.task("docs", "Write the guide", 0)

	code, got := g.claim("web", "QA Engineer", 0)
	require.Equal(t, 200, code, "under the budget a claim is as today: %v", got)
	_, err := g.bs.CompleteTask(context.Background(), "web", tk.ID, "QA Engineer", nil)
	require.NoError(t, err)
	tk = g.task("web", "Run the full browser suite", 0)

	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 600000, 400000, 0, "2026-12-09T10:00:00Z")}
	code, got = g.claim("web", "QA Engineer", 0)
	require.Equal(t, http.StatusConflict, code, "%v", got)
	assert.Equal(t, "budget_used_up", got["code"])
	assert.Contains(t, got["error"], "this budget is used up, your place is kept")
	assert.Contains(t, got["error"], `"Web app team" (Daily) has used 1M of 1M tokens today; it starts again at midnight. A turn that is running is never cut off.`)
	assert.Contains(t, got["error"], `Its next task, #`+strconv.FormatInt(tk.ID, 10)+` "Run the full browser suite", waits.`)
	still, err := g.bs.GetTask(context.Background(), "web", tk.ID)
	require.NoError(t, err)
	assert.Equal(t, "pending", still.Status, "the task is not taken: the place is kept")
	code, _ = g.claim("web", "QA Engineer", 0)
	assert.Equal(t, http.StatusConflict, code, "a second claim is refused too")

	code, got = g.claim("docs", "Docs Writer", 0)
	assert.Equal(t, 200, code, "another team's agent is not in the budget's scope: %v", got)
	assert.EqualValues(t, other.ID, got["id"])

	q := g.show("Daily")
	m := budgetMeter(t, q, "Web app team")
	assert.Equal(t, "asked", m["stage"], "the furthest stage reached")
	var held []map[string]any
	for _, x := range q["held"].([]any) {
		if hm := x.(map[string]any); hm["state"] == "waiting" {
			held = append(held, hm)
		}
	}
	require.Len(t, held, 1, "held once per agent, budget and period: %v", q["held"])
	assert.Equal(t, "QA Engineer", held[0]["who"])
	assert.Equal(t, "web", held[0]["team"])
	assert.Equal(t, `Task "Run the full browser suite"`, held[0]["what"])
	assert.Equal(t, "Web app team", held[0]["budget"])
	assert.Equal(t, "today", held[0]["word"])
}

func TestTheOperatorIsAskedOncePerBudgetAndPeriodAndAnAddedAmountLetsWorkStart(t *testing.T) {
	g := newSpendHoldRig(t)
	code, out := g.do("operator", "PUT", "/api/spend-queues/Daily", spendHoldQueue(map[string]any{"team": "web"}))
	require.Equal(t, 201, code, "%v", out)
	tk := g.task("web", "Run the full browser suite", 0)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 600000, 400000, 0, "2026-12-09T10:00:00Z")}
	code, _ = g.claim("web", "QA Engineer", 0)
	require.Equal(t, http.StatusConflict, code)

	g.sh.Tell(context.Background())
	g.sh.Tell(context.Background())
	asks := g.spendAsks("web")
	require.Len(t, asks, 1, "one question per budget and period, however many looks")
	var askID int64
	var btns map[string]board.AskButton
	for id, b := range asks {
		askID, btns = id, b
	}
	assert.Equal(t, "Add 500K for today", btns[board.ActionSpendAdd].Label)
	assert.Equal(t, "Let it wait", btns[board.ActionSpendWait].Label)
	text := spendMessageText(t, g.bs, "web", askID)
	assert.Contains(t, text, `@Operator [Coral spend] The budget "Web app team" (Daily) is used up today: 1M of 1M tokens.`)
	assert.Contains(t, text, `next task, "Run the full browser suite", is waiting; a turn that is running is never cut off. It starts again at midnight.`)
	closed, err := g.bs.AskIsClosed(context.Background(), "web", askID)
	require.NoError(t, err)
	assert.False(t, closed, "the question is open in Needs you")

	m := budgetMeter(t, g.show("Daily"), "Web app team")
	ask, _ := m["ask"].(map[string]any)
	require.NotNil(t, ask, "the view offers the open question in place: %v", m)
	assert.EqualValues(t, askID, ask["message_id"])
	assert.Len(t, ask["buttons"], 2)

	code, got := g.click("web", askID, btns[board.ActionSpendAdd].ID, false)
	assert.Equal(t, http.StatusForbidden, code, "an agent never clicks the Operator's button: %v", got)
	code, got = g.click("web", askID, btns[board.ActionSpendAdd].ID, true)
	require.Equal(t, 200, code, "%v", got)
	assert.Equal(t, "added", got["result"])

	m = budgetMeter(t, g.show("Daily"), "Web app team")
	assert.EqualValues(t, 500000, m["added"])
	assert.EqualValues(t, 66, m["share"], "1M of 1.5M")
	assert.Equal(t, "running", m["stage"], "66% is under every threshold again")
	assert.Nil(t, m["ask"], "the question is answered")
	code, got = g.claim("web", "QA Engineer", 0)
	require.Equal(t, 200, code, "the added amount lets new work start: %v", got)
	assert.EqualValues(t, tk.ID, got["id"])
	q := g.show("Daily")
	for _, x := range q["held"].([]any) {
		assert.NotEqual(t, "waiting", x.(map[string]any)["state"], "nothing waits on a budget that has room")
	}
	g.sh.Tell(context.Background())
	assert.Empty(t, g.spendAsks("web"), "asked once per period, even after an answer")
}

func TestLetItWaitClosesTheQuestionAndAStaleOneSaysWhy(t *testing.T) {
	g := newSpendHoldRig(t)
	code, _ := g.do("operator", "PUT", "/api/spend-queues/Daily", spendHoldQueue(map[string]any{"team": "web"}))
	require.Equal(t, 201, code)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 600000, 400000, 0, "2026-12-09T10:00:00Z")}
	g.sh.Tell(context.Background())
	asks := g.spendAsks("web")
	require.Len(t, asks, 1)
	for id, b := range asks {
		code, got := g.click("web", id, b[board.ActionSpendWait].ID, true)
		require.Equal(t, 200, code, "%v", got)
		assert.Equal(t, "waits", got["result"])
		closed, _ := g.bs.AskIsClosed(context.Background(), "web", id)
		assert.True(t, closed)
	}
	assert.Equal(t, "asked", budgetMeter(t, g.show("Daily"), "Web app team")["stage"], "nothing was added: the work waits")

	g.now = g.now.Add(-24 * 60 * 60 * 1e9) // the day before: asked again for that day, then the day ends
	g.sh.Tell(context.Background())
	asks = g.spendAsks("web")
	require.Len(t, asks, 1)
	g.now = g.now.Add(24 * 60 * 60 * 1e9)
	for id, b := range asks {
		code, got := g.click("web", id, b[board.ActionSpendAdd].ID, true)
		assert.Equal(t, http.StatusConflict, code, "%v", got)
		assert.Equal(t, "period_over", got["code"])
	}
}

func TestAnOrchestratorsHoldWaitsForTheOperatorsApproval(t *testing.T) {
	g := newSpendHoldRig(t)
	code, out := g.do("token:Orchestrator", "PUT", "/api/spend-queues/Web", spendHoldQueue(map[string]any{"team": "web"}))
	require.Equal(t, 201, code, "%v", out)
	assert.Contains(t, out["understood"], "The waiting and asked stages start when the Operator approves this queue in Needs you")
	g.task("web", "Run the full browser suite", 0)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 600000, 400000, 0, "2026-12-09T10:00:00Z")}

	m := budgetMeter(t, g.show("Web"), "Web app team")
	assert.Equal(t, true, m["pending"])
	assert.Equal(t, "told", m["stage"], "not approved: the waiting and asked stages do not apply")
	g.sh.Tell(context.Background())
	asks := g.spendAsks("web")
	require.Len(t, asks, 1, "only the approval question, no ask_operator yet: %v", asks)
	var askID int64
	var btns map[string]board.AskButton
	for id, b := range asks {
		askID, btns = id, b
	}
	require.Contains(t, btns, board.ActionApproveSpend)
	require.Contains(t, btns, board.ActionDenySpend)
	assert.Contains(t, spendMessageText(t, g.bs, "web", askID), `@Operator [Coral spend] The spend queue "Web" waits for your approval:`)
	code, got := g.claim("web", "QA Engineer", 0)
	require.Equal(t, 200, code, "nothing is held before the approval: %v", got)
	_, err := g.bs.CompleteTask(context.Background(), "web", int64(got["id"].(float64)), "QA Engineer", nil)
	require.NoError(t, err)
	g.task("web", "Another", 0)

	code, got = g.click("web", askID, btns[board.ActionApproveSpend].ID, true)
	require.Equal(t, 200, code, "%v", got)
	assert.Equal(t, "approved", got["result"])
	q, err := g.bs.GetSpendQueue(context.Background(), "Web")
	require.NoError(t, err)
	assert.False(t, q.Pending)
	assert.Equal(t, "Orchestrator", q.CreatedBy)
	code, got = g.claim("web", "QA Engineer", 0)
	assert.Equal(t, http.StatusConflict, code, "approved: the hold applies: %v", got)
}

func TestTheOperatorsDenyKeepsTheNoticesAndAStaleApprovalIsRefused(t *testing.T) {
	g := newSpendHoldRig(t)
	code, _ := g.do("token:Orchestrator", "PUT", "/api/spend-queues/Web", spendHoldQueue(map[string]any{"team": "web"}))
	require.Equal(t, 201, code)
	first := g.spendAsks("web")
	require.Len(t, first, 1)

	changed := spendHoldQueue(map[string]any{"team": "web"})
	changed["description"] = "Changed."
	code, _ = g.do("token:Orchestrator", "PUT", "/api/spend-queues/Web", changed)
	require.Equal(t, 200, code)
	for id := range first {
		closed, _ := g.bs.AskIsClosed(context.Background(), "web", id)
		assert.True(t, closed, "the old question no longer names the queue: it is closed")
	}
	second := g.spendAsks("web")
	require.Len(t, second, 1, "a new question for the new definition")
	for id, b := range second {
		code, got := g.click("web", id, b[board.ActionDenySpend].ID, true)
		require.Equal(t, 200, code, "%v", got)
		assert.Equal(t, "denied", got["result"])
	}
	q, err := g.bs.GetSpendQueue(context.Background(), "Web")
	require.NoError(t, err)
	assert.False(t, q.Pending)
	assert.Nil(t, q.Stage("waiting"))
	assert.Nil(t, q.Stage("asked"))
	assert.Equal(t, 80, q.TellAt(), "the notices stay")

	code, _ = g.do("token:Orchestrator", "PUT", "/api/spend-queues/Web", spendHoldQueue(map[string]any{"team": "web"}))
	require.Equal(t, 200, code)
	asks := g.spendAsks("web")
	require.Len(t, asks, 1)
	code, _ = g.do("operator", "PUT", "/api/spend-queues/Web", spendHoldQueue(map[string]any{"team": "web"}))
	require.Equal(t, 200, code, "the Operator's own definition is approved by being made")
	for id := range asks {
		closed, _ := g.bs.AskIsClosed(context.Background(), "web", id)
		assert.True(t, closed, "the Operator replaced the queue: its approval question is closed")
	}
	q, _ = g.bs.GetSpendQueue(context.Background(), "Web")
	assert.False(t, q.Pending)
}

func TestAGoalsBudgetPassesOverTheGoalsTasks(t *testing.T) {
	g := newSpendHoldRig(t)
	ctx := context.Background()
	goal, err := g.bs.CreateGoal(ctx, "web", board.GoalInput{Title: "Ship the shop", CreatedBy: "Operator"})
	require.NoError(t, err)
	other, err := g.bs.CreateGoal(ctx, "docs", board.GoalInput{Title: "Docs goal", CreatedBy: "Operator"})
	require.NoError(t, err)
	code, out := g.do("operator", "PUT", "/api/spend-queues/Per%20ask", spendHoldQueue(map[string]any{"goal": other.ID, "team": "web"}))
	if other.ID != goal.ID {
		assert.Equal(t, 400, code, "a goal of another team is refused: %v", out)
		assert.Contains(t, out["error"], "has no goal")
	}
	code, out = g.do("operator", "PUT", "/api/spend-queues/Per%20ask", spendHoldQueue(map[string]any{"goal": goal.ID, "team": "web"}))
	require.Equal(t, 201, code, "%v", out)
	assert.Contains(t, out["understood"], "per day for goal")

	held := g.task("web", "Goal work", goal.ID)
	free := g.task("web", "Other work", 0)
	g.goals[goalKey("web", goal.ID)] = GoalSpend{Tokens: 1200000}
	m := budgetMeter(t, g.show("Per ask"), "Web app team")
	assert.EqualValues(t, 1200000, m["used"], "the goal's own use, from the Cost page's By goal")
	assert.Equal(t, "goal", m["scope_kind"])

	code, got := g.claim("web", "QA Engineer", 0)
	require.Equal(t, 200, code, "%v", got)
	assert.EqualValues(t, free.ID, got["id"], "the goal's task is passed over; the agent gets its next other task")
	_, err = g.bs.CompleteTask(ctx, "web", free.ID, "QA Engineer", nil)
	require.NoError(t, err)

	code, got = g.claim("web", "QA Engineer", held.ID)
	assert.Equal(t, http.StatusConflict, code, "the goal's task asked for by number waits: %v", got)
	code, got = g.claim("web", "QA Engineer", 0)
	assert.Equal(t, http.StatusConflict, code, "only the goal's work is left: %v", got)
	assert.Contains(t, got["error"], `"Goal work"`)

	assert.Empty(t, g.sh.HeldWords(ctx, "web", "QA Engineer"), "a goal's budget holds tasks, not an agent's wake")
}

// A queue that names teams holds only their agents (Security INFO 3 on task #24844), and the waking or launching agent reads the same words a claim does.
func TestAQueuesTeamsBoundWhomItHoldsAndAnAgentsWakeIsRefused(t *testing.T) {
	g := newSpendHoldRig(t)
	ctx := context.Background()
	q := spendHoldQueue("all")
	q["teams"] = []any{"docs"}
	code, out := g.do("operator", "PUT", "/api/spend-queues/Docs%20only", q)
	require.Equal(t, 201, code, "%v", out)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 900000, 400000, 0, "2026-12-09T10:00:00Z")}
	assert.Empty(t, g.sh.HeldWords(ctx, "web", "QA Engineer"), "the queue names docs only: web is not held")
	words := g.sh.HeldWords(ctx, "docs", "Docs Writer")
	assert.Contains(t, words, "this budget is used up, your place is kept")

	sh := &SessionsHandler{}
	sh.SetSpendHeld(g.sh.HeldWords)
	docs, name := "docs", "Docs Writer"
	sess := &store.LiveSession{SessionID: "d1", AgentName: "docs-writer", DisplayName: &name, BoardName: &docs}
	agent := httptest.NewRequest("POST", "/x", nil)
	agent = agent.WithContext(context.WithValue(agent.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{}))
	require.True(t, agentCaller(agent))
	assert.Contains(t, sh.spendHeldWords(agent, sess), "your place is kept", "an Orchestrator's wake of a held agent is refused")
	person := asPerson(httptest.NewRequest("POST", "/x", nil))
	assert.Empty(t, sh.spendHeldWords(person, sess), "the Operator's own wake is never refused")
}

func TestTheNewStagesAreCheckedAndCheaperModelStillWaits(t *testing.T) {
	g := newSpendHoldRig(t)
	for _, c := range []struct {
		stages []any
		want   string
	}{
		{[]any{map[string]any{"key": "slowed", "at": 90, "do": "cheaper_model"}}, "slowed needs model"}, // slice 12 (task #24847)
		{[]any{map[string]any{"key": "waiting", "at": 100, "do": "ask_operator"}}, "waiting does hold_new_work"},
		{[]any{map[string]any{"key": "waiting"}}, "waiting needs at"},
		{[]any{map[string]any{"key": "waiting", "at": 100, "offer": []any{"wait"}}}, "only asked has an offer"},
		{[]any{map[string]any{"key": "asked", "at": 100, "offer": []any{map[string]any{"add": 0}}}}, "an offer's add is an amount above 0"},
		{[]any{map[string]any{"key": "asked", "at": 100, "offer": []any{"maybe"}}}, `an offer is {add: AMOUNT} or "wait"`},
		{[]any{map[string]any{"key": "asked", "at": 100, "offer": []any{"wait", "wait"}}}, `"wait" is offered once`},
		{[]any{map[string]any{"key": "asked", "at": 100}, map[string]any{"key": "waiting", "at": 100}}, "the stages go in the order"},
	} {
		body := spendHoldQueue(map[string]any{"team": "web"})
		body["stages"] = c.stages
		code, out := g.do("operator", "PUT", "/api/spend-queues/R", body)
		assert.Equal(t, 400, code, "%v", c.stages)
		assert.Contains(t, out["error"], c.want, "%v", c.stages)
	}
	for _, c := range []struct {
		scope any
		want  string
	}{
		{map[string]any{"goal": 3}, "a goal's budget names its team too"},
		{map[string]any{"goal": 3, "team": "web", "agent": "QA Engineer"}, "one agent or one goal, not both"},
	} {
		code, out := g.do("operator", "PUT", "/api/spend-queues/R", spendHoldQueue(c.scope))
		assert.Equal(t, 400, code, "%v", c.scope)
		assert.Contains(t, out["error"], c.want)
	}
	body := spendHoldQueue(map[string]any{"team": "web"})
	body["stages"] = []any{map[string]any{"key": "asked", "at": 100}}
	code, out := g.do("operator", "PUT", "/api/spend-queues/R", body)
	require.Equal(t, 201, code, "%v", out)
	assert.Contains(t, out["understood"], "the Operator is asked once per period: let it wait", "an ask with no offer offers to let it wait")
}
