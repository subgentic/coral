package queueroutes

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/limitwaits"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
)

// Spend queues, slices 9 to 11 (tasks #24844 to #24846, queues spec section 4): budgets of model tokens (or US dollars) per day, week or month, and a meter for each, read from the token store Coral
// already keeps. Slice 9 reads and tells; slice 10 holds new work (hold_new_work) and asks the Operator (ask_operator), in spend_holds.go; slice 11 counts paid calls, in spend_paid.go. It never
// switches models (slice 12) and never cuts a running turn:
//
//	GET    /api/spend-queues           every spend queue with its meters
//	GET    /api/spend-queues/{name}    one, with its meters, the agents waiting for a provider's limit, the agents not counted, and its records
//	PUT    /api/spend-queues/{name}    make or replace one from its definition document (the Operator; an Orchestrator for its own team)
//	DELETE /api/spend-queues/{name}    remove it (the same rule)
//	POST   /api/spend-queues/{name}/spend  record one paid call of the caller (spend_paid.go)
//
// The one action of this slice, tell_orchestrator, is Tell: once per budget and period, a notice on each board the budget covers when its share passes the told stage.
// Never through Coral Hub, as /api/queues (the budgets span every team of this computer).
type SpendQueuesHandler struct {
	B *board.Store
	// Usage is every session's tokens recorded at or after since (RFC 3339, UTC): the Cost page's gross per-agent read.
	Usage func(ctx context.Context, since string) ([]store.AgentUsageSummary, error)
	// Live is the agents on this computer, for those whose program reports no usage.
	Live func(ctx context.Context) ([]store.LiveSession, error)
	// Waits is the open provider-limit waits (nil: none are recorded).
	Waits func() ([]limitwaits.Wait, error)
	// Taken is the type of another queue that already has the name ("" when none does): names are unique across types (spec section 5).
	Taken func(ctx context.Context, name string) string
	// GoalUsage is each goal's tokens and cost since a time, keyed "board/goal id" as the Cost page's By goal (nil: a goal's budget counts nothing).
	GoalUsage func(ctx context.Context, since string) (map[string]GoalSpend, error)
	// Notify tells the board's pages that a question was filed (nil: they see it at their next read).
	Notify func(project string)
	// SwitchModel switches a live session to model for a budget's cheaper_model ("" is its program's own default); live says it was switched in its running session (nil: nobody is switched).
	SwitchModel func(ctx context.Context, sessionID, model string) (live bool, err error)
	Now         func() time.Time
	Loc         *time.Location // the periods' clock: this computer's

	// the queues that price commands, as the shell hook last read them (spend_paid.go)
	matchMu sync.Mutex
	matchAt time.Time
	matchQs []board.SpendQueue
}

func (h *SpendQueuesHandler) now() time.Time {
	if h.Now != nil {
		return h.Now()
	}
	return time.Now()
}

func (h *SpendQueuesHandler) loc() *time.Location {
	if h.Loc != nil {
		return h.Loc
	}
	return time.Local
}

// spendPeriod is the period a budget counts now: its start, when it starts again, its key in the records, and its word in the view.
type spendPeriod struct {
	Key    string `json:"key"`
	Start  string `json:"start"`
	Resets string `json:"resets_at"`
	Word   string `json:"word"` // today, this week, this month
	start  time.Time
}

func periodOf(per string, now time.Time, loc *time.Location) spendPeriod {
	t := now.In(loc)
	day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
	var p spendPeriod
	switch per {
	case "week": // weeks start on Monday
		back := (int(day.Weekday()) + 6) % 7
		start := day.AddDate(0, 0, -back)
		p = spendPeriod{Key: "week-" + start.Format("2006-01-02"), Word: "this week", start: start}
		p.Resets = start.AddDate(0, 0, 7).Format(time.RFC3339)
	case "month":
		start := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, loc)
		p = spendPeriod{Key: start.Format("2006-01"), Word: "this month", start: start}
		p.Resets = start.AddDate(0, 1, 0).Format(time.RFC3339)
	default:
		p = spendPeriod{Key: day.Format("2006-01-02"), Word: "today", start: day}
		p.Resets = day.AddDate(0, 0, 1).Format(time.RFC3339)
	}
	p.Start = p.start.Format(time.RFC3339)
	return p
}

// SpendMeter is one budget as it stands now.
type SpendMeter struct {
	board.SpendBudget
	ScopeKind string      `json:"scope_kind"` // all | team | agent
	Period    spendPeriod `json:"period"`
	Used      float64     `json:"used"`
	Share     int         `json:"share"` // percent of the amount (with what was added this period), rounded down; can pass 100
	Stage     string      `json:"stage"` // running | told | waiting | asked: the furthest stage reached
	// Added is what the Operator added to the budget for this period (ask_operator's offer).
	Added float64 `json:"added,omitempty"`
	// Paid is the part of Used that paid calls make (slice 11): recorded by agents or counted by a match.
	Paid float64 `json:"paid,omitempty"`
	// Pending: the queue's waiting and asked stages wait for the Operator's approval, so they do not apply yet.
	Pending bool `json:"pending,omitempty"`
	// Ask is the Operator's open question about this budget, with its buttons, so the view can answer it in place.
	Ask *spendAsk `json:"ask,omitempty"`
	// Next is the threshold still ahead, nil when none is: "tell the Orchestrators at 80%".
	Next *board.SpendStage `json:"next,omitempty"`
	// Boards are the teams the budget counts: its team, or for everything each team that used tokens in the period.
	Boards []string `json:"boards"`
	// Told are the boards already told in this period.
	Told []string `json:"told,omitempty"`
}

// spendHeld is an agent whose work is held, in the shared shape of the view's table: a budget that is used up (waiting), or its provider's limit, to which no Coral rule applies.
type spendHeld struct {
	Who     string `json:"who"`
	Team    string `json:"team,omitempty"`
	State   string `json:"state"`            // waiting | slowed | slowed_next | provider_limit
	Budget  string `json:"budget,omitempty"` // the budget that holds it, and its period's word (waiting)
	Word    string `json:"word,omitempty"`
	TaskID  int64  `json:"task_id,omitempty"`
	What    string `json:"what"`
	Model   string `json:"model,omitempty"` // slowed: the cheaper model it runs; slowed_next: the one it will
	ResetAt string `json:"reset_at,omitempty"`
	Since   string `json:"since"`
}

// spendNotCounted is an agent whose program reports no usage to Coral: never shown as zero.
type spendNotCounted struct {
	Who  string `json:"who"`
	Team string `json:"team,omitempty"`
	Type string `json:"type"`
}

// SpendQueueView is a spend queue with where it stands.
type SpendQueueView struct {
	board.SpendQueue
	Meters     []SpendMeter        `json:"meters"`
	Held       []spendHeld         `json:"held"`
	NotCounted []spendNotCounted   `json:"not_counted"`
	Records    []board.SpendRecord `json:"records,omitempty"`
}

// reportsNoUsage is an agent program that tells Coral nothing about its tokens (Gemini today).
func reportsNoUsage(agentType string) bool { return strings.EqualFold(agentType, at.Gemini) }

func boardOf(u store.AgentUsageSummary) string {
	if u.BoardName == nil {
		return ""
	}
	return *u.BoardName
}

// inScope says whether a session's usage counts for the scope. A goal's scope counts the goal's work, not an agent's: it is read from GoalUsage.
func inScope(s board.SpendScope, team, agent string) bool {
	switch {
	case s.All:
		return true
	case s.Goal > 0:
		return false
	case s.Agent != "":
		return team == s.Team && strings.EqualFold(agent, s.Agent)
	}
	return team == s.Team
}

// GoalSpend is one goal's use in a period.
type GoalSpend struct {
	Tokens  float64
	CostUSD float64
}

// GoalKey is a goal's key in the goals' spend: its team and its id (task #24845).
func GoalKey(team string, goal int64) string { return fmt.Sprintf("%s/%d", team, goal) }

// meters measures each budget over its own period: the usage is read once per period start (a day, a week and a month at most).
func (h *SpendQueuesHandler) meters(ctx context.Context, q board.SpendQueue) ([]SpendMeter, error) {
	now, loc := h.now(), h.loc()
	read := map[string][]store.AgentUsageSummary{}
	goals := map[string]map[string]GoalSpend{}
	paid := map[string][]board.SpendPaidSum{}
	out := make([]SpendMeter, 0, len(q.Budgets))
	for _, b := range q.Budgets {
		p := periodOf(b.Per, now, loc)
		since := p.start.UTC().Format(time.RFC3339)
		rows, done := read[since]
		if !done && h.Usage != nil {
			var err error
			if rows, err = h.Usage(ctx, since); err != nil {
				return nil, err
			}
			read[since] = rows
		}
		m := SpendMeter{SpendBudget: b, ScopeKind: b.Scope.Kind(), Period: p, Stage: "running", Boards: []string{}}
		boards := map[string]bool{}
		if !b.Scope.All {
			boards[b.Scope.Team] = true
		}
		if b.Scope.Goal > 0 {
			g, done := goals[since]
			if !done && h.GoalUsage != nil {
				var err error
				if g, err = h.GoalUsage(ctx, since); err != nil {
					return nil, err
				}
				goals[since] = g
			}
			if use, ok := g[GoalKey(b.Scope.Team, b.Scope.Goal)]; ok {
				if b.Unit == "usd" {
					m.Used = use.CostUSD
				} else {
					m.Used = use.Tokens
				}
			}
		}
		for _, u := range rows {
			team := boardOf(u)
			if !inScope(b.Scope, team, u.AgentName) || reportsNoUsage(u.AgentType) {
				continue
			}
			if b.Unit == "usd" {
				m.Used += u.CostUSD
			} else {
				m.Used += float64(u.InputTokens + u.OutputTokens)
			}
			if team != "" && b.Scope.All {
				boards[team] = true
			}
		}
		var err error
		if m.Paid, err = h.paidIn(ctx, paid, q, b, since); err != nil {
			return nil, err
		}
		m.Used += m.Paid
		for t := range boards {
			m.Boards = append(m.Boards, t)
		}
		sort.Strings(m.Boards)
		m.Added, _ = h.B.SpendAdded(ctx, q.Name, b.Name, p.Key)
		if amount := b.Amount + m.Added; amount > 0 {
			m.Share = int(math.Floor(m.Used / amount * 100))
		}
		m.Pending = q.Pending
		for _, st := range q.Stages {
			if st.Key == "running" {
				continue
			}
			if q.Pending && (st.Key == "slowed" || st.Key == "waiting" || st.Key == "asked") { // not approved yet: drawn as ahead, never reached
				if m.Next == nil {
					c := st
					m.Next = &c
				}
				continue
			}
			if m.Share >= st.At {
				m.Stage = st.Key
			} else if m.Next == nil {
				c := st
				m.Next = &c
			}
		}
		out = append(out, m)
	}
	return out, nil
}

// view is the queue with its meters and, when full, the held and not-counted agents and the records.
func (h *SpendQueuesHandler) view(ctx context.Context, q board.SpendQueue, full bool) (SpendQueueView, error) {
	v := SpendQueueView{SpendQueue: q, Held: []spendHeld{}, NotCounted: []spendNotCounted{}}
	ms, err := h.meters(ctx, q)
	if err != nil {
		return v, err
	}
	recs, _ := h.B.SpendRecords(ctx, q.Name, 200)
	for i := range ms {
		for _, r := range recs {
			if r.Kind == "told" && r.Budget == ms[i].Name && r.Period == ms[i].Period.Key {
				ms[i].Told = append(ms[i].Told, r.Board)
			}
		}
	}
	v.Meters = ms
	h.addHolds(ctx, &v, recs)
	h.addSlowed(ctx, &v, recs)
	scoped := func(team, agent string) bool {
		for _, b := range q.Budgets {
			if inScope(b.Scope, team, agent) {
				return true
			}
		}
		return false
	}
	if h.Waits != nil {
		if ws, err := h.Waits(); err == nil {
			for _, w := range ws {
				if !scoped(w.Team, w.Agent) {
					continue
				}
				what := "Waiting for its model provider's limit to reset"
				reset := ""
				if !w.ResetAt.IsZero() {
					reset = w.ResetAt.UTC().Format(time.RFC3339)
				}
				v.Held = append(v.Held, spendHeld{Who: w.Agent, Team: w.Team, State: "provider_limit", What: what, ResetAt: reset, Since: w.StartedAt.UTC().Format(time.RFC3339)})
			}
		}
	}
	if !full {
		return v, nil
	}
	if h.Live != nil {
		if live, err := h.Live(ctx); err == nil {
			for _, s := range live {
				if !reportsNoUsage(s.AgentType) {
					continue
				}
				name, team := s.AgentName, ""
				if s.DisplayName != nil && *s.DisplayName != "" {
					name = *s.DisplayName
				}
				if s.BoardName != nil {
					team = *s.BoardName
				}
				if scoped(team, name) {
					v.NotCounted = append(v.NotCounted, spendNotCounted{Who: name, Team: team, Type: s.AgentType})
				}
			}
		}
	}
	v.Records = recs
	return v, nil
}

// List answers GET /api/spend-queues.
func (h *SpendQueuesHandler) List(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	allowed, team := h.canRead(r)
	if !allowed {
		routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can read spend queues")
		return
	}
	views, err := h.views(r.Context(), false)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the spend queues")
		return
	}
	if team != "" {
		filtered := make([]SpendQueueView, 0, len(views))
		for _, v := range views {
			if ownTeamBudgets(v.Budgets, team) {
				filtered = append(filtered, v)
			}
		}
		views = filtered
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"queues": views})
}

func (h *SpendQueuesHandler) views(ctx context.Context, full bool) ([]SpendQueueView, error) {
	qs, err := h.B.ListSpendQueues(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]SpendQueueView, 0, len(qs))
	for _, q := range qs {
		v, err := h.view(ctx, q, full)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, nil
}

// Show answers GET /api/spend-queues/{name}.
func (h *SpendQueuesHandler) Show(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	allowed, team := h.canRead(r)
	if !allowed {
		routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can read spend queues")
		return
	}
	q, err := h.B.GetSpendQueue(r.Context(), chi.URLParam(r, "name"))
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the spend queue")
		return
	}
	if q == nil {
		routekit.ErrNotFound(w, "no spend queue named "+chi.URLParam(r, "name"))
		return
	}
	if team != "" && !ownTeamBudgets(q.Budgets, team) {
		routekit.WriteError(w, http.StatusForbidden, "own_team_only", "this queue has a budget beyond your team ("+team+"): only the Operator reads it")
		return
	}
	v, err := h.view(r.Context(), *q, true)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the token use")
		return
	}
	routekit.WriteJSON(w, http.StatusOK, v)
}

// canRead reports whether the caller may read spend queues (Operator: all, team == "";
// registered Orchestrator: own team's queues only, team != ""; regular agent: denied).
func (h *SpendQueuesHandler) canRead(r *http.Request) (allowed bool, team string) {
	actor := routekit.CallerActor(r)
	if actor.IsOperator() {
		return true, ""
	}
	if cloud.Tunneled(r) && routekit.HubOwnerRequest(r).Owner { // the Hub owner reads as the Operator does, as for the deploys queues
		return true, ""
	}
	if actor.Kind == routekit.ActorToken && actor.Session != "" && h.B != nil {
		if is, err := h.B.SessionIsRegisteredOrchestrator(r.Context(), actor.Session); err == nil && is {
			if sub, err := h.B.GetSubscriptionBySessionName(r.Context(), actor.Session); err == nil && sub != nil {
				return true, sub.Project
			}
		}
	}
	return false, ""
}

// manager is the Operator (any queue), or a registered Orchestrator (team: its own; it may make only budgets of its own team, spec section 5).
func (h *SpendQueuesHandler) manager(w http.ResponseWriter, r *http.Request) (who, team string, ok bool) {
	actor := routekit.CallerActor(r)
	if actor.IsOperator() {
		return "Operator", "", true
	}
	if actor.Kind == routekit.ActorToken && actor.Session != "" && h.B != nil {
		if is, err := h.B.SessionIsRegisteredOrchestrator(r.Context(), actor.Session); err == nil && is {
			if sub, err := h.B.GetSubscriptionBySessionName(r.Context(), actor.Session); err == nil && sub != nil {
				return sub.SubscriberID, sub.Project, true // the actor has no member name on this route (#25020)
			}
		}
	}
	routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can make, change or remove a spend queue")
	return "", "", false
}

// spendDefinition is the PUT body: the queue's definition document in the shared shape (spec section 1), which is what GET /api/queues/{name} gives back for a spend queue.
type spendDefinition struct {
	Name        string            `json:"name"`
	Type        string            `json:"type"`
	Description string            `json:"description"`
	Teams       []string          `json:"teams"`
	Movers      []string          `json:"movers"`
	Words       map[string]string `json:"words"`
	Limits      struct {
		Budgets []board.SpendBudget `json:"budgets"`
	} `json:"limits"`
	Stages []board.SpendStage `json:"stages"`
	Done   struct {
		Reset string `json:"reset"`
	} `json:"done"`
}

// Put answers PUT /api/spend-queues/{name}: 201 when it made the queue, 200 when it replaced one. An unknown field is refused by name.
func (h *SpendQueuesHandler) Put(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	who, team, ok := h.manager(w, r)
	if !ok {
		return
	}
	name := chi.URLParam(r, "name")
	var d spendDefinition
	r.Body = http.MaxBytesReader(w, r.Body, 65536)
	if err := routekit.DecodeJSONStrict(r, &d); err != nil {
		routekit.ErrBadRequest(w, "the definition: "+strings.TrimPrefix(err.Error(), "json: "))
		return
	}
	if d.Type != "" && d.Type != "spend" {
		routekit.ErrBadRequest(w, "type: this route makes spend queues; a "+d.Type+" queue has its own")
		return
	}
	if d.Name != "" && d.Name != name {
		routekit.ErrBadRequest(w, "name: the document names "+d.Name+" but the address names "+name)
		return
	}
	if team != "" {
		if !ownTeamBudgets(d.Limits.Budgets, team) {
			routekit.WriteError(w, http.StatusForbidden, "own_team_only", "an Orchestrator makes budgets for its own team ("+team+") only; a budget for everything or another team is the Operator's")
			return
		}
		// Replacing a queue that exists is held to Delete's rule: every budget it holds now must be the caller's own team's, or an own-team body would take over the Operator's or another team's queue.
		cur, err := h.B.GetSpendQueue(r.Context(), name)
		if err != nil {
			routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the spend queue")
			return
		}
		if cur != nil && !ownTeamBudgets(cur.Budgets, team) {
			routekit.WriteError(w, http.StatusForbidden, "own_team_only", "this queue has a budget beyond your team ("+team+"): only the Operator changes it")
			return
		}
	}
	if clash := h.nameTaken(r.Context(), name); clash != "" {
		routekit.WriteError(w, http.StatusConflict, "name_taken", "a "+clash+" queue is already named "+name+": queue names are unique across types")
		return
	}
	if !h.goalsAreTheirTeams(w, r, d.Limits.Budgets) {
		return
	}
	for _, st := range d.Stages { // a cheaper model must be one its kind of agent runs (task #24847): a Claude agent is never told to run a GPT model
		for kind, model := range st.Model {
			if err := hooks.ValidateAgentModel(kind, model); err != nil {
				routekit.ErrBadRequest(w, "slowed's model for "+kind+": "+err.Error())
				return
			}
		}
	}
	q := board.SpendQueue{Name: name, Description: d.Description, Teams: d.Teams, Movers: d.Movers, Words: d.Words, Budgets: d.Limits.Budgets, Stages: d.Stages, Reset: d.Done.Reset, CreatedBy: who}
	q.Pending = team != "" && (q.Slows() || q.Holds() || q.Asks()) // slice 12: a switch of model too; an Orchestrator's hold, or its question to the Operator, waits for the Operator (open question 5; Security's SHOULD on task #24845: a queue that only asks would put questions in Needs you unapproved); the Operator's own is approved by being made
	prev, _ := h.B.GetSpendQueue(r.Context(), name)
	out, created, err := h.B.PutSpendQueue(r.Context(), q)
	if err != nil {
		if errors.Is(err, board.ErrSpendInvalid) {
			routekit.ErrBadRequest(w, strings.TrimPrefix(err.Error(), board.ErrSpendInvalid.Error()+": "))
			return
		}
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not store the spend queue")
		return
	}
	h.forgetMatches()
	h.closeApprovalAsks(r.Context(), prev, "the queue changed: this question no longer names it")
	if out.Pending {
		h.askApproval(r.Context(), team, *out)
	}
	v, _ := h.view(r.Context(), *out, false)
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	routekit.WriteJSON(w, status, map[string]any{"queue": v, "created": created, "understood": spendUnderstood(*out)})
}

// nameTaken is the type of another queue that already has the name ("" when none does).
func (h *SpendQueuesHandler) nameTaken(ctx context.Context, name string) string {
	if h.Taken == nil {
		return ""
	}
	return h.Taken(ctx, name)
}

// spendUnderstood says in one line what Coral understood, so an agent that made a queue can check it without opening the dashboard (spec section 5).
func spendUnderstood(q board.SpendQueue) string {
	parts := make([]string, 0, len(q.Budgets))
	for _, b := range q.Budgets {
		who := "everything"
		switch b.Scope.Kind() {
		case "team":
			who = "team " + b.Scope.Team
		case "agent":
			who = b.Scope.Agent + " of " + b.Scope.Team
		case "goal":
			who = fmt.Sprintf("goal #%d of team %s", b.Scope.Goal, b.Scope.Team)
		}
		parts = append(parts, fmt.Sprintf("%s %s per %s for %s", spendAmount(b.Amount, b.Unit), b.Unit, b.Per, who))
	}
	s := strings.Join(parts, "; ")
	if at := q.TellAt(); at > 0 {
		s += fmt.Sprintf(". At %d%% the Orchestrators are told once per period", at)
	}
	if st := q.Stage("slowed"); st != nil {
		s += ". " + slowWords(st)
	}
	if at := q.StageAt("waiting"); at > 0 {
		s += fmt.Sprintf(". At %d%% new work in its scope waits (a running turn is never cut off)", at)
	}
	if st := q.Stage("asked"); st != nil {
		s += fmt.Sprintf(". At %d%% the Operator is asked once per period: %s", st.At, offerWords(st.Offer))
	}
	for _, b := range q.Budgets {
		for _, m := range b.Match {
			s += fmt.Sprintf(". A command with %q counts an estimated %s in %s before it runs", m.Words, spendAmount(m.Amount, "usd"), b.Name)
			if q.Holds() {
				s += ", and waits when that budget is used up"
			}
		}
	}
	if q.Pending {
		var gated []string
		for _, g := range []struct {
			on   bool
			word string
		}{{q.Slows(), "slowed"}, {q.Holds(), "waiting"}, {q.Asks(), "asked"}} {
			if g.on {
				gated = append(gated, g.word)
			}
		}
		if len(gated) == 1 {
			s += ". The " + gated[0] + " stage starts when the Operator approves this queue in Needs you"
		} else if len(gated) > 1 {
			s += ". The " + strings.Join(gated[:len(gated)-1], ", ") + " and " + gated[len(gated)-1] + " stages start when the Operator approves this queue in Needs you"
		}
	}
	if q.Slows() {
		return s + "."
	}
	if q.Holds() || q.Stage("asked") != nil {
		return s + ". No model is switched."
	}
	return s + ". Nothing is held, switched or asked."
}

// spendFigure is an amount with its unit, for a sentence: $20.00, or 820K tokens.
func spendFigure(v float64, unit string) string {
	if unit == "usd" {
		return spendAmount(v, unit)
	}
	return spendAmount(v, unit) + " " + unit
}

func spendAmount(v float64, unit string) string {
	if unit == "usd" {
		return fmt.Sprintf("$%.2f", v)
	}
	switch {
	case v >= 1e6:
		return strings.TrimSuffix(strings.TrimSuffix(fmt.Sprintf("%.1f", v/1e6), "0"), ".") + "M"
	case v >= 1e3:
		return strings.TrimSuffix(strings.TrimSuffix(fmt.Sprintf("%.1f", v/1e3), "0"), ".") + "K"
	}
	return fmt.Sprintf("%.0f", v)
}

// ownTeamBudgets: every budget is scoped to the team (an Orchestrator's own); a budget for everything or another team is the Operator's.
func ownTeamBudgets(budgets []board.SpendBudget, team string) bool {
	for _, b := range budgets {
		if b.Scope.All || b.Scope.Team != team {
			return false
		}
	}
	return true
}

// Delete answers DELETE /api/spend-queues/{name}.
func (h *SpendQueuesHandler) Delete(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	_, team, ok := h.manager(w, r)
	if !ok {
		return
	}
	name := chi.URLParam(r, "name")
	q, err := h.B.GetSpendQueue(r.Context(), name)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the spend queue")
		return
	}
	if q == nil {
		routekit.ErrNotFound(w, "no spend queue named "+name)
		return
	}
	if team != "" && !ownTeamBudgets(q.Budgets, team) {
		routekit.WriteError(w, http.StatusForbidden, "own_team_only", "this queue has a budget beyond your team ("+team+"): only the Operator removes it")
		return
	}
	h.forgetMatches()
	h.closeApprovalAsks(r.Context(), q, "the queue was removed")
	if _, err := h.B.DeleteSpendQueue(r.Context(), name); err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not remove the spend queue")
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"removed": name})
}

// Tell is one look of tell_orchestrator: every budget past its told share is told, once per period, on each board it covers, to the board's Orchestrators. A notice that cannot be posted is
// taken back and tried at the next look. It returns how many notices it posted.
func (h *SpendQueuesHandler) Tell(ctx context.Context) int {
	qs, err := h.B.ListSpendQueues(ctx)
	if err != nil {
		return 0
	}
	sent := 0
	for _, q := range qs {
		tellAt, asks := q.TellAt(), q.Stage("asked")
		if tellAt == 0 && asks == nil {
			continue
		}
		ms, err := h.meters(ctx, q)
		if err != nil {
			continue
		}
		for _, m := range ms {
			if asks != nil && !q.Pending && m.Share >= asks.At && h.askOperator(ctx, q, m, *asks) {
				sent++
			}
			if tellAt == 0 || m.Share < tellAt {
				continue
			}
			for _, b := range m.Boards {
				fresh, err := h.B.RecordSpendTold(ctx, q.Name, m.Name, m.Period.Key, b, m.Used)
				if err != nil || !fresh {
					continue
				}
				if _, err := h.postSpendNotice(ctx, b, h.tellText(ctx, b, q, m)); err != nil {
					_ = h.B.ForgetSpendTold(ctx, q.Name, m.Name, m.Period.Key, b)
					continue
				}
				sent++
			}
		}
	}
	return sent
}

func (h *SpendQueuesHandler) tellText(ctx context.Context, project string, q board.SpendQueue, m SpendMeter) string {
	to := ""
	if subs, err := h.B.ListSubscribers(ctx, project); err == nil {
		for _, s := range subs {
			if s.CanPeek != 0 && s.SubscriberID != "" {
				to += "@" + s.SubscriberID + " "
			}
		}
	}
	names := h.B.BoardMentionNames(ctx, project)
	quote := func(s string) string { return board.DefuseMentions(clitext.Clean(s), names) }
	held := "Nothing is held: this is a notice, once " + m.Period.Word + "."
	if at := q.StageAt("waiting"); at > 0 && !q.Pending {
		held = fmt.Sprintf("At %d%% new work in its scope waits; a running turn is never cut off. This notice comes once %s.", at, m.Period.Word)
	}
	return fmt.Sprintf("%s[Coral spend] The budget \"%s\" (%s) is at %d%% %s: %s of %s %s. %s",
		to, quote(m.Name), quote(q.Name), m.Share, m.Period.Word, spendAmount(m.Used, m.Unit), spendAmount(m.Amount+m.Added, m.Unit), m.Unit, held)
}

// postSpendNotice posts a spend notice whose quoted names already went through board.DefuseMentions in tellText: it is stored as given, because cleaning it again would remove the
// zero-width spaces that defuse them (the notice census, #9265). The live @tags are the board's Orchestrators, written from its subscriber list.
func (h *SpendQueuesHandler) postSpendNotice(ctx context.Context, project, text string) (*board.Message, error) {
	return h.B.PostSystemDefusedMessage(ctx, project, "Coral Spend", text, nil)
}

// Run looks every interval (a minute when 0) until ctx ends: a budget is counted at most a minute late (spec section 4.1).
func (h *SpendQueuesHandler) Run(ctx context.Context, every time.Duration) {
	if every <= 0 {
		every = time.Minute
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			h.Tell(ctx)
		}
	}
}

// Register mounts the spend queues' routes on r (task #24844); a paid call is the agent's own, by its token (task #24846).
func (h *SpendQueuesHandler) Register(r chi.Router) {
	r.Get("/api/spend-queues", h.List)
	r.Get("/api/spend-queues/{name}", h.Show)
	r.Put("/api/spend-queues/{name}", h.Put)
	r.Delete("/api/spend-queues/{name}", h.Delete)
	r.Post("/api/spend-queues/{name}/spend", h.RecordPaid)
}
