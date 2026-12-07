package routes

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Spend queues, slice 11 (task #24846, queues spec section 4.2): paid calls, recorded by the agent (coral-board queues spend) or priced by a budget's match.

// paidQueue is the spec's Paid APIs queue: dollars per day for the web team and for QA Engineer, dollars per month for everything, and a token budget no paid dollar counts in.
func paidQueue(match []any) map[string]any {
	web := map[string]any{"name": "Web app team", "scope": map[string]any{"team": "web"}, "per": "day", "amount": 20, "unit": "usd"}
	if match != nil {
		web["match"] = match
	}
	return map[string]any{"description": "Paid API calls.",
		"limits": map[string]any{"budgets": []any{web,
			map[string]any{"name": "QA Engineer", "scope": map[string]any{"agent": "QA Engineer", "team": "web"}, "per": "day", "amount": 5, "unit": "usd"},
			map[string]any{"name": "Everything", "scope": "all", "per": "month", "amount": 100, "unit": "usd"},
			map[string]any{"name": "Tokens", "scope": "all", "per": "day", "amount": 1000000, "unit": "tokens"}}},
		"stages": []any{map[string]any{"key": "running"}, map[string]any{"key": "told", "at": 80}, map[string]any{"key": "waiting", "at": 100, "do": "hold_new_work"}}}
}

// newPaidRig is slice 10's rig with the paid-call route mounted as the server mounts it.
func newPaidRig(t *testing.T) *spendHoldRig {
	g := newSpendHoldRig(t)
	g.r.(chi.Router).Post("/api/spend-queues/{name}/spend", g.sh.RecordPaid)
	return g
}

func paidBudgets(out map[string]any) []string {
	var names []string
	for _, b := range out["budgets"].([]any) {
		names = append(names, b.(map[string]any)["budget"].(string))
	}
	return names
}

func TestAnAgentRecordsAPaidCallAndItCountsInTheBudgetsThatCoverIt(t *testing.T) {
	g := newPaidRig(t)
	code, out := g.do("operator", "PUT", "/api/spend-queues/Paid%20APIs", paidQueue(nil))
	require.Equal(t, 201, code, "%v", out)
	spend := func(as string, body map[string]any) (int, map[string]any) {
		return g.do(as, "POST", "/api/spend-queues/Paid%20APIs/spend", body)
	}

	code, out = spend("token:QA Engineer", map[string]any{"amount": 0.40, "unit": "usd", "what": "image API"})
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, []string{"Web app team", "QA Engineer", "Everything"}, paidBudgets(out), "its team's, its own and everything's dollars; never a token budget")
	assert.Equal(t, false, out["used_up"])
	q := g.show("Paid APIs")
	assert.InDelta(t, 0.40, budgetMeter(t, q, "Web app team")["used"], 1e-9, "the meter counts it")
	assert.InDelta(t, 0.40, budgetMeter(t, q, "Web app team")["paid"], 1e-9, "and says it was paid calls")
	assert.Zero(t, budgetMeter(t, q, "Tokens")["used"])

	code, out = spend("token:Docs Writer", map[string]any{"amount": 1, "unit": "usd", "what": "search API"})
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, []string{"Everything"}, paidBudgets(out), "another team's agent: only the budget of everything")
	code, out = spend("operator", map[string]any{"amount": 2, "what": "a test call"})
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, []string{"Everything"}, paidBudgets(out), "the Operator has no team; usd is the unit when none is named")

	// the call is the token's agent's: a name the body claims is never used
	code, out = spend("token:Docs Writer", map[string]any{"amount": 1, "unit": "usd", "what": "x", "subscriber_id": "QA Engineer"})
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, []string{"Everything"}, paidBudgets(out))
	code, _ = spend("token:Docs Writer", map[string]any{"amount": 1, "unit": "usd", "what": "x", "agent": "QA Engineer"})
	assert.Equal(t, 400, code, "an unknown field is refused")
	code, out = spend("", map[string]any{"amount": 1, "what": "x"})
	assert.Equal(t, 403, code, "nobody verified records nothing")
	assert.Equal(t, "agent_only", out["code"])

	for _, bad := range []map[string]any{{"amount": 0, "what": "x"}, {"amount": -1, "what": "x"}, {"amount": 1, "what": ""}, {"amount": 1, "what": strings.Repeat("w", 121)},
		{"amount": 1, "unit": "eur", "what": "x"}} {
		code, out = spend("token:QA Engineer", bad)
		assert.Equal(t, 400, code, "%v: %v", bad, out)
	}
	code, out = g.do("token:QA Engineer", "POST", "/api/spend-queues/Nope/spend", map[string]any{"amount": 1, "what": "x"})
	assert.Equal(t, 404, code, "%v", out)
	code, out = g.do("operator", "PUT", "/api/spend-queues/Web%20only", map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "Web", "scope": map[string]any{"team": "web"}, "amount": 3, "unit": "usd"}}}})
	require.Equal(t, 201, code, "%v", out)
	code, out = g.do("token:Docs Writer", "POST", "/api/spend-queues/Web%20only/spend", map[string]any{"amount": 1, "what": "x"})
	assert.Equal(t, 422, code, "no budget of the queue covers the caller: nothing is recorded")
	assert.Equal(t, "no_budget", out["code"])

	// a record that uses a budget up is kept (the call was made) and says so: the CLI exits 3
	code, out = spend("token:QA Engineer", map[string]any{"amount": 4.80, "unit": "usd", "what": "image API"})
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, true, out["used_up"], "QA Engineer's $5 is used up")
	// ask first: no room, nothing recorded
	before := budgetMeter(t, g.show("Paid APIs"), "Web app team")["used"]
	code, out = spend("token:QA Engineer", map[string]any{"amount": 0.10, "unit": "usd", "what": "image API", "ask": true})
	assert.Equal(t, 409, code, "%v", out)
	assert.Equal(t, "no_room", out["code"])
	assert.Equal(t, "QA Engineer", out["budget"])
	assert.Contains(t, out["error"], `"QA Engineer" (Paid APIs) has used $5.20 of $5.00 today, and this call is $0.10. Nothing was recorded. It starts again at midnight`)
	assert.Equal(t, before, budgetMeter(t, g.show("Paid APIs"), "Web app team")["used"], "nothing was counted")
	code, out = spend("token:Docs Writer", map[string]any{"amount": 0.10, "unit": "usd", "what": "search API", "ask": true})
	assert.Equal(t, 201, code, "another agent's budgets have room: it is recorded at once: %v", out)

	// the records name who paid, what for, and in which unit
	var paid []map[string]any
	for _, r := range g.show("Paid APIs")["records"].([]any) {
		if rr := r.(map[string]any); rr["kind"] == "paid" {
			paid = append(paid, rr)
		}
	}
	require.Len(t, paid, 6)
	assert.Equal(t, "Docs Writer", paid[0]["agent"])
	assert.Equal(t, "docs", paid[0]["board"])
	assert.Equal(t, "search API", paid[0]["what"])
	assert.Equal(t, "usd", paid[0]["unit"])
}

func TestAPricedCommandIsCountedBeforeItRunsAndHeldWhenItsBudgetIsUsedUp(t *testing.T) {
	g := newPaidRig(t)
	ctx := context.Background()
	code, out := g.do("operator", "PUT", "/api/spend-queues/Paid%20APIs", map[string]any{
		"limits": map[string]any{"budgets": []any{map[string]any{"name": "Images", "scope": map[string]any{"team": "web"}, "per": "day", "amount": 1, "unit": "usd",
			"match": []any{map[string]any{"words": "curl api.images.example", "amount": 0.4}}}}},
		"stages": []any{map[string]any{"key": "running"}, map[string]any{"key": "waiting", "at": 100, "do": "hold_new_work"}}})
	require.Equal(t, 201, code, "%v", out)
	assert.Contains(t, out["understood"], `A command with "curl api.images.example" counts an estimated $0.40 in Images before it runs, and waits when that budget is used up`)
	assert.True(t, g.sh.PaidActive(ctx))
	const call = "cd work && API_KEY=hunter2 curl -s api.images.example -d @req.json | jq ."

	for i := 0; i < 3; i++ {
		refuse, record := g.sh.PaidMatch(ctx, "web", "QA Engineer", call)
		require.Empty(t, refuse, "call %d: the budget has room", i)
		require.NotNil(t, record, "a priced command is counted")
		record()
	}
	refuse, record := g.sh.PaidMatch(ctx, "web", "QA Engineer", "curl -s api.other.example")
	assert.Empty(t, refuse)
	assert.Nil(t, record, "a command no budget prices is neither held nor counted")
	refuse, record = g.sh.PaidMatch(ctx, "docs", "Docs Writer", call)
	assert.Empty(t, refuse)
	assert.Nil(t, record, "an agent outside the budget's scope")

	q := g.show("Paid APIs")
	m := budgetMeter(t, q, "Images")
	assert.InDelta(t, 1.2, m["used"], 1e-9)
	assert.EqualValues(t, 120, m["share"])
	for _, r := range q["records"].([]any) {
		rr := r.(map[string]any)
		assert.Equal(t, "curl api.images.example", rr["what"], "a record names the matched words, never the command")
		assert.NotContains(t, rr["what"], "hunter2")
		assert.Equal(t, "match", rr["period"], "a priced call is marked: its amount is the Orchestrator's estimate, not a bill (task #24961)")
	}

	refuse, record = g.sh.PaidMatch(ctx, "web", "QA Engineer", call)
	assert.Nil(t, record)
	assert.Contains(t, refuse, `Coral did not run this command: this budget is used up, your place is kept: "Images" (Paid APIs) has used $1.20 of $1.00 today; it starts again at midnight.`)
	assert.Contains(t, refuse, `This command is a paid call: "curl api.images.example" counts an estimated $0.40 in it.`)
	assert.NotContains(t, refuse, "hunter2", "the command is never repeated")

	// any trouble lets the command run (the hook fails open)
	g.sh.Usage = func(context.Context, string) ([]store.AgentUsageSummary, error) {
		return nil, errors.New("the token store is away")
	}
	refuse, _ = g.sh.PaidMatch(ctx, "web", "QA Engineer", call)
	assert.Empty(t, refuse)
}

func TestAnOrchestratorsPricedQueueCountsButHoldsNothingUntilApproved(t *testing.T) {
	g := newPaidRig(t)
	ctx := context.Background()
	def := map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "Images", "scope": map[string]any{"team": "web"}, "amount": 0.5, "unit": "usd",
		"match": []any{map[string]any{"words": "curl api.images.example", "amount": 0.4}}}}},
		"stages": []any{map[string]any{"key": "running"}, map[string]any{"key": "waiting", "at": 100, "do": "hold_new_work"}}}
	code, out := g.do("token:Orchestrator", "PUT", "/api/spend-queues/Web%20images", def)
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, true, out["queue"].(map[string]any)["pending"])
	for i := 0; i < 3; i++ {
		refuse, record := g.sh.PaidMatch(ctx, "web", "QA Engineer", "curl api.images.example")
		assert.Empty(t, refuse, "a queue waiting for approval holds nothing")
		require.NotNil(t, record, "but counts")
		record()
	}
	assert.EqualValues(t, 240, budgetMeter(t, g.show("Web images"), "Images")["share"])
}

// Security's SHOULD on task #24845: an Orchestrator's queue that only asks the Operator waits for approval too, so no unapproved queue files questions in Needs you.
func TestAnOrchestratorsQueueThatOnlyAsksWaitsForApproval(t *testing.T) {
	g := newPaidRig(t)
	def := map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "Web", "scope": map[string]any{"team": "web"}, "amount": 1000}}},
		"stages": []any{map[string]any{"key": "running"}, map[string]any{"key": "asked", "at": 100, "do": "ask_operator"}}}
	code, out := g.do("token:Orchestrator", "PUT", "/api/spend-queues/Asks%20only", def)
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, true, out["queue"].(map[string]any)["pending"], "an Orchestrator's queue that asks waits for the Operator")
	asks := g.spendAsks("web")
	require.Len(t, asks, 1, "one approval question")
	for id := range asks {
		assert.Contains(t, spendMessageText(t, g.bs, "web", id), "Approve lets it ask you in Needs you as its budgets fill.")
	}
	code, out = g.do("operator", "PUT", "/api/spend-queues/Operators%20asks", def)
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, false, out["queue"].(map[string]any)["pending"], "the Operator's own is approved by being made")
}

// The shell hook at the pending-tool post, as the server wires it: a priced command is held before any slot is taken, and a counted one is recorded once it is let run.
func TestThePendingToolPostAsksTheSpendQueuesAboutAPricedCommand(t *testing.T) {
	g := newPaidRig(t)
	server, h, _, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	code, out := g.do("operator", "PUT", "/api/spend-queues/Paid%20APIs", map[string]any{
		"limits": map[string]any{"budgets": []any{map[string]any{"name": "Images", "scope": map[string]any{"team": "web"}, "amount": 0.5, "unit": "usd",
			"match": []any{map[string]any{"words": "curl api.images.example", "amount": 0.4}}}}},
		"stages": []any{map[string]any{"key": "running"}, map[string]any{"key": "waiting", "at": 100, "do": "hold_new_work"}}})
	require.Equal(t, 201, code, "%v", out)
	h.SetSpendMatch(g.sh.PaidActive, g.sh.PaidMatch)
	sid := "eeeeeeee-24846-a000-0000-000000000001"
	web, qa := "web", "QA Engineer"
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "qa", DisplayName: &qa, BoardName: &web, WorkingDir: "/w"}))
	tok := agentToken(t, h, sid, "claude-"+sid)
	post := func(id, command string) string {
		body, _ := json.Marshal(map[string]any{"session_id": sid, "tool_use_id": id, "tool_name": "Bash", "tool_input": map[string]any{"command": command}})
		req, _ := http.NewRequest("POST", server.URL+"/api/sessions/live/x/pending-tool", strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(store.SessionTokenHeader, tok)
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, http.StatusOK, resp.StatusCode)
		var o map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&o)
		r, _ := o["refuse"].(string)
		return r
	}
	assert.Empty(t, post("p1", "curl api.images.example"), "room: it runs")
	assert.Empty(t, post("p2", "curl api.images.example"), "the second passes the budget, which was not used up before it")
	assert.Contains(t, post("p3", "curl api.images.example"), "Coral did not run this command: this budget is used up", "the third is held")
	assert.Empty(t, post("p4", "ls"), "a command nothing prices")
	assert.InDelta(t, 0.8, budgetMeter(t, g.show("Paid APIs"), "Images")["used"], 1e-9, "two calls ran and were counted; the held one was not")
}

// Task #24961 (Security's SHOULD on slice 11): a report is the agent's own word, so one is never more than a quarter of the largest budget it counts in (task #24967: one report
// can no longer fill a budget and hold every team's new work), and one agent reports at most board.MaxPaidReportsPerDay in 24 hours. The Operator is not bounded: an agent's mistake is theirs to correct.
func TestAPaidReportIsBoundedInSizeAndInNumberPerAgentPerDay(t *testing.T) {
	g := newPaidRig(t)
	code, out := g.do("operator", "PUT", "/api/spend-queues/Paid%20APIs", paidQueue(nil))
	require.Equal(t, 201, code, "%v", out)
	spend := func(as string, body map[string]any) (int, map[string]any) {
		return g.do(as, "POST", "/api/spend-queues/Paid%20APIs/spend", body)
	}
	before := budgetMeter(t, g.show("Paid APIs"), "Everything")["used"]
	code, out = spend("token:Docs Writer", map[string]any{"amount": 1e9, "what": "a huge call"})
	assert.Equal(t, 422, code, "%v", out)
	assert.Equal(t, "too_large", out["code"])
	assert.Equal(t, `too large: a paid call of $1000000000.00 is more than one report may be: a quarter of the largest budget of "Paid APIs" it counts in ($100.00), so $25.00. Nothing was recorded. A call that big is the Operator's to record.`, out["error"])
	code, out = spend("token:QA Engineer", map[string]any{"amount": 100, "what": "image API"})
	assert.Equal(t, 422, code, "a report as large as a whole budget would fill it and hold the team's new work: %v", out)
	code, out = spend("token:QA Engineer", map[string]any{"amount": 25.01, "what": "image API"})
	assert.Equal(t, 422, code, "more than a quarter of the budget of everything, the largest it counts in: %v", out)
	assert.Equal(t, "too_large", out["code"])
	assert.Equal(t, before, budgetMeter(t, g.show("Paid APIs"), "Everything")["used"], "nothing was counted")
	code, out = spend("token:QA Engineer", map[string]any{"amount": 25, "what": "image API"})
	assert.Equal(t, 201, code, "a call of a quarter of the largest budget is recorded: %v", out)
	code, out = spend("operator", map[string]any{"amount": 500, "what": "the month's invoice"})
	assert.Equal(t, 201, code, "the Operator records any size: %v", out)

	for i := 1; i < board.MaxPaidReportsPerDay; i++ {
		code, out = spend("token:QA Engineer", map[string]any{"amount": 0.01, "what": "image API"})
		require.Equal(t, 201, code, "report %d: %v", i+1, out)
	}
	_, err := g.sh.B.RecordSpendPaid(context.Background(), "Paid APIs", "web", "QA Engineer", 0.04, "usd", "curl api.images.example", board.PaidMatched, g.now)
	require.NoError(t, err)
	code, out = spend("token:QA Engineer", map[string]any{"amount": 0.01, "what": "image API"})
	assert.Equal(t, 429, code, "one report over the day's most: %v", out)
	assert.Equal(t, "too_many", out["code"])
	assert.Equal(t, `too many: QA Engineer of web has reported 100 paid calls in the last 24 hours, the most Coral takes from one agent. Nothing was recorded. Report fewer, larger calls, or ask the Orchestrator to price the command with a budget's match.`, out["error"])
	code, out = spend("token:Docs Writer", map[string]any{"amount": 0.01, "what": "search API"})
	assert.Equal(t, 201, code, "another agent is not bounded by it: %v", out)
	code, out = spend("operator", map[string]any{"amount": 0.01, "what": "a test call"})
	assert.Equal(t, 201, code, "nor the Operator: %v", out)
	g.now = g.now.Add(24*time.Hour + time.Second)
	code, out = spend("token:QA Engineer", map[string]any{"amount": 0.01, "what": "image API"})
	assert.Equal(t, 201, code, "24 hours on, it reports again: %v", out)
}
