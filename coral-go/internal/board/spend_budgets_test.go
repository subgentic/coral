package board

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
	"time"
)

func spendFrom(t *testing.T, doc string) SpendQueue {
	t.Helper()
	var q SpendQueue
	if err := json.Unmarshal([]byte(doc), &q); err != nil {
		t.Fatalf("unmarshal %s: %v", doc, err)
	}
	return q
}

// A spend queue is stored as one definition: made once, replaced in place, listed by name, removed with its records (task #24844).
func TestASpendQueueIsMadeReplacedListedAndRemoved(t *testing.T) {
	s, ctx := testStore(t), context.Background()
	q := spendFrom(t, `{"name":"Daily budgets","budgets":[
		{"name":"Everything","scope":"all","per":"day","amount":8000000,"unit":"tokens"},
		{"name":"Web app team","scope":{"team":"Web app"},"amount":3000000},
		{"name":"QA Engineer","scope":{"agent":"QA Engineer","team":"Web app"},"per":"week","amount":1000000}]}`)
	q.CreatedBy = "Orchestrator"
	got, created, err := s.PutSpendQueue(ctx, q)
	if err != nil || !created {
		t.Fatalf("make: created=%v err=%v", created, err)
	}
	if len(got.Budgets) != 3 || got.Budgets[1].Per != "day" || got.Budgets[1].Unit != "tokens" {
		t.Fatalf("a budget with no per or unit is per day in tokens: %+v", got.Budgets)
	}
	if k := []string{got.Budgets[0].Scope.Kind(), got.Budgets[1].Scope.Kind(), got.Budgets[2].Scope.Kind()}; strings.Join(k, ",") != "all,team,agent" {
		t.Fatalf("scopes: %v", k)
	}
	if got.TellAt() != SpendTellAt || len(got.Stages) != 2 || got.Stages[0].Key != "running" || got.Stages[1].Do != "tell_orchestrator" {
		t.Fatalf("no stages named means running, then told at 80%%: %+v", got.Stages)
	}
	if got.Reset != "period" || got.CreatedBy != "Orchestrator" {
		t.Fatalf("reset %q, by %q", got.Reset, got.CreatedBy)
	}
	b, _ := json.Marshal(got.Budgets[0].Scope)
	if string(b) != `"all"` {
		t.Fatalf(`scope all is written "all": %s`, b)
	}

	q2 := spendFrom(t, `{"name":"Daily budgets","budgets":[{"name":"Everything","scope":"all","amount":5}],"stages":[{"key":"told","at":50}]}`)
	again, created, err := s.PutSpendQueue(ctx, q2)
	if err != nil || created || again.ID != got.ID || len(again.Budgets) != 1 || again.TellAt() != 50 || again.Stages[0].Key != "running" {
		t.Fatalf("replace in place: created=%v err=%v %+v", created, err, again)
	}
	if again.CreatedBy != "Orchestrator" {
		t.Fatalf("a replace keeps who made it: %q", again.CreatedBy)
	}
	if _, _, err := s.PutSpendQueue(ctx, spendFrom(t, `{"name":"Another","budgets":[{"name":"A","scope":"all","amount":1}]}`)); err != nil {
		t.Fatal(err)
	}
	all, err := s.ListSpendQueues(ctx)
	if err != nil || len(all) != 2 || all[0].Name != "Another" {
		t.Fatalf("list by name: %v %+v", err, all)
	}
	if ok, err := s.RecordSpendTold(ctx, "Daily budgets", "Everything", "2026-12-07", "web", 6.5e6); !ok || err != nil {
		t.Fatalf("first told: %v %v", ok, err)
	}
	if ok, _ := s.DeleteSpendQueue(ctx, "Daily budgets"); !ok {
		t.Fatal("delete said there was none")
	}
	if recs, _ := s.SpendRecords(ctx, "Daily budgets", 10); len(recs) != 0 {
		t.Fatalf("the records go with their queue: %+v", recs)
	}
	if ok, _ := s.DeleteSpendQueue(ctx, "Daily budgets"); ok {
		t.Fatal("a second delete found it")
	}
}

// The notice at the told share is recorded once per budget, period and board: a second record of the same is refused, a new period or board is not (tell_orchestrator).
func TestTheToldRecordIsKeptOncePerBudgetPeriodAndBoard(t *testing.T) {
	s, ctx := testStore(t), context.Background()
	first, _ := s.RecordSpendTold(ctx, "Q", "B", "2026-12-07", "web", 1)
	second, _ := s.RecordSpendTold(ctx, "Q", "B", "2026-12-07", "web", 2)
	otherBoard, _ := s.RecordSpendTold(ctx, "Q", "B", "2026-12-07", "docs", 2)
	nextDay, _ := s.RecordSpendTold(ctx, "Q", "B", "2026-12-08", "web", 2)
	if !first || second || !otherBoard || !nextDay {
		t.Fatalf("first %v, same again %v, other board %v, next day %v", first, second, otherBoard, nextDay)
	}
	if err := s.ForgetSpendTold(ctx, "Q", "B", "2026-12-07", "web"); err != nil {
		t.Fatal(err)
	}
	if again, _ := s.RecordSpendTold(ctx, "Q", "B", "2026-12-07", "web", 3); !again {
		t.Fatal("a told mark taken back (its notice failed) can be made again")
	}
	recs, err := s.SpendRecords(ctx, "Q", 10)
	if err != nil || len(recs) != 3 || recs[0].Kind != "told" || recs[0].Amount != 3 {
		t.Fatalf("records newest first: %v %+v", err, recs)
	}
}

// What this slice does not do yet is refused by name, never stored as a promise; a malformed definition says what to fix (task #24844).
func TestASpendQueueRefusesWhatItCannotDoAndSaysWhy(t *testing.T) {
	s, ctx := testStore(t), context.Background()
	cases := []struct{ doc, want string }{
		{`{"name":"Q","budgets":[]}`, "at least one budget"},
		{`{"name":"","budgets":[{"name":"A","scope":"all","amount":1}]}`, "plain name"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":0}]}`, "above 0"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1,"per":"hour"}]}`, "day, week or month"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1,"unit":"eur"}]}`, "tokens or usd"},
		{`{"name":"Q","budgets":[{"name":"A","scope":{"agent":"QA"},"amount":1}]}`, "names its team too"},
		{`{"name":"Q","budgets":[{"name":"A","scope":{},"amount":1}]}`, `scope is "all"`},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1},{"name":"A","scope":"all","amount":2}]}`, "two budgets are named A"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"slowed","at":90,"do":"cheaper_model"}]}`, "slowed needs model"}, // slice 12 (task #24847) slows
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"slowed","at":90,"model":{"terminal":"x"}}]}`, `not "terminal"`},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"slowed","at":90,"model":{"claude":"haiku; rm -rf"}}]}`, "is a model name"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"waiting","at":100,"model":{"claude":"claude-haiku-5-5"}}]}`, "only slowed has a model"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"slowed","at":100,"model":{"claude":"claude-haiku-5-5"}},{"key":"waiting","at":100}]}`, "slowed (at 100) comes before waiting (at 100)"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"slowed","at":90,"do":"hold_new_work","model":{"claude":"claude-haiku-5-5"}}]}`, "slowed does cheaper_model"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"waiting","at":100,"do":"ask_operator"}]}`, "waiting does hold_new_work"}, // slice 10 (task #24845) does waiting and asked
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"told"}]}`, "1 to 100"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"told","at":80,"do":"cheaper_model"}]}`, "told does tell_orchestrator"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"told","at":80},{"key":"running"}]}`, "in the order"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"later"}]}`, "not one of"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"reset":"never"}`, "done.reset is period"},
	}
	for _, c := range cases {
		_, _, err := s.PutSpendQueue(ctx, spendFrom(t, c.doc))
		if err == nil || !errors.Is(err, ErrSpendInvalid) || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: want a refusal saying %q, got %v", c.doc, c.want, err)
		}
	}
	var bad SpendQueue
	if err := json.Unmarshal([]byte(`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"asked","at":100,"offer":["maybe"]}]}`), &bad); err == nil || !strings.Contains(err.Error(), `an offer is {add: AMOUNT} or "wait"`) {
		t.Errorf("an offer other than add or wait is refused as it is read: %v", err)
	}
	var sc SpendScope
	if err := json.Unmarshal([]byte(`{"team":"web","colour":"red"}`), &sc); err == nil || !strings.Contains(err.Error(), "colour") {
		t.Errorf("an unknown scope field is refused by name: %v", err)
	}
	if err := json.Unmarshal([]byte(`"everyone"`), &sc); err == nil {
		t.Error(`a scope word other than "all" is refused`)
	}
	if all, _ := s.ListSpendQueues(ctx); len(all) != 0 {
		t.Fatalf("nothing refused was stored: %+v", all)
	}
}

// Slice 11 (task #24846): a usd budget's match prices a command, and what a match may be is said by name.
func TestASpendMatchPricesACommandAndIsCheckedByName(t *testing.T) {
	s, ctx := testStore(t), context.Background()
	ok := `{"name":"Paid","budgets":[{"name":"Images","scope":{"team":"web"},"amount":20,"unit":"usd","match":[{"words":"curl  api.images.example","amount":0.04}]}]}`
	q, _, err := s.PutSpendQueue(ctx, spendFrom(t, ok))
	if err != nil {
		t.Fatal(err)
	}
	if got := q.Budgets[0].Match; len(got) != 1 || got[0].Words != "curl api.images.example" || got[0].Amount != 0.04 || !q.Matches() {
		t.Fatalf("the match is kept, its words in one spacing: %+v", got)
	}
	cases := []struct{ doc, want string }{
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1,"match":[{"words":"curl x","amount":1}]}]}`, "its budget's unit is usd"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1,"unit":"usd","match":[{"words":"curl 'x y'","amount":1}]}]}`, "1 to 8 plain words"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1,"unit":"usd","match":[{"words":"","amount":1}]}]}`, "1 to 8 plain words"},
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1,"unit":"usd","match":[{"words":"curl x","amount":0}]}]}`, "what one call costs"},
		{`{"name":"Q","budgets":[{"name":"A","scope":{"goal":3,"team":"web"},"amount":1,"unit":"usd","match":[{"words":"curl x","amount":1}]}]}`, "a goal's budget counts model tokens"},
	}
	for _, c := range cases {
		if _, _, err := s.PutSpendQueue(ctx, spendFrom(t, c.doc)); err == nil || !errors.Is(err, ErrSpendInvalid) || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: want a refusal saying %q, got %v", c.doc, c.want, err)
		}
	}
}

// A paid call is recorded with its team, agent and unit, read back by time; a spend_records table made by slices 9 and 10 gains the two columns at start (spec section 7: nothing breaks on upgrade).
func TestPaidCallsAreRecordedWithTheirAgentAndAnOlderTableGainsTheColumns(t *testing.T) {
	s, ctx := testStore(t), context.Background()
	if _, err := s.db.ExecContext(ctx, `DROP TABLE spend_records`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE spend_records (id INTEGER PRIMARY KEY AUTOINCREMENT, queue TEXT NOT NULL, budget TEXT NOT NULL, kind TEXT NOT NULL, period TEXT NOT NULL DEFAULT '',
		board TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, what TEXT NOT NULL DEFAULT '', at TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO spend_records (queue, budget, kind, period, board, amount, at) VALUES ('Q','B','told','2026-12-07','web',3,'2026-12-07T10:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if err := s.initSpendQueues(ctx); err != nil {
		t.Fatalf("an older table is upgraded: %v", err)
	}
	if err := s.initSpendQueues(ctx); err != nil {
		t.Fatalf("and the upgrade runs again without harm: %v", err)
	}
	at := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	if _, err := s.RecordSpendPaid(ctx, "Q", "web", "QA Engineer", 0.4, "usd", "image API", "", at); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RecordSpendPaid(ctx, "Q", "docs", "Docs Writer", 1, "usd", "search API", "", at.Add(-24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	paid, err := s.SpendPaidSums(ctx, "Q", "2026-12-07T00:00:00Z")
	if err != nil || len(paid) != 1 || paid[0] != (SpendPaidSum{Board: "web", Agent: "QA Engineer", Unit: "usd", Amount: 0.4}) {
		t.Fatalf("today's paid call only: %v %+v", err, paid)
	}
	recs, err := s.SpendRecords(ctx, "Q", 10)
	if err != nil || len(recs) != 3 || recs[2].Kind != "told" || recs[2].Agent != "" {
		t.Fatalf("the old record reads with the new columns empty: %v %+v", err, recs)
	}
}

// Task #24961 (Security's SHOULD on slice 11): the meter reads one sum per agent, never every call, and an agent's own reports are counted apart from the calls the hook priced.
func TestPaidCallsAreSummedPerAgentAndReportsCountedApartFromMatchedCalls(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	at := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	for i := 0; i < 250; i++ {
		if _, err := s.RecordSpendPaid(ctx, "Q", "web", "QA Engineer", 0.5, "usd", "image API", "", at.Add(time.Duration(i)*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	for _, r := range []struct {
		queue, team, agent, unit, period string
		amount                           float64
	}{{"Q", "web", "QA Engineer", "usd", PaidMatched, 0.04}, {"Q", "web", "QA Engineer", "tokens", "", 1000}, {"Q", "docs", "Docs Writer", "usd", "", 2}, {"R", "web", "QA Engineer", "usd", "", 1}} {
		if _, err := s.RecordSpendPaid(ctx, r.queue, r.team, r.agent, r.amount, r.unit, "x", r.period, at); err != nil {
			t.Fatal(err)
		}
	}
	sums, err := s.SpendPaidSums(ctx, "Q", "2026-12-07T00:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, r := range sums {
		got[r.Board+"/"+r.Agent+"/"+r.Unit] = r.Amount
	}
	want := map[string]float64{"web/QA Engineer/usd": 125.04, "web/QA Engineer/tokens": 1000, "docs/Docs Writer/usd": 2}
	if len(sums) != 3 || math.Abs(got["web/QA Engineer/usd"]-125.04) > 1e-9 || got["web/QA Engineer/tokens"] != want["web/QA Engineer/tokens"] || got["docs/Docs Writer/usd"] != 2 {
		t.Fatalf("one row per team, agent and unit, the other queue apart: %+v", sums)
	}
	n, err := s.SpendPaidReports(ctx, "web", "QA Engineer", "2026-12-07T00:00:00Z")
	if err != nil || n != 252 {
		t.Fatalf("the agent's own reports in every queue, not the matched call: %v %d", err, n)
	}
	if n, _ := s.SpendPaidReports(ctx, "web", "QA Engineer", at.Add(time.Hour).Format(time.RFC3339)); n != 0 {
		t.Fatalf("only reports since: %d", n)
	}
	var plan string
	if err := s.db.QueryRowContext(ctx, `EXPLAIN QUERY PLAN SELECT COUNT(*) FROM spend_records WHERE board = 'web' AND agent = 'a' AND kind = 'paid' AND period = '' AND at >= ''`).Scan(new(int), new(int), new(int), &plan); err != nil || !strings.Contains(plan, "idx_spend_records_paid_by") {
		t.Fatalf("the count reads its index: %v %q", err, plan)
	}
}

// Task #24847 (spec section 4.1, slice 12): a slowed stage names the cheaper model for each kind of agent; each switch, and each switch back, is kept once per agent, budget and period.
func TestASlowedStageNamesTheCheaperModelAndEachSwitchIsKeptOnce(t *testing.T) {
	s, ctx := testStore(t), context.Background()
	q, _, err := s.PutSpendQueue(ctx, spendFrom(t, `{"name":"Daily","budgets":[{"name":"Web","scope":{"team":"web"},"amount":3000000}],
		"stages":[{"key":"told","at":80},{"key":"slowed","at":90,"model":{"claude":"claude-haiku-5-5","codex":"gpt-5-mini"}},{"key":"waiting","at":100}]}`))
	if err != nil {
		t.Fatal(err)
	}
	st := q.Stage("slowed")
	if !q.Slows() || st == nil || st.Do != "cheaper_model" || st.At != 90 || st.Model["claude"] != "claude-haiku-5-5" || st.Model["codex"] != "gpt-5-mini" {
		t.Fatalf("the stage is kept with its models: %+v", q.Stages)
	}
	if again, _ := s.GetSpendQueue(ctx, "Daily"); again == nil || again.Stage("slowed").Model["claude"] != "claude-haiku-5-5" {
		t.Fatalf("and read back: %+v", again)
	}
	at := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	if ok, err := s.RecordSpendSlowed(ctx, "Daily", "Web", "2026-12-09", "web", "Frontend Dev", "claude-opus-5-5", "claude-haiku-5-5", at); err != nil || !ok {
		t.Fatalf("the first switch is kept: %v %v", ok, err)
	}
	if ok, _ := s.RecordSpendSlowed(ctx, "Daily", "Web", "2026-12-09", "web", "Frontend Dev", "claude-haiku-5-5", "claude-haiku-5-5", at); ok {
		t.Fatal("once per agent, budget and period")
	}
	if _, err := s.RecordSpendSlowed(ctx, "Daily", "Web", "2026-12-08", "web", "Frontend Dev", "claude-opus-5-5", "claude-haiku-5-5", at.Add(-24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RecordSpendSlowed(ctx, "Daily", "Web", "2026-12-09", "web", "Backend Dev", "claude-sonnet-5-5", "claude-haiku-5-5", at); err != nil {
		t.Fatal(err)
	}
	open, err := s.SpendSlowedOf(ctx, "web", "Frontend Dev")
	if err != nil || len(open) != 2 || open[0].Period != "2026-12-09" || open[0].What != "claude-opus-5-5" || open[0].Model != "claude-haiku-5-5" || open[0].Agent != "Frontend Dev" {
		t.Fatalf("the agent's switches not gone back yet, its own only: %v %+v", err, open)
	}
	if ok, err := s.RecordSpendRestored(ctx, open[1], "claude-opus-5-5", "claude-haiku-5-5", at); err != nil || !ok {
		t.Fatalf("the switch back is kept: %v %v", ok, err)
	}
	if ok, _ := s.RecordSpendRestored(ctx, open[1], "claude-opus-5-5", "claude-haiku-5-5", at); ok {
		t.Fatal("once")
	}
	if open, _ := s.SpendSlowedOf(ctx, "web", "Frontend Dev"); len(open) != 1 || open[0].Period != "2026-12-09" {
		t.Fatalf("a switch that went back is done: %+v", open)
	}
	recs, _ := s.SpendRecords(ctx, "Daily", 10)
	if len(recs) != 4 || recs[0].Kind != "restored" || recs[0].What != "claude-opus-5-5" || recs[0].Model != "claude-haiku-5-5" {
		t.Fatalf("the records say each switch: %+v", recs)
	}
}
