package routes

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/limitwaits"
	"github.com/subgentic/coral/internal/store"
)

// Spend queues, slice 9 (task #24844): budgets and their meters, read from the token store; the one action is a notice to the Orchestrators at the told share, once per budget and period.

type budgetRig struct {
	*resRig
	sh    *SpendQueuesHandler
	usage []store.AgentUsageSummary
	since []string
	now   time.Time
}

func newBudgetRig(t *testing.T) *budgetRig {
	g := &budgetRig{resRig: newResRig(t), now: time.Date(2026, 12, 9, 15, 0, 0, 0, time.UTC)} // a Wednesday
	strp := func(s string) *string { return &s }
	g.sh = &SpendQueuesHandler{B: g.bs, Loc: time.UTC, Now: func() time.Time { return g.now },
		Usage: func(_ context.Context, since string) ([]store.AgentUsageSummary, error) {
			g.since = append(g.since, since)
			out := []store.AgentUsageSummary{}
			for _, u := range g.usage {
				if u.LastSeen >= since { // the fake's rule: a row belongs to every period that started before it
					out = append(out, u)
				}
			}
			return out, nil
		},
		Live: func(context.Context) ([]store.LiveSession, error) {
			return []store.LiveSession{{SessionID: "g1", AgentType: "gemini", AgentName: "scout", DisplayName: strp("Research Scout"), BoardName: strp("web")},
				{SessionID: "c1", AgentType: "claude", AgentName: "qa", DisplayName: strp("QA Engineer"), BoardName: strp("web")}}, nil
		},
		Waits: func() ([]limitwaits.Wait, error) {
			return []limitwaits.Wait{{Agent: "Docs Writer", Team: "docs", Vendor: "claude", StartedAt: g.now.Add(-65 * time.Minute), ResetAt: g.now.Add(2 * time.Hour)},
				{Agent: "Elsewhere", Team: "other", Vendor: "codex", StartedAt: g.now.Add(-time.Minute)}}, nil
		},
		Taken: func(_ context.Context, name string) string {
			if name == "mac-heavy" {
				return "resources"
			}
			return ""
		},
	}
	r := g.r.(chi.Router)
	r.Get("/api/spend-queues", g.sh.List)
	r.Get("/api/spend-queues/{name}", g.sh.Show)
	r.Put("/api/spend-queues/{name}", g.sh.Put)
	r.Delete("/api/spend-queues/{name}", g.sh.Delete)
	qh := &QueuesHandler{R: g.h, B: g.bs, Spend: g.sh}
	r.Get("/api/queues", qh.List)
	r.Get("/api/queues/{name}", qh.Show)
	return g
}

func budgetUse(board, agent, typ string, in, out int64, usd float64, at string) store.AgentUsageSummary {
	return store.AgentUsageSummary{SessionID: board + "-" + agent + "-" + at, AgentName: agent, AgentType: typ, BoardName: &board, InputTokens: in, OutputTokens: out, CostUSD: usd, LastSeen: at}
}

var budgetDaily = map[string]any{"type": "spend", "description": "Model tokens per day.",
	"limits": map[string]any{"budgets": []any{
		map[string]any{"name": "Everything", "scope": "all", "per": "day", "amount": 8000000, "unit": "tokens"},
		map[string]any{"name": "Web app team", "scope": map[string]any{"team": "web"}, "per": "day", "amount": 3000000},
		map[string]any{"name": "QA Engineer", "scope": map[string]any{"agent": "QA Engineer", "team": "web"}, "per": "week", "amount": 1000000},
		map[string]any{"name": "Paid", "scope": "all", "per": "month", "amount": 50, "unit": "usd"},
	}},
	"stages": []any{map[string]any{"key": "running"}, map[string]any{"key": "told", "at": 80, "do": "tell_orchestrator"}}}

func budgetMeter(t *testing.T, q map[string]any, name string) map[string]any {
	t.Helper()
	for _, m := range q["meters"].([]any) {
		if mm := m.(map[string]any); mm["name"] == name {
			return mm
		}
	}
	t.Fatalf("no meter %s in %v", name, q["meters"])
	return nil
}

func TestEachBudgetIsMeteredOverItsOwnPeriodAndScope(t *testing.T) {
	g := newBudgetRig(t)
	g.subscribe("web", "Orchestrator", "Orchestrator", true)
	g.usage = []store.AgentUsageSummary{
		budgetUse("web", "QA Engineer", "claude", 600000, 400000, 3, "2026-12-09T14:00:00Z"),   // today: 1.0M
		budgetUse("web", "Frontend Dev", "claude", 1500000, 400000, 9, "2026-12-09T10:00:00Z"), // today: 1.9M
		budgetUse("docs", "Docs Writer", "codex", 2000000, 1300000, 0, "2026-12-09T09:00:00Z"), // today, another team: 3.3M
		budgetUse("web", "QA Engineer", "claude", 300000, 0, 1, "2026-12-07T12:00:00Z"),        // Monday: this week, not today
		budgetUse("web", "Research Scout", "gemini", 9000000, 0, 0, "2026-12-09T11:00:00Z"),    // reports no usage: never counted
	}
	code, out := g.do("operator", "PUT", "/api/spend-queues/Daily%20budgets", budgetDaily)
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, true, out["created"])
	assert.Contains(t, out["understood"], "8M tokens per day for everything; 3M tokens per day for team web; 1M tokens per week for QA Engineer of web; $50.00 usd per month for everything. At 80% the Orchestrators are told once per period. Nothing is held, switched or asked.")

	g.since = nil // the PUT's answer read the meters too
	code, q := g.do("token:Orchestrator", "GET", "/api/spend-queues/Daily%20budgets", nil)
	require.Equal(t, 403, code, "an Orchestrator may not read a queue whose budgets reach beyond its own team: %v", q)
	assert.Equal(t, "own_team_only", q["code"])
	code, q = g.do("operator", "GET", "/api/spend-queues/Daily%20budgets", nil)
	require.Equal(t, 200, code, "the Operator reads every budget: %v", q)
	all := budgetMeter(t, q, "Everything")
	assert.EqualValues(t, 6200000, all["used"], "everything today: 1.0M + 1.9M + 3.3M, not Monday's, not Gemini's")
	assert.EqualValues(t, 77, all["share"])
	assert.Equal(t, "running", all["stage"])
	assert.Equal(t, map[string]any{"key": "told", "at": float64(80), "do": "tell_orchestrator"}, all["next"], "the next threshold is said")
	assert.Equal(t, []any{"docs", "web"}, all["boards"], "everything covers each team that used tokens today")
	assert.Equal(t, map[string]any{"key": "2026-12-09", "start": "2026-12-09T00:00:00Z", "resets_at": "2026-12-10T00:00:00Z", "word": "today"}, all["period"])

	web := budgetMeter(t, q, "Web app team")
	assert.EqualValues(t, 2900000, web["used"])
	assert.EqualValues(t, 96, web["share"])
	assert.Equal(t, "told", web["stage"])
	assert.Nil(t, web["next"], "past the last threshold nothing is ahead")
	assert.Equal(t, "team", web["scope_kind"])

	qa := budgetMeter(t, q, "QA Engineer")
	assert.EqualValues(t, 1300000, qa["used"], "the week from Monday: today's 1.0M and Monday's 0.3M")
	assert.EqualValues(t, 130, qa["share"], "a budget can be passed: the real number is shown")
	assert.Equal(t, "week-2026-12-07", qa["period"].(map[string]any)["key"])
	assert.Equal(t, "agent", qa["scope_kind"])

	paid := budgetMeter(t, q, "Paid")
	assert.EqualValues(t, 13, paid["used"], "a dollar budget sums the cost the programs report")
	assert.Equal(t, "2026-12", paid["period"].(map[string]any)["key"])
	assert.Len(t, g.since, 3, "one read per period start (day, week, month), not one per budget: %v", g.since)

	held := q["held"].([]any)
	require.Len(t, held, 2, "a budget for everything covers every provider wait: %v", held)
	h := held[0].(map[string]any)
	assert.Equal(t, "Docs Writer", h["who"])
	assert.Equal(t, "provider_limit", h["state"])
	assert.Equal(t, "2026-12-09T17:00:00Z", h["reset_at"])
	assert.Equal(t, []any{map[string]any{"who": "Research Scout", "team": "web", "type": "gemini"}}, q["not_counted"], "an agent whose program reports no usage is named, never a zero")
}

func TestTheOrchestratorsAreToldOncePerBudgetAndPeriod(t *testing.T) {
	g := newBudgetRig(t)
	g.subscribe("web", "Orchestrator", "Orchestrator", true)
	g.subscribe("web", "QA Engineer", "QA", false)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 2000000, 500000, 0, "2026-12-09T14:00:00Z")}
	body := map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "Web app team", "scope": map[string]any{"team": "web"}, "amount": 3000000}}}}
	code, out := g.do("token:Orchestrator", "PUT", "/api/spend-queues/Web%20budget", body)
	require.Equal(t, 201, code, "an Orchestrator makes a budget for its own team: %v", out)

	assert.Equal(t, 1, g.sh.Tell(t.Context()), "83% is past the default 80%%: one notice")
	assert.Equal(t, 0, g.sh.Tell(t.Context()), "never a second time in the same day")
	msgs, err := g.bs.ListMessages(t.Context(), "web", 50, 0, 0)
	require.NoError(t, err)
	var notes []string
	for _, m := range msgs {
		if m.SubscriberID == "Coral Spend" {
			notes = append(notes, m.Content)
		}
	}
	require.Len(t, notes, 1, "%v", notes)
	assert.Equal(t, `@Orchestrator [Coral spend] The budget "Web app team" (Web budget) is at 83% today: 2.5M of 3M tokens. Nothing is held: this is a notice, once today.`, notes[0])

	_, q := g.do("operator", "GET", "/api/spend-queues/Web%20budget", nil)
	assert.Equal(t, []any{"web"}, budgetMeter(t, q, "Web app team")["told"])
	assert.Equal(t, []any{}, q["held"], "a web budget holds no other team's provider waits")
	recs := q["records"].([]any)
	require.Len(t, recs, 1)
	assert.Equal(t, "told", recs[0].(map[string]any)["kind"])

	g.now = g.now.Add(24 * time.Hour) // the next day: the budget is empty again
	assert.Equal(t, 0, g.sh.Tell(t.Context()), "a new day with no use yet tells no one")
	g.usage = append(g.usage, budgetUse("web", "QA Engineer", "claude", 2600000, 0, 0, "2026-12-10T09:00:00Z"))
	assert.Equal(t, 1, g.sh.Tell(t.Context()), "the next period is told again")
}

func TestNoBudgetMeansNothingIsReadOrTold(t *testing.T) {
	g := newBudgetRig(t)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 9e9, 0, 0, "2026-12-09T14:00:00Z")}
	assert.Equal(t, 0, g.sh.Tell(t.Context()))
	assert.Empty(t, g.since, "with no budget the token store is not even read")
	code, out := g.do("operator", "GET", "/api/spend-queues", nil)
	require.Equal(t, 200, code)
	assert.Equal(t, []any{}, out["queues"])
}

func TestWhoMayMakeAndRemoveASpendQueueAndWhatIsRefused(t *testing.T) {
	g := newBudgetRig(t)
	g.subscribe("web", "Orchestrator", "Orchestrator", true)
	g.subscribe("web", "Plain Dev", "Developer", false)
	team := func(team string) map[string]any {
		return map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "B", "scope": map[string]any{"team": team}, "amount": 10}}}}
	}
	code, out := g.do("token:Plain Dev", "PUT", "/api/spend-queues/Q", team("web"))
	assert.Equal(t, 403, code)
	assert.Equal(t, "manager_only", out["code"])
	code, out = g.do("token:Orchestrator", "PUT", "/api/spend-queues/Q", team("docs"))
	assert.Equal(t, 403, code, "another team's budget is the Operator's")
	assert.Equal(t, "own_team_only", out["code"])
	code, _ = g.do("token:Orchestrator", "PUT", "/api/spend-queues/Q", map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "B", "scope": "all", "amount": 10}}}})
	assert.Equal(t, 403, code, "a budget for everything is the Operator's")
	code, _ = g.do("operator", "PUT", "/api/spend-queues/Q", team("docs"))
	assert.Equal(t, 201, code)
	code, _ = g.do("token:Orchestrator", "DELETE", "/api/spend-queues/Q", nil)
	assert.Equal(t, 403, code, "an Orchestrator removes only its own team's")
	code, _ = g.do("operator", "PUT", "/api/spend-queues/Q", team("web"))
	assert.Equal(t, 200, code, "a second PUT replaces")

	for _, c := range []struct {
		body map[string]any
		want string
	}{
		{map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "B", "scope": "all", "amount": 10}}}, "stages": []any{map[string]any{"key": "slowed", "at": 90, "do": "cheaper_model"}}}, "slowed needs model"}, // cheaper_model came with slice 12 (task #24847)
		{map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "B", "scope": "all", "amount": 10, "colour": "red"}}}}, `unknown field "colour"`},
		{map[string]any{"type": "resources", "limits": map[string]any{}}, "has its own"},
		{map[string]any{"name": "Other", "limits": map[string]any{}}, "the address names"},
		{map[string]any{"limits": map[string]any{"budgets": []any{}}}, "at least one budget"},
	} {
		code, out := g.do("operator", "PUT", "/api/spend-queues/R", c.body)
		assert.Equal(t, 400, code, "%v", c.body)
		assert.Contains(t, out["error"], c.want)
	}
	code, out = g.do("operator", "PUT", "/api/spend-queues/mac-heavy", team("web"))
	assert.Equal(t, 409, code, "names are unique across types")
	assert.Contains(t, out["error"], "a resources queue is already named mac-heavy")

	code, _ = g.do("token:Orchestrator", "DELETE", "/api/spend-queues/Q", nil)
	assert.Equal(t, 200, code, "now its own team's: it may")
	code, _ = g.do("operator", "DELETE", "/api/spend-queues/Q", nil)
	assert.Equal(t, 404, code)
}

func TestTheSharedQueuesReadIncludesSpendQueues(t *testing.T) {
	g := newBudgetRig(t)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 2500000, 0, 0, "2026-12-09T14:00:00Z")}
	code, _ := g.do("operator", "PUT", "/api/spend-queues/Daily%20budgets", budgetDaily)
	require.Equal(t, 201, code)
	code, out := g.do("operator", "GET", "/api/queues?type=spend", nil)
	require.Equal(t, 200, code, "%v", out)
	list := out["queues"].([]any)
	require.Len(t, list, 1)
	q := list[0].(map[string]any)
	for _, k := range []string{"name", "type", "teams", "movers", "words", "limits", "stages", "done", "counts", "source"} {
		assert.Contains(t, q, k, "a spend queue has the same top level")
	}
	assert.Equal(t, "spend", q["type"])
	assert.Equal(t, "/api/spend-queues/Daily%20budgets", q["source"])
	assert.Equal(t, map[string]any{"reset": "period"}, q["done"])
	assert.Equal(t, []any{map[string]any{"key": "running", "word": "Running"}, map[string]any{"key": "told", "word": "Told"}}, q["stages"])
	assert.Equal(t, map[string]any{"running": float64(2), "told": float64(2), "provider_limit": float64(2)}, q["counts"], "web at 83%% and QA at 250%% are told; both waits are in the scope of everything")
	assert.Len(t, q["limits"].(map[string]any)["budgets"], 4)

	code, one := g.do("operator", "GET", "/api/queues/Daily%20budgets", nil)
	require.Equal(t, 200, code)
	items := one["items"].([]any)
	require.Len(t, items, 2, "the held agents are the items: %v", items)
	assert.Equal(t, "provider_limit", items[0].(map[string]any)["stage"])

	code, out = g.do("operator", "GET", "/api/queues?type=nothing", nil)
	assert.Equal(t, 400, code)
	assert.True(t, strings.Contains(out["error"].(string), "spend"))
}

// A budget's and a queue's names are written by a person or an agent: the notice quotes them defused, so a name like "@QA Engineer" tags no one; only the Orchestrators the notice is for are tagged (#9265).
func TestTheSpendNoticeTagsOnlyTheOrchestrators(t *testing.T) {
	g := newBudgetRig(t)
	g.subscribe("web", "Orchestrator", "Orchestrator", true)
	g.subscribe("web", "QA Engineer", "QA", false)
	g.usage = []store.AgentUsageSummary{budgetUse("web", "QA Engineer", "claude", 2000000, 500000, 0, "2026-12-09T14:00:00Z")}
	body := map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "@QA Engineer look", "scope": map[string]any{"team": "web"}, "amount": 3000000}}}}
	code, out := g.do("operator", "PUT", "/api/spend-queues/QA%20Engineer:%20stop", body)
	require.Equal(t, 201, code, "%v", out)
	require.Equal(t, 1, g.sh.Tell(t.Context()))
	msgs, err := g.bs.ListMessages(t.Context(), "web", 50, 0, 0)
	require.NoError(t, err)
	var note string
	for _, m := range msgs {
		if m.SubscriberID == "Coral Spend" {
			note = m.Content
		}
	}
	require.NotEmpty(t, note)
	assert.True(t, strings.HasPrefix(note, "@Orchestrator [Coral spend]"), "the Orchestrator is tagged: %q", note)
	assert.NotContains(t, note, "@QA Engineer", "the budget's name is quoted defused")
	assert.NotContains(t, note, "(QA Engineer:", "the queue's name is quoted defused")
}

// A PUT over a queue that exists is held to the same rule as Delete: an Orchestrator may replace only a queue whose every stored budget is its own team's, so it cannot take over the Operator's or
// another team's budgets by naming them (Security MUST on task #24844).
func TestAnOrchestratorCannotOverwriteAQueueBeyondItsTeam(t *testing.T) {
	g := newBudgetRig(t)
	g.subscribe("web", "Orchestrator", "Orchestrator", true)
	ctx := context.Background()
	all := map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "Everything", "scope": "all", "amount": 8e6}}}}
	docs := map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "Docs", "scope": map[string]any{"team": "docs"}, "amount": 1e6}}}}
	web := map[string]any{"limits": map[string]any{"budgets": []any{map[string]any{"name": "Mine", "scope": map[string]any{"team": "web"}, "amount": 1}}}}
	for name, body := range map[string]map[string]any{"Operator": all, "Docs": docs} {
		code, out := g.do("operator", "PUT", "/api/spend-queues/"+name, body)
		require.Equal(t, 201, code, "%v", out)
		before, err := g.bs.GetSpendQueue(ctx, name)
		require.NoError(t, err)
		_, err = g.bs.RecordSpendTold(ctx, name, before.Budgets[0].Name, "2026-12-09", "web", 7e6)
		require.NoError(t, err)

		code, out = g.do("token:Orchestrator", "PUT", "/api/spend-queues/"+name, web)
		assert.Equal(t, 403, code, "%s: an Orchestrator's own-team body may not replace a queue it does not own: %v", name, out)
		assert.Equal(t, "own_team_only", out["code"], name)

		after, err := g.bs.GetSpendQueue(ctx, name)
		require.NoError(t, err)
		require.NotNil(t, after, name)
		assert.Equal(t, before.Budgets, after.Budgets, "%s: the budgets are unchanged", name)
		assert.Equal(t, before.CreatedBy, after.CreatedBy, name)
		assert.Equal(t, before.UpdatedAt, after.UpdatedAt, name)
		again, err := g.bs.RecordSpendTold(ctx, name, before.Budgets[0].Name, "2026-12-09", "web", 7e6)
		require.NoError(t, err)
		assert.False(t, again, "%s: the told record is still there", name)
	}
	code, out := g.do("token:Orchestrator", "PUT", "/api/spend-queues/Mine", web)
	require.Equal(t, 201, code, "%v", out)
	code, out = g.do("token:Orchestrator", "PUT", "/api/spend-queues/Mine", web)
	assert.Equal(t, 200, code, "its own team's queue it may replace: %v", out)
}
