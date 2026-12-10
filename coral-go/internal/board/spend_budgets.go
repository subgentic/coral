package board

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Spend queues (queues spec section 4, slice 9, task #24844): a budget of model tokens (or US dollars) per day, week or month, for everything, one team or one agent, and what Coral does as it fills.
// None exists until someone makes one; with none, nothing is told, held, switched or asked (spec section 7). Two tables, nothing else:
//   - spend_budgets holds each queue's definition, one document per queue.
//   - spend_records holds what happened: "told", the one notice to the Orchestrators per budget and period (tell_orchestrator), so it is never sent twice; "held", an agent whose new work waits
//     (hold_new_work, slice 10); "asked", the one question to the Operator per budget and period (ask_operator); "added", an amount the Operator added for one period; "paid", one paid call an
//     agent recorded (coral-board queues spend) or the shell hook counted by a budget's match (slice 11, spec section 4.2). A paid call names its team (board), its agent and its unit, and counts in
//     every budget of its queue whose scope and unit are its own.
//
// Token use is read from the token store, never copied here. Who may make or change a queue is the handler's rule.

// SpendScope is who a budget counts: everything, one team, one agent of one team, or one goal of one team (slice 10, open question 4: the per-ask cap).
type SpendScope struct {
	All   bool   `json:"-"`
	Team  string `json:"team,omitempty"`
	Agent string `json:"agent,omitempty"`
	Goal  int64  `json:"goal,omitempty"`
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
			return invalidSpend(`a scope is "all", {team: NAME}, {agent: NAME, team: NAME} or {goal: ID, team: NAME}`)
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

// Kind is all, team, agent or goal.
func (s SpendScope) Kind() string {
	switch {
	case s.All:
		return "all"
	case s.Agent != "":
		return "agent"
	case s.Goal > 0:
		return "goal"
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
	// Match prices a command (slice 11, spec section 4.2): a Bash call whose command matches Words (the resource hook's matcher) counts Amount dollars in this budget before it runs, and is held when the
	// budget is used up and the queue holds new work. A usd budget only.
	Match []SpendMatch `json:"match,omitempty"`
}

// SpendMatch is one priced command: words as a resource's match has them, and what one call costs.
type SpendMatch struct {
	Words  string  `json:"words"`
	Amount float64 `json:"amount"`
}

// MaxSpendMatches bounds one budget's patterns, as a resource's (20).
const MaxSpendMatches = 20

// SpendStage is one threshold: at this share of the budget used, do this. Offer is ask_operator's answers (the asked stage only).
type SpendStage struct {
	Key   string       `json:"key"`
	At    int          `json:"at,omitempty"`
	Do    string       `json:"do,omitempty"`
	Offer []SpendOffer `json:"offer,omitempty"`
	// Model is the slowed stage's cheaper model for each kind of agent ({claude: claude-haiku-5-5}); an agent of a kind it does not name is not switched (task #24847).
	Model map[string]string `json:"model,omitempty"`
}

// SpendOffer is one answer of the Operator's question: add an amount for this period ({add: N}), or let the work wait ("wait").
type SpendOffer struct {
	Add  float64
	Wait bool
}

// MarshalJSON writes "wait" or {"add": N}.
func (o SpendOffer) MarshalJSON() ([]byte, error) {
	if o.Wait {
		return []byte(`"wait"`), nil
	}
	return json.Marshal(map[string]float64{"add": o.Add})
}

// UnmarshalJSON reads "wait" or {add: N}; anything else is refused.
func (o *SpendOffer) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if len(b) > 0 && b[0] == '"' {
		var w string
		if err := json.Unmarshal(b, &w); err != nil || strings.TrimSpace(w) != "wait" {
			return invalidSpend(`an offer is {add: AMOUNT} or "wait"`)
		}
		*o = SpendOffer{Wait: true}
		return nil
	}
	var p struct {
		Add float64 `json:"add"`
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return invalidSpend(`an offer is {add: AMOUNT} or "wait"`)
	}
	*o = SpendOffer{Add: p.Add}
	return nil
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
	// Pending: an Orchestrator's queue that holds new work waits for the Operator's approval in Needs you (open question 5); until then it tells and asks, and holds nothing.
	Pending   bool   `json:"pending"`
	CreatedBy string `json:"created_by"`
	rawDef    string // the stored definition, for a compare-and-swap
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

// The stage keys, in order (spec section 4): slice 9 tells, slice 10 holds and asks, slice 12 slows (task #24847).
var (
	SpendStageKeys = []string{"running", "told", "slowed", "waiting", "asked"}
	spendDo        = map[string]string{"told": "tell_orchestrator", "slowed": "cheaper_model", "waiting": "hold_new_work", "asked": "ask_operator"}
	// SpendModelKinds are the kinds of agent a slowed stage can name: those that run a model Coral can set (a terminal runs none).
	SpendModelKinds = []string{agenttypes.Claude, agenttypes.Codex, agenttypes.Pi, agenttypes.Agy, agenttypes.Antigravity, agenttypes.Gemini, agenttypes.Hermes, agenttypes.Opencode}
	spendModelValue = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,127}$`)
	spendPeriods    = []string{"day", "week", "month"}
	spendUnits      = []string{"tokens", "usd"}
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
		case s.Goal < 0:
			return q, invalidSpend(b.Name + ": a goal is named by its number")
		case s.Goal > 0 && s.Team == "":
			return q, invalidSpend(b.Name + ": a goal's budget names its team too: {goal: ID, team: NAME}")
		case s.Goal > 0 && s.Agent != "":
			return q, invalidSpend(b.Name + ": a scope is one agent or one goal, not both")
		case s.Team == "":
			return q, invalidSpend(b.Name + `: scope is "all", {team: NAME}, {agent: NAME, team: NAME} or {goal: ID, team: NAME}`)
		}
		if s.All {
			s.Goal = 0
		}
		if !ValidLabel(s.Team, 120) || !ValidLabel(s.Agent, 120) {
			return q, invalidSpend(b.Name + ": the scope's names must be plain")
		}
		if len(b.Match) > 0 && b.Unit != "usd" {
			return q, invalidSpend(b.Name + ": a match prices a paid call in dollars: its budget's unit is usd")
		}
		if len(b.Match) > MaxSpendMatches {
			return q, invalidSpend(b.Name + ": at most " + strconv.Itoa(MaxSpendMatches) + " matches in one budget")
		}
		if len(b.Match) > 0 && s.Goal > 0 {
			return q, invalidSpend(b.Name + ": a goal's budget counts model tokens; a match goes on a budget of everything, a team or an agent")
		}
		for j := range b.Match {
			m := &b.Match[j]
			m.Words = strings.Join(strings.Fields(m.Words), " ")
			if resourcequeue.ValidMatch([]string{m.Words}) != nil {
				return q, invalidSpend(b.Name + ": a match's words are 1 to 8 plain words, as a resource's match: " + strconv.Quote(m.Words))
			}
			if !(m.Amount > 0) || m.Amount > 1e6 {
				return q, invalidSpend(b.Name + ": a match's amount is what one call costs, in dollars, above 0")
			}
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
		if keys[st.Key] || at < last {
			return q, invalidSpend("the stages go in the order " + strings.Join(SpendStageKeys, ", ") + ", each once")
		}
		keys[st.Key], last = true, at
		switch st.Key {
		case "running":
			if st.At != 0 || st.Do != "" {
				return q, invalidSpend("running is the stage under every threshold: it has no at and no do")
			}
		default:
			want := spendDo[st.Key]
			if st.Do == "" {
				st.Do = want
			}
			if st.Do != want {
				return q, invalidSpend(st.Key + " does " + want)
			}
			if st.At < 1 || st.At > 100 {
				return q, invalidSpend(st.Key + " needs at: the share of the budget used, 1 to 100")
			}
			if st.Key != "asked" && len(st.Offer) > 0 {
				return q, invalidSpend("only asked has an offer")
			}
			if st.Key != "slowed" && len(st.Model) > 0 {
				return q, invalidSpend("only slowed has a model")
			}
		}
		if st.Key == "slowed" {
			if len(st.Model) == 0 {
				return q, invalidSpend("slowed needs model: the cheaper model for each kind of agent, such as {claude: claude-haiku-5-5}")
			}
			for kind, model := range st.Model {
				if !slices.Contains(SpendModelKinds, kind) {
					return q, invalidSpend("slowed's model names a kind of agent: " + strings.Join(SpendModelKinds, ", ") + "; not " + strconv.Quote(kind))
				}
				if !spendModelValue.MatchString(model) {
					return q, invalidSpend("slowed's model for " + kind + " is a model name, such as claude-haiku-5-5")
				}
			}
		}
		if st.Key == "asked" {
			if len(st.Offer) == 0 {
				st.Offer = []SpendOffer{{Wait: true}}
			}
			if len(st.Offer) > 3 {
				return q, invalidSpend("asked offers at most 3 answers")
			}
			waits := 0
			for _, o := range st.Offer {
				switch {
				case o.Wait:
					waits++
				case !(o.Add > 0) || o.Add > 1e15:
					return q, invalidSpend("an offer's add is an amount above 0")
				}
			}
			if waits > 1 {
				return q, invalidSpend(`"wait" is offered once`)
			}
		}
	}
	if slow, wait := q.StageAt("slowed"), q.StageAt("waiting"); slow > 0 && wait > 0 && slow >= wait {
		return q, invalidSpend(fmt.Sprintf("slowed (at %d) comes before waiting (at %d): work slows before it stops", slow, wait))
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
func (q SpendQueue) TellAt() int { return q.StageAt("told") }

// StageAt is the share at which the stage starts, 0 when the queue has no such stage.
func (q SpendQueue) StageAt(key string) int {
	if st := q.Stage(key); st != nil {
		return st.At
	}
	return 0
}

// Stage is the queue's stage with that key, or nil.
func (q SpendQueue) Stage(key string) *SpendStage {
	for i := range q.Stages {
		if q.Stages[i].Key == key {
			return &q.Stages[i]
		}
	}
	return nil
}

// Asks says whether the queue asks the Operator (it has an asked stage).
func (q SpendQueue) Asks() bool { return q.Stage("asked") != nil }

// Matches says whether a budget of the queue prices commands.
func (q SpendQueue) Matches() bool {
	for _, b := range q.Budgets {
		if len(b.Match) > 0 {
			return true
		}
	}
	return false
}

// Slows says whether the queue switches agents to a cheaper model at some share (cheaper_model): it waits for the Operator's approval when an Orchestrator makes it (open question 5).
func (q SpendQueue) Slows() bool { return q.Stage("slowed") != nil }

// Holds says whether the queue holds new work at some share (hold_new_work): the stage that waits for the Operator's approval when an Orchestrator makes it.
func (q SpendQueue) Holds() bool { return q.Stage("waiting") != nil }

// DefinitionHash names one exact definition, so an approval is never applied to a queue that changed since the question was filed.
func (q SpendQueue) DefinitionHash() string {
	def, _ := json.Marshal(spendDoc{q.Description, q.Teams, q.Movers, q.Words, q.Budgets, q.Stages, q.Reset, q.Pending})
	sum := sha256.Sum256(def)
	return hex.EncodeToString(sum[:8])
}

func (s *Store) initSpendQueues(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS spend_budgets (
		id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, definition TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS spend_records (
		id INTEGER PRIMARY KEY AUTOINCREMENT, queue TEXT NOT NULL, budget TEXT NOT NULL, kind TEXT NOT NULL, period TEXT NOT NULL DEFAULT '',
		board TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, what TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '', unit TEXT NOT NULL DEFAULT '')`); err != nil {
		return err
	}
	for _, col := range []string{"agent", "unit", "model"} { // slice 11: a table made by slice 9 or 10 gains the paid call's agent and unit; slice 12: a switch's model
		var n int
		if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM pragma_table_info('spend_records') WHERE name = ?`, col).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if _, err := s.db.ExecContext(ctx, `ALTER TABLE spend_records ADD COLUMN `+col+` TEXT NOT NULL DEFAULT ''`); err != nil {
				return err
			}
		}
	}
	if _, err := s.db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_spend_records_paid ON spend_records(queue, at) WHERE kind = 'paid'`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_spend_records_paid_by ON spend_records(board, agent, at) WHERE kind = 'paid'`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_spend_records_told ON spend_records(queue, budget, period, board) WHERE kind = 'told'`); err != nil {
		return err
	}
	// Once per budget and period: the Operator's question (asked; what is its message id, set after it is posted), and each agent held (what names it).
	if _, err := s.db.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_spend_records_asked ON spend_records(queue, budget, period) WHERE kind = 'asked'`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_spend_records_held ON spend_records(queue, budget, period, what) WHERE kind = 'held'`); err != nil {
		return err
	}
	// Once per agent, budget and period: an agent switched to the cheaper model (slowed), and switched back (restored), task #24847. Read by agent.
	for _, kind := range []string{"slowed", "restored"} {
		if _, err := s.db.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_spend_records_`+kind+` ON spend_records(board, agent, queue, budget, period) WHERE kind = '`+kind+`'`); err != nil {
			return err
		}
	}
	return nil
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
	Pending     bool              `json:"pending,omitempty"`
}

// PutSpendQueue makes the queue named q.Name, or replaces its definition when one exists; created says which. The caller has checked who may.
func (s *Store) PutSpendQueue(ctx context.Context, q SpendQueue) (out *SpendQueue, created bool, err error) {
	if q, err = q.clean(); err != nil {
		return nil, false, err
	}
	def, err := json.Marshal(spendDoc{q.Description, q.Teams, q.Movers, q.Words, q.Budgets, q.Stages, q.Reset, q.Pending})
	if err != nil {
		return nil, false, err
	}
	now := time.Now().UTC().Format(timefmt.Layout)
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
		q.rawDef = def
		if err := json.Unmarshal([]byte(def), &d); err != nil {
			continue // a definition this build cannot read is left out, never a failed list
		}
		q.Description, q.Teams, q.Movers, q.Words, q.Budgets, q.Stages, q.Reset, q.Pending = d.Description, d.Teams, d.Movers, d.Words, d.Budgets, d.Stages, d.Reset, d.Pending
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
	Kind   string  `json:"kind"` // told | held | asked | added | paid | slowed | restored
	Period string  `json:"period"`
	Board  string  `json:"board,omitempty"`
	Amount float64 `json:"amount,omitempty"`
	What   string  `json:"what,omitempty"`
	At     string  `json:"at"`
	Agent  string  `json:"agent,omitempty"` // paid: who made the call; slowed, restored: who was switched
	Unit   string  `json:"unit,omitempty"`  // paid: usd or tokens
	Model  string  `json:"model,omitempty"` // slowed: the cheaper model (what is the one it ran before); restored: the cheaper model it left (what is the one it went back to)
}

const spendRecordCols = `id, queue, budget, kind, period, board, amount, what, at, agent, unit, model`

func (r *SpendRecord) scan(row interface{ Scan(...any) error }) error {
	return row.Scan(&r.ID, &r.Queue, &r.Budget, &r.Kind, &r.Period, &r.Board, &r.Amount, &r.What, &r.At, &r.Agent, &r.Unit, &r.Model)
}

// RecordSpendPaid records one paid call of team's agent in the queue at at: amount in unit, what in plain words (never a command line). It counts in every budget of the queue whose scope and unit are its own.
func (s *Store) RecordSpendPaid(ctx context.Context, queue, team, agent string, amount float64, unit, what, period string, at time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, `INSERT INTO spend_records (queue, budget, kind, period, board, amount, what, at, agent, unit) VALUES (?,'','paid',?,?,?,?,?,?,?)`,
		queue, period, team, amount, what, at.UTC().Format(timefmt.Layout), agent, unit)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// PaidMatched is the period of a paid call the shell hook counted by a budget's match: its amount is the Orchestrator's estimate, not a bill. An agent's own report has no period.
const PaidMatched = "match"

// MaxPaidReportsPerDay is how many paid calls one agent may report in 24 hours, in all queues: a report is the agent's own word, so it is bounded (task #24961).
const MaxPaidReportsPerDay = 100

// SpendPaidSum is what the paid calls of one agent of one team came to, in one unit.
type SpendPaidSum struct {
	Board, Agent, Unit string
	Amount             float64
}

// SpendPaidSums is the queue's paid calls at or after since (RFC 3339, UTC), summed by team, agent and unit: one row per agent however many calls it made.
func (s *Store) SpendPaidSums(ctx context.Context, queue, since string) ([]SpendPaidSum, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT board, agent, unit, SUM(amount) FROM spend_records WHERE queue = ? AND kind = 'paid' AND at >= ? GROUP BY board, agent, unit`, queue, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SpendPaidSum{}
	for rows.Next() {
		var r SpendPaidSum
		if err := rows.Scan(&r.Board, &r.Agent, &r.Unit, &r.Amount); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// SpendPaidReports is how many paid calls the agent of team reported itself at or after since, in every queue (the hook's matched calls are not reports).
func (s *Store) SpendPaidReports(ctx context.Context, team, agent, since string) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM spend_records WHERE board = ? AND agent = ? AND kind = 'paid' AND period = '' AND at >= ?`, team, agent, since).Scan(&n)
	return n, err
}

// RecordSpendTold marks that board was told about the budget in this period; false when it already was (the notice is sent at most once).
func (s *Store) RecordSpendTold(ctx context.Context, queue, budget, period, board string, used float64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO spend_records (queue, budget, kind, period, board, amount, at) VALUES (?,?,'told',?,?,?,?)`,
		queue, budget, period, board, used, time.Now().UTC().Format(timefmt.Layout))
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
	rows, err := s.db.QueryContext(ctx, `SELECT `+spendRecordCols+` FROM spend_records WHERE queue = ? ORDER BY id DESC LIMIT ?`, queue, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SpendRecord{}
	for rows.Next() {
		var r SpendRecord
		if err := r.scan(rows); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// RecordSpendHeld marks that the agent's new work waits on the budget in this period (what is the agent's name, board its team, amount the task it would have claimed, 0 when none); false when it
// already was. The first refusal of the period is kept: the view says since when the agent waits.
func (s *Store) RecordSpendHeld(ctx context.Context, queue, budget, period, team, agent string, taskID int64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO spend_records (queue, budget, kind, period, board, amount, what, at) VALUES (?,?,'held',?,?,?,?,?)`,
		queue, budget, period, team, float64(taskID), agent, time.Now().UTC().Format(timefmt.Layout))
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// RecordSpendSlowed records that the agent of team was switched from model from to model to by the budget in this period; false when it already was this period.
func (s *Store) RecordSpendSlowed(ctx context.Context, queue, budget, period, team, agent, from, to string, at time.Time) (bool, error) {
	return s.recordSwitch(ctx, "slowed", queue, budget, period, team, agent, from, to, at)
}

// RecordSpendRestored records that the agent went back to model back, leaving the cheaper model left, after the period slowed names; false when it already did.
func (s *Store) RecordSpendRestored(ctx context.Context, slowed SpendRecord, back, left string, at time.Time) (bool, error) {
	return s.recordSwitch(ctx, "restored", slowed.Queue, slowed.Budget, slowed.Period, slowed.Board, slowed.Agent, back, left, at)
}

func (s *Store) recordSwitch(ctx context.Context, kind, queue, budget, period, team, agent, what, model string, at time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO spend_records (queue, budget, kind, period, board, what, at, agent, model) VALUES (?,?,?,?,?,?,?,?,?)`,
		queue, budget, kind, period, team, what, at.UTC().Format(timefmt.Layout), agent, model)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// SpendSlowedOf is every switch of the agent of team to a cheaper model that has not gone back yet, oldest first.
func (s *Store) SpendSlowedOf(ctx context.Context, team, agent string) ([]SpendRecord, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+spendRecordCols+` FROM spend_records r WHERE board = ? AND agent = ? AND kind = 'slowed' AND NOT EXISTS (
		SELECT 1 FROM spend_records b WHERE b.board = r.board AND b.agent = r.agent AND b.queue = r.queue AND b.budget = r.budget AND b.period = r.period AND b.kind = 'restored') ORDER BY id`, team, agent)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SpendRecord{}
	for rows.Next() {
		var r SpendRecord
		if err := r.scan(rows); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// RecordSpendAsked marks that the Operator is asked about the budget in this period, on board; the record's id is what the question's buttons carry. id is 0 when it already was asked.
func (s *Store) RecordSpendAsked(ctx context.Context, queue, budget, period, board string, used float64) (int64, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO spend_records (queue, budget, kind, period, board, amount, what, at) VALUES (?,?,'asked',?,?,?,'',?)`,
		queue, budget, period, board, used, time.Now().UTC().Format(timefmt.Layout))
	if err != nil {
		return 0, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return 0, nil
	}
	return res.LastInsertId()
}

// SetSpendAskMessage keeps the question's message id on its asked record (what), so the view can offer the same buttons.
func (s *Store) SetSpendAskMessage(ctx context.Context, recordID, messageID int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE spend_records SET what = ? WHERE id = ? AND kind = 'asked'`, strconv.FormatInt(messageID, 10), recordID)
	return err
}

// ForgetSpendAsked takes an asked mark back (its question could not be posted), so the next look asks again.
func (s *Store) ForgetSpendAsked(ctx context.Context, recordID int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM spend_records WHERE id = ? AND kind = 'asked'`, recordID)
	return err
}

// SpendRecord is the record with that id, or (nil, nil).
func (s *Store) SpendRecord(ctx context.Context, id int64) (*SpendRecord, error) {
	var r SpendRecord
	err := r.scan(s.db.QueryRowContext(ctx, `SELECT `+spendRecordCols+` FROM spend_records WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

// RecordSpendAdded records an amount the Operator added to the budget for one period (who: the Operator).
func (s *Store) RecordSpendAdded(ctx context.Context, queue, budget, period string, amount float64, who string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO spend_records (queue, budget, kind, period, board, amount, what, at) VALUES (?,?,'added',?,'',?,?,?)`,
		queue, budget, period, amount, who, time.Now().UTC().Format(timefmt.Layout))
	return err
}

// SpendAdded is every amount added to the budget for the period.
func (s *Store) SpendAdded(ctx context.Context, queue, budget, period string) (float64, error) {
	var v sql.NullFloat64
	err := s.db.QueryRowContext(ctx, `SELECT SUM(amount) FROM spend_records WHERE kind = 'added' AND queue = ? AND budget = ? AND period = ?`, queue, budget, period).Scan(&v)
	return v.Float64, err
}

// DecideSpendQueue applies the Operator's answer to a queue waiting for approval, when its definition is still the one the question named (hash): approve keeps every stage and holds from now on; deny
// takes the slowed, waiting and asked stages out, so the queue tells and nothing more. ok is false when the queue is gone, not waiting, or changed.
func (s *Store) DecideSpendQueue(ctx context.Context, name, hash string, approve bool) (out *SpendQueue, ok bool, err error) {
	cur, err := s.GetSpendQueue(ctx, name)
	if err != nil || cur == nil || !cur.Pending || cur.DefinitionHash() != hash {
		return cur, false, err
	}
	q := *cur
	q.Pending = false
	if !approve {
		kept := q.Stages[:0:0]
		for _, st := range q.Stages {
			if st.Key != "slowed" && st.Key != "waiting" && st.Key != "asked" {
				kept = append(kept, st)
			}
		}
		q.Stages = kept
	}
	def, err := json.Marshal(spendDoc{q.Description, q.Teams, q.Movers, q.Words, q.Budgets, q.Stages, q.Reset, q.Pending})
	if err != nil {
		return nil, false, err
	}
	res, err := s.db.ExecContext(ctx, `UPDATE spend_budgets SET definition = ?, updated_at = ? WHERE id = ? AND definition = ?`, string(def), time.Now().UTC().Format(timefmt.Layout), cur.ID, cur.rawDef)
	if err != nil {
		return nil, false, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return cur, false, nil // changed between the read and the write
	}
	out, err = s.GetSpendQueue(ctx, name)
	return out, err == nil && out != nil, err
}
