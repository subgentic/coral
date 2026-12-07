package routes

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Spend queues, slice 12 (task #24847, queues spec section 4.1): cheaper_model, so work slows before it stops.

type slowSwitch struct{ session, model string }

// slowRig is slice 10's rig with three agents of the web team on this computer (QA Engineer on Claude, Frontend Dev on Codex, Research Scout on Gemini, which the stage names no model
// for), the claim's cheaper_model look mounted as the server wires it, and a switch that records what it was asked and, as a confirmed switch does, stores the model.
type slowRig struct {
	*spendHoldRig
	mu       sync.Mutex
	live     []store.LiveSession
	switches []slowSwitch
}

func newSlowRig(t *testing.T) *slowRig {
	g := &slowRig{spendHoldRig: newSpendHoldRig(t)}
	strp := func(s string) *string { return &s }
	g.live = []store.LiveSession{
		{SessionID: "c1", AgentType: "claude", AgentName: "qa", DisplayName: strp("QA Engineer"), BoardName: strp("web"), Model: strp("claude-opus-5-5")},
		{SessionID: "x1", AgentType: "codex", AgentName: "fe", DisplayName: strp("Frontend Dev"), BoardName: strp("web"), Model: strp("gpt-5")},
		{SessionID: "g1", AgentType: "gemini", AgentName: "scout", DisplayName: strp("Research Scout"), BoardName: strp("web")}}
	g.subscribe("web", "Frontend Dev", "Frontend", false)
	g.sh.Live = func(context.Context) ([]store.LiveSession, error) {
		g.mu.Lock()
		defer g.mu.Unlock()
		return append([]store.LiveSession(nil), g.live...), nil
	}
	g.sh.SwitchModel = func(_ context.Context, sessionID, model string) (bool, error) {
		g.mu.Lock()
		defer g.mu.Unlock()
		g.switches = append(g.switches, slowSwitch{sessionID, model})
		for i := range g.live {
			if g.live[i].SessionID == sessionID {
				m := model
				g.live[i].Model = &m
				return g.live[i].AgentType == "claude", nil
			}
		}
		return false, nil
	}
	g.bh.SetSpendSlow(g.sh.SlowCheck)
	return g
}

func (g *slowRig) setModel(session, model string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for i := range g.live {
		if g.live[i].SessionID == session {
			g.live[i].Model = &model
		}
	}
}

func (g *slowRig) switched() []slowSwitch {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]slowSwitch(nil), g.switches...)
}

// slowQueue is the spec's Daily budgets for the web team: told at 80%, the cheaper model at 90%, new work waits at 100%.
func slowQueue() map[string]any {
	return map[string]any{"description": "Model tokens per day.",
		"limits": map[string]any{"budgets": []any{map[string]any{"name": "Web app team", "scope": map[string]any{"team": "web"}, "per": "day", "amount": 1000000}}},
		"stages": []any{map[string]any{"key": "running"}, map[string]any{"key": "told", "at": 80},
			map[string]any{"key": "slowed", "at": 90, "do": "cheaper_model", "model": map[string]any{"claude": "claude-haiku-5-5", "codex": "gpt-5-mini"}},
			map[string]any{"key": "waiting", "at": 100, "do": "hold_new_work"}}}
}

// heldRows are the view's Held and slowed rows: who, state, what.
func heldRows(q map[string]any) [][3]string {
	var out [][3]string
	for _, h := range q["held"].([]any) {
		r := h.(map[string]any)
		out = append(out, [3]string{r["who"].(string), r["state"].(string), r["what"].(string)})
	}
	return out
}

func recordKinds(q map[string]any, kind string) []map[string]any {
	var out []map[string]any
	for _, r := range q["records"].([]any) {
		if rr := r.(map[string]any); rr["kind"] == kind {
			out = append(out, rr)
		}
	}
	return out
}

func TestABudgetAtItsSlowedStageSwitchesAnAgentAtItsNextClaimAndBackAtTheNextPeriod(t *testing.T) {
	g := newSlowRig(t)
	ctx := context.Background()
	code, out := g.do("operator", "PUT", "/api/spend-queues/Daily", slowQueue())
	require.Equal(t, 201, code, "%v", out)
	assert.Contains(t, out["understood"], "At 90% new tasks start on the cheaper model: claude agents on claude-haiku-5-5, codex agents on gpt-5-mini (a Claude agent is switched between tasks; another kind at its next start), and it goes back at the next period")
	assert.NotContains(t, out["understood"], "No model is switched")
	assert.Equal(t, false, out["queue"].(map[string]any)["pending"], "the Operator's own queue is approved by being made")

	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 600000, 320000, 0, "2026-12-09T10:00:00Z")}
	q := g.show("Daily")
	assert.Equal(t, "slowed", budgetMeter(t, q, "Web app team")["stage"], "92% of the budget: the slowed stage")
	assert.Equal(t, [][3]string{{"Frontend Dev", "slowed_next", "Nothing yet: its running task finishes first"}, {"QA Engineer", "slowed_next", "Nothing yet: its running task finishes first"}}, heldRows(q),
		"each agent in scope whose kind the stage names, before its next task; Research Scout runs Gemini, which it names no model for")
	assert.Empty(t, g.switched(), "a budget switches nobody in the middle of a task")

	tk := g.task("web", "Run the full browser suite", 0)
	code, out = g.claim("web", "QA Engineer", 0)
	require.Equal(t, 200, code, "the claim is never refused for it: %v", out)
	assert.EqualValues(t, tk.ID, out["id"])
	g.bh.WaitBackground()
	assert.Equal(t, []slowSwitch{{"c1", "claude-haiku-5-5"}}, g.switched(), "its next task starts on the cheaper model")
	q = g.show("Daily")
	assert.Equal(t, [][3]string{{"QA Engineer", "slowed", "Its next task starts on the cheaper model"}, {"Frontend Dev", "slowed_next", "Nothing yet: its running task finishes first"}}, heldRows(q))
	slowed := recordKinds(q, "slowed")
	require.Len(t, slowed, 1)
	assert.Equal(t, "claude-opus-5-5", slowed[0]["what"], "the record keeps the model it ran before, to go back to")
	assert.Equal(t, "claude-haiku-5-5", slowed[0]["model"])

	g.sh.SlowCheck(ctx, "web", "QA Engineer")
	assert.Len(t, g.switched(), 1, "once per period")
	g.sh.SlowCheck(ctx, "web", "Frontend Dev")
	g.sh.SlowCheck(ctx, "web", "Research Scout")
	assert.Equal(t, []slowSwitch{{"c1", "claude-haiku-5-5"}, {"x1", "gpt-5-mini"}}, g.switched(), "a Codex agent gets its own kind's cheaper model; a Gemini agent is not switched")
	g.setModel("x1", "gpt-5.1") // the Operator picks another model for Frontend Dev meanwhile

	g.now = g.now.Add(24 * time.Hour) // the next day: the budget is empty again
	assert.Equal(t, "running", budgetMeter(t, g.show("Daily"), "Web app team")["stage"])
	assert.Empty(t, heldRows(g.show("Daily")))
	g.sh.SlowCheck(ctx, "web", "QA Engineer")
	g.sh.SlowCheck(ctx, "web", "Frontend Dev")
	assert.Equal(t, []slowSwitch{{"c1", "claude-haiku-5-5"}, {"x1", "gpt-5-mini"}, {"c1", "claude-opus-5-5"}}, g.switched(),
		"it goes back to the model it ran; one whose model someone changed since is left as it is")
	restored := recordKinds(g.show("Daily"), "restored")
	require.Len(t, restored, 2)
	g.sh.SlowCheck(ctx, "web", "QA Engineer")
	assert.Len(t, g.switched(), 3, "it goes back once")
}

func TestANewPeriodThatStillSlowsAnAgentKeepsItsOwnModelToGoBackTo(t *testing.T) {
	g := newSlowRig(t)
	ctx := context.Background()
	code, out := g.do("operator", "PUT", "/api/spend-queues/Daily", slowQueue())
	require.Equal(t, 201, code, "%v", out)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 600000, 320000, 0, "2026-12-09T10:00:00Z")}
	g.sh.SlowCheck(ctx, "web", "QA Engineer")
	g.now = g.now.Add(24 * time.Hour)
	g.usage = append(g.usage, budgetUse("web", "QA Engineer", "claude", 600000, 320000, 0, "2026-12-10T10:00:00Z"))
	g.sh.SlowCheck(ctx, "web", "QA Engineer")
	assert.Equal(t, []slowSwitch{{"c1", "claude-haiku-5-5"}}, g.switched(), "no going back and forth while each day slows it")
	g.now = g.now.Add(24 * time.Hour)
	g.sh.SlowCheck(ctx, "web", "QA Engineer")
	assert.Equal(t, []slowSwitch{{"c1", "claude-haiku-5-5"}, {"c1", "claude-opus-5-5"}}, g.switched(), "then back to its own model, not the cheaper one it ran yesterday")
}

func TestAnOrchestratorsQueueThatSlowsWaitsForApprovalAndAModelMustFitItsKind(t *testing.T) {
	g := newSlowRig(t)
	ctx := context.Background()
	code, out := g.do("token:Orchestrator", "PUT", "/api/spend-queues/Daily", slowQueue())
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, true, out["queue"].(map[string]any)["pending"], "a switch of model waits for the Operator (open question 5)")
	assert.Contains(t, out["understood"], "The slowed and waiting stages start when the Operator approves this queue in Needs you")
	asks := g.spendAsks("web")
	require.Len(t, asks, 1)
	var text string
	for id := range asks {
		text = spendMessageText(t, g.bs, "web", id)
	}
	assert.Contains(t, text, "Approve lets it switch agents to a cheaper model and hold new work as its budgets fill. Deny keeps its notices and takes out its slowed, waiting and asked stages.")

	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 600000, 320000, 0, "2026-12-09T10:00:00Z")}
	q := g.show("Daily")
	assert.Equal(t, "told", budgetMeter(t, q, "Web app team")["stage"], "not approved: it tells and nothing more")
	assert.Equal(t, "slowed", budgetMeter(t, q, "Web app team")["next"].(map[string]any)["key"])
	assert.Empty(t, heldRows(q))
	g.sh.SlowCheck(ctx, "web", "QA Engineer")
	assert.Empty(t, g.switched(), "nobody is switched before the Operator approves")

	bad := slowQueue()
	bad["stages"].([]any)[2].(map[string]any)["model"] = map[string]any{"claude": "o3"}
	code, out = g.do("operator", "PUT", "/api/spend-queues/Other", bad)
	assert.Equal(t, 400, code, "%v", out)
	assert.True(t, strings.Contains(out["error"].(string), "slowed's model for claude"), "%v", out)
}

// SpendSwitchModel is the budget's switch: a Claude agent that is awake gets the Operator's checked live switch, another kind (or one asleep) the model stored for its next start, and "" its
// program's own default.
func TestTheBudgetsSwitchIsLiveForAnAwakeClaudeAgentAndStoredForAnyOther(t *testing.T) {
	ctx := context.Background()
	rig := newSwitchRig(t, "claude")
	live, err := rig.h.SpendSwitchModel(ctx, rig.sid, "claude-haiku-5-5")
	require.NoError(t, err)
	assert.True(t, live, "an awake Claude agent is switched in its running session")
	sw := rig.h.modelSwitches.get(rig.sid)
	require.NotNil(t, sw, "with the Operator's own checked switch")
	assert.Equal(t, "claude-haiku-5-5", *sw.Model)
	_, err = rig.h.SpendSwitchModel(ctx, rig.sid, "o3")
	assert.Error(t, err, "a model of another kind of agent is refused")

	codex := newSwitchRig(t, "codex")
	live, err = codex.h.SpendSwitchModel(ctx, codex.sid, "gpt-5-mini")
	require.NoError(t, err)
	assert.False(t, live)
	ls, err := codex.ss.GetLiveSession(ctx, codex.sid)
	require.NoError(t, err)
	assert.Equal(t, "gpt-5-mini", *ls.Model, "another kind gets the model at its next start")
	assert.Nil(t, codex.h.modelSwitches.get(codex.sid), "nothing is typed into it")
	_, err = codex.h.SpendSwitchModel(ctx, codex.sid, "")
	require.NoError(t, err)
	ls, _ = codex.ss.GetLiveSession(ctx, codex.sid)
	assert.Nil(t, ls.Model, "back to its program's own default")
}
