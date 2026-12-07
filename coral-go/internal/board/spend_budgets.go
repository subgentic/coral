package board

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Spend queues (queues spec section 4, slice 9, task #24844): a budget of model tokens (or US dollars) per day, week or month, for everything, one team or one agent, and what Coral does as it fills.
// None exists until someone makes one; with none, nothing is told, held, switched or asked (spec section 7). Two tables, nothing else:
//   - spend_budgets holds each queue's definition, one document per queue.
//   - spend_records holds what happened: in this slice only "told", the one notice to the Orchestrators per budget and period (tell_orchestrator), so it is never sent twice.
//
// Token use is read from the token store, never copied here. Who may make or change a queue is the handler's rule.

// SpendScope is who a budget counts: everything, one team, or one agent of one team.
type SpendScope struct {
	All   bool   `json:"-"`
	Team  string `json:"team,omitempty"`
	Agent string `json:"agent,omitempty"`
}

// MarshalJSON writes "all" for everything, else {team} or {agent, team}.
func (s SpendScope) MarshalJSON() ([]byte, error) {
	if s.All {
		return []byte(`"all"`), nil
	}
	type plain SpendScope
	return json.Marshal(plain(s))
}

// UnmarshalJSON reads "all" or an object with team (and agent); any other field is refused by name.
func (s *SpendScope) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if len(b) > 0 && b[0] == '"' {
		var w string
		if err := json.Unmarshal(b, &w); err != nil {
			return err
		}
		if strings.TrimSpace(w) != "all" {
			return invalidSpend(`a scope is "all", {team: NAME} or {agent: NAME, team: NAME}`)
		}
		*s = SpendScope{All: true}
		return nil
	}
	type plain SpendScope
	var p plain
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return invalidSpend("scope: " + strings.TrimPrefix(err.Error(), "json: "))
	}
	*s = SpendScope(p)
	return nil
}

// Kind is all, team or agent.
func (s SpendScope) Kind() string {
	switch {
	case s.All:
		return "all"
	case s.Agent != "":
		return "agent"
	}
	return "team"
}

// SpendBudget is one amount for one scope and period.
type SpendBudget struct {
	Name   string     `json:"name"`
	Scope  SpendScope `json:"scope"`
	Per    string     `json:"per"`    // day | week | month
	Amount float64    `json:"amount"` // tokens, or US dollars
	Unit   string     `json:"unit"`   // tokens | usd
}

// SpendStage is one threshold: at this share of the budget used, do this.
type SpendStage struct {
	Key string `json:"key"`
	At  int    `json:"at,omitempty"`
	Do  string `json:"do,omitempty"`
}

// SpendQueue is one spend queue: its definition and when it was made.
type SpendQueue struct {
	ID          int64             `json:"id"`
	Name        string            `json:"name"`
	Description string            `json:"description"`
	Teams       []string          `json:"teams"`
	Movers      []string          `json:"movers"`
	Words       map[string]string `json:"words"`
	Budgets     []SpendBudget     `json:"budgets"`
	Stages      []SpendStage      `json:"stages"`
	Reset       string            `json:"reset"` // period: a budget is empty again at the start of its next period
	CreatedBy   string            `json:"created_by"`
	CreatedAt   string            `json:"created_at"`
	UpdatedAt   string            `json:"updated_at"`
}

// The stage keys, in order (spec section 4). This slice does running and told; the others come with later slices and are refused until then, so no definition promises what Coral does not do.
var (
	SpendStageKeys = []string{"running", "told", "slowed", "waiting", "asked"}
	spendLater     = map[string]string{"slowed": "cheaper_model", "waiting": "hold_new_work", "asked": "ask_operator"}
	spendPeriods   = []string{"day", "week", "month"}
	spendUnits     = []string{"tokens", "usd"}
)

// SpendTellAt is the share of the told stage when a definition names no stages (the spec's 80%).
const SpendTellAt = 80

// ErrSpendInvalid wraps a refusal of what a caller sent: the text says what to fix.
var ErrSpendInvalid = errors.New("invalid spend queue")

func invalidSpend(msg string) error { return fmt.Errorf("%w: %s", ErrSpendInvalid, msg) }

// MaxSpendQueues and MaxSpendBudgets bound what exists: a budget is something a person or an Orchestrator asked for.
const (
	MaxSpendQueues  = 20
	MaxSpendBudgets = 20
)

func spendOneOf(v string, in []string) bool {
	for _, x := range in {
		if v == x {
			return true
		}
	}
	return false
}

// clean checks a queue and returns it trimmed, with the default stages when it names none.
func (q SpendQueue) clean() (SpendQueue, error) {
	q.Name, q.Description = strings.TrimSpace(q.Name), strings.TrimSpace(q.Description)
	if q.Name == "" || !ValidLabel(q.Name, 80) {
		return q, invalidSpend("a queue needs a plain name of at most 80 characters")
	}
	if !ValidLabel(q.Description, 300) {
		return q, invalidSpend("the description must be plain text of at most 300 characters")
	}
	var err error
	if q.Teams, err = plainListSpend("teams", q.Teams, 100); err != nil {
		return q, err
	}
	if q.Movers, err = plainListSpend("movers", q.Movers, 50); err != nil {
		return q, err
	}
	words := map[string]string{}
	for k, v := range q.Words {
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if !ValidLabel(k, 40) || k == "" || v == "" || !ValidLabel(v, 40) {
			return q, invalidSpend("words: " + k + " must be plain text of 1 to 40 characters")
		}
		words[k] = v
	}
	q.Words = words
	if len(q.Budgets) == 0 {
		return q, invalidSpend("a spend queue needs at least one budget under limits.budgets")
	}
	if len(q.Budgets) > MaxSpendBudgets {
		return q, invalidSpend("at most " + strconv.Itoa(MaxSpendBudgets) + " budgets in one queue")
	}
	seen := map[string]bool{}
	for i := range q.Budgets {
		b := &q.Budgets[i]
		b.Name, b.Per, b.Unit = strings.TrimSpace(b.Name), strings.TrimSpace(b.Per), strings.TrimSpace(b.Unit)
		if b.Name == "" || !ValidLabel(b.Name, 80) {
			return q, invalidSpend("budget " + strconv.Itoa(i+1) + " needs a plain name of at most 80 characters")
		}
		if seen[b.Name] {
			return q, invalidSpend("two budgets are named " + b.Name)
		}
		seen[b.Name] = true
		if b.Per == "" {
			b.Per = "day"
		}
		if !spendOneOf(b.Per, spendPeriods) {
			return q, invalidSpend(b.Name + ": per is day, week or month")
		}
		if b.Unit == "" {
			b.Unit = "tokens"
		}
		if !spendOneOf(b.Unit, spendUnits) {
			return q, invalidSpend(b.Name + ": unit is tokens or usd")
		}
		if !(b.Amount > 0) || b.Amount > 1e15 {
			return q, invalidSpend(b.Name + ": amount must be a number above 0")
		}
		s := &b.Scope
		s.Team, s.Agent = strings.TrimSpace(s.Team), strings.TrimSpace(s.Agent)
		switch {
		case s.All:
			s.Team, s.Agent = "", ""
		case s.Agent != "" && s.Team == "":
			return q, invalidSpend(b.Name + ": an agent's budget names its team too: {agent: NAME, team: NAME}")
		case s.Team == "":
			return q, invalidSpend(b.Name + `: scope is "all", {team: NAME} or {agent: NAME, team: NAME}`)
		}
		if !ValidLabel(s.Team, 120) || !ValidLabel(s.Agent, 120) {
			return q, invalidSpend(b.Name + ": the scope's names must be plain")
		}
	}
	if len(q.Stages) == 0 {
		q.Stages = []SpendStage{{Key: "running"}, {Key: "told", At: SpendTellAt, Do: "tell_orchestrator"}}
	}
	last := -1
	keys := map[string]bool{}
	for i := range q.Stages {
		st := &q.Stages[i]
		st.Key, st.Do = strings.TrimSpace(st.Key), strings.TrimSpace(st.Do)
		at := -1
		for j, k := range SpendStageKeys {
			if k == st.Key {
				at = j
			}
		}
		if at < 0 {
			return q, invalidSpend("stage " + st.Key + " is not one of " + strings.Join(SpendStageKeys, ", "))
		}
		if do, later := spendLater[st.Key]; later {
			return q, invalidSpend("the stage " + st.Key + " (" + do + ") comes in a later Coral; this one tells the Orchestrators (told, tell_orchestrator)")
		}
		if keys[st.Key] || at < last {
			return q, invalidSpend("the stages go in the order " + strings.Join(SpendStageKeys, ", ") + ", each once")
		}
		keys[st.Key], last = true, at
		switch st.Key {
		case "running":
			if st.At != 0 || st.Do != "" {
				return q, invalidSpend("running is the stage under every threshold: it has no at and no do")
			}
		case "told":
			if st.Do == "" {
				st.Do = "tell_orchestrator"
			}
			if st.Do != "tell_orchestrator" {
				return q, invalidSpend("told does tell_orchestrator")
			}
			if st.At < 1 || st.At > 100 {
				return q, invalidSpend("told needs at: the share of the budget used, 1 to 100")
			}
		}
	}
	if !keys["running"] {
		q.Stages = append([]SpendStage{{Key: "running"}}, q.Stages...)
	}
	if q.Reset == "" {
		q.Reset = "period"
	}
	if q.Reset != "period" {
		return q, invalidSpend("done.reset is period: a budget is empty again at the start of its next period")
	}
	return q, nil
}

func plainListSpend(what string, in []string, max int) ([]string, error) {
	out, err := plainList(what, in, max)
	if err != nil {
		return nil, invalidSpend(strings.TrimPrefix(err.Error(), ErrMergeQueueInvalid.Error()+": "))
	}
	return out, nil
}

// TellAt is the told stage's share, 0 when the queue tells no one.
func (q SpendQueue) TellAt() int {
	for _, s := range q.Stages {
		if s.Key == "told" {
			return s.At
		}
	}
	return 0
}

func (s *Store) initSpendQueues(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS spend_budgets (
		id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, definition TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS spend_records (
		id INTEGER PRIMARY KEY AUTOINCREMENT, queue TEXT NOT NULL, budget TEXT NOT NULL, kind TEXT NOT NULL, period TEXT NOT NULL DEFAULT '',
		board TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, what TEXT NOT NULL DEFAULT '', at TEXT NOT NULL)`); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_spend_records_told ON spend_records(queue, budget, period, board) WHERE kind = 'told'`)
	return err
}

// spendDoc is what the definition column holds.
type spendDoc struct {
	Description string            `json:"description"`
	Teams       []string          `json:"teams"`
	Movers      []string          `json:"movers"`
	Words       map[string]string `json:"words"`
	Budgets     []SpendBudget     `json:"budgets"`
	Stages      []SpendStage      `json:"stages"`
	Reset       string            `json:"reset"`
}

// PutSpendQueue makes the queue named q.Name, or replaces its definition when one exists; created says which. The caller has checked who may.
func (s *Store) PutSpendQueue(ctx context.Context, q SpendQueue) (out *SpendQueue, created bool, err error) {
	if q, err = q.clean(); err != nil {
		return nil, false, err
	}
	def, err := json.Marshal(spendDoc{q.Description, q.Teams, q.Movers, q.Words, q.Budgets, q.Stages, q.Reset})
	if err != nil {
		return nil, false, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	cur, err := s.GetSpendQueue(ctx, q.Name)
	if err != nil {
		return nil, false, err
	}
	if cur != nil {
		if _, err := s.db.ExecContext(ctx, `UPDATE spend_budgets SET definition = ?, updated_at = ? WHERE id = ?`, string(def), now, cur.ID); err != nil {
			return nil, false, err
		}
		out, err = s.GetSpendQueue(ctx, q.Name)
		return out, false, err
	}
	if all, err := s.ListSpendQueues(ctx); err == nil && len(all) >= MaxSpendQueues {
		return nil, false, invalidSpend("there are already " + strconv.Itoa(MaxSpendQueues) + " spend queues")
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO spend_budgets (name, definition, created_by, created_at, updated_at) VALUES (?,?,?,?,?)`, q.Name, string(def), q.CreatedBy, now, now); err != nil {
		return nil, false, err
	}
	out, err = s.GetSpendQueue(ctx, q.Name)
	return out, true, err
}

// ListSpendQueues is every spend queue, by name.
func (s *Store) ListSpendQueues(ctx context.Context) ([]SpendQueue, error) {
	return s.spendQueues(ctx, `ORDER BY name`)
}

// GetSpendQueue is the queue with that name, or (nil, nil).
func (s *Store) GetSpendQueue(ctx context.Context, name string) (*SpendQueue, error) {
	qs, err := s.spendQueues(ctx, `WHERE name = ?`, name)
	if err != nil || len(qs) == 0 {
		return nil, err
	}
	return &qs[0], nil
}

// DeleteSpendQueue removes the queue and its records; false when there was none.
func (s *Store) DeleteSpendQueue(ctx context.Context, name string) (bool, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM spend_budgets WHERE name = ?`, name)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM spend_records WHERE queue = ?`, name)
	}
	return n > 0, nil
}

func (s *Store) spendQueues(ctx context.Context, where string, args ...any) ([]SpendQueue, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, definition, created_by, created_at, updated_at FROM spend_budgets `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SpendQueue{}
	for rows.Next() {
		var q SpendQueue
		var def string
		if err := rows.Scan(&q.ID, &q.Name, &def, &q.CreatedBy, &q.CreatedAt, &q.UpdatedAt); err != nil {
			return nil, err
		}
		var d spendDoc
		if err := json.Unmarshal([]byte(def), &d); err != nil {
			continue // a definition this build cannot read is left out, never a failed list
		}
		q.Description, q.Teams, q.Movers, q.Words, q.Budgets, q.Stages, q.Reset = d.Description, d.Teams, d.Movers, d.Words, d.Budgets, d.Stages, d.Reset
		if q.Teams == nil {
			q.Teams = []string{}
		}
		if q.Movers == nil {
			q.Movers = []string{}
		}
		if q.Words == nil {
			q.Words = map[string]string{}
		}
		out = append(out, q)
	}
	return out, rows.Err()
}

// SpendRecord is one thing that happened to a budget.
type SpendRecord struct {
	ID     int64   `json:"id"`
	Queue  string  `json:"queue"`
	Budget string  `json:"budget"`
	Kind   string  `json:"kind"` // told
	Period string  `json:"period"`
	Board  string  `json:"board,omitempty"`
	Amount float64 `json:"amount,omitempty"`
	What   string  `json:"what,omitempty"`
	At     string  `json:"at"`
}

// RecordSpendTold marks that board was told about the budget in this period; false when it already was (the notice is sent at most once).
func (s *Store) RecordSpendTold(ctx context.Context, queue, budget, period, board string, used float64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO spend_records (queue, budget, kind, period, board, amount, at) VALUES (?,?,'told',?,?,?,?)`,
		queue, budget, period, board, used, time.Now().UTC().Format(time.RFC3339))
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ForgetSpendTold takes a told mark back (its notice could not be posted), so the next look tries again.
func (s *Store) ForgetSpendTold(ctx context.Context, queue, budget, period, board string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM spend_records WHERE kind = 'told' AND queue = ? AND budget = ? AND period = ? AND board = ?`, queue, budget, period, board)
	return err
}

// SpendRecords is the queue's newest records, at most limit.
func (s *Store) SpendRecords(ctx context.Context, queue string, limit int) ([]SpendRecord, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, queue, budget, kind, period, board, amount, what, at FROM spend_records WHERE queue = ? ORDER BY id DESC LIMIT ?`, queue, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SpendRecord{}
	for rows.Next() {
		var r SpendRecord
		if err := rows.Scan(&r.ID, &r.Queue, &r.Budget, &r.Kind, &r.Period, &r.Board, &r.Amount, &r.What, &r.At); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
