package board

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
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
		{`{"name":"Q","budgets":[{"name":"A","scope":"all","amount":1}],"stages":[{"key":"slowed","at":90,"do":"cheaper_model"}]}`, "comes in a later Coral"},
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
