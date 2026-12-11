package queueroutes

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// Spend queues, slice 11 (task #24846, queues spec section 4.2): paid calls. Coral cannot see a call to a paid service, so the agent says so, or a budget prices the command:
//
//	POST /api/spend-queues/{name}/spend   {amount, unit, what, ask}: record one paid call of the caller (coral-board queues spend). With ask (coral-board queues spend --wait), nothing is
//	                                      recorded when a budget it counts in has no room for it: 409 no_room, and the CLI waits for room. Without ask the call is recorded, as it already happened.
//
// A paid call counts in every budget of the queue whose scope and unit are its own: the caller is the agent its token names (its team and its name), or the Operator, never a name the body claims.
//
// By itself: a usd budget's match ({words, amount}) prices a command. The shell hook (pending_tool.go) asks PaidMatch before a Bash call runs: a matched command is recorded with the matched words, never the
// command line (it holds secrets), and is held when its budget has reached the queue's waiting stage, with the hold_new_work words. Any error lets the command run, as the resource hook does.

// maxPaidReportShare: one agent's paid report is at most 1/maxPaidReportShare of the largest budget it counts in.
const maxPaidReportShare = 4

// paidIn is what the queue's paid calls since the budget's period start add to it: its unit, its scope (a goal's budget counts model tokens only). The calls are read summed
// by team, agent and unit (one row per agent, task #24961), once per period start.
func (h *SpendQueuesHandler) paidIn(ctx context.Context, read map[string][]board.SpendPaidSum, q board.SpendQueue, b board.SpendBudget, since string) (float64, error) {
	if h.B == nil || b.Scope.Goal > 0 {
		return 0, nil
	}
	sums, done := read[since]
	if !done {
		var err error
		if sums, err = h.B.SpendPaidSums(ctx, q.Name, since); err != nil {
			return 0, err
		}
		read[since] = sums
	}
	sum := 0.0
	for _, r := range sums {
		if r.Unit == b.Unit && inScope(b.Scope, r.Board, r.Agent) {
			sum += r.Amount
		}
	}
	return sum, nil
}

// paidCaller is who a paid call is of: an agent by its token (its team and its name there), or the Operator (no team: only a budget of everything counts it).
func (h *SpendQueuesHandler) paidCaller(r *http.Request) (team, agent string, ok bool) {
	actor := routekit.CallerActor(r)
	if actor.IsOperator() {
		return "", board.OperatorName, true
	}
	if actor.Kind == routekit.ActorToken && actor.Session != "" && h.B != nil {
		if sub, err := h.B.GetSubscriptionBySessionName(r.Context(), actor.Session); err == nil && sub != nil {
			return sub.Project, sub.SubscriberID, true
		}
	}
	return "", "", false
}

type spendPaidBody struct {
	Amount float64 `json:"amount"`
	Unit   string  `json:"unit"`
	What   string  `json:"what"`
	Ask    bool    `json:"ask"`
	// SubscriberID is what coral-board's posts may carry; it is never read: the call is the token's agent's
	SubscriberID string `json:"subscriber_id"`
}

// spendPaidCount is one budget a paid call counts in, after it.
type spendPaidCount struct {
	Budget string  `json:"budget"`
	Used   float64 `json:"used"`
	Amount float64 `json:"amount"` // with what was added this period
	Unit   string  `json:"unit"`
	Share  int     `json:"share"`
	Word   string  `json:"word"`
	UsedUp bool    `json:"used_up"`
}

// RecordPaid answers POST /api/spend-queues/{name}/spend.
func (h *SpendQueuesHandler) RecordPaid(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	team, agent, ok := h.paidCaller(r)
	if !ok {
		routekit.WriteError(w, http.StatusForbidden, "agent_only", "a paid call is recorded by the agent that made it, with its own token, or by the Operator")
		return
	}
	var body spendPaidBody
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := routekit.DecodeJSONStrict(r, &body); err != nil {
		routekit.ErrBadRequest(w, "the paid call: "+strings.TrimPrefix(err.Error(), "json: "))
		return
	}
	body.Unit = strings.TrimSpace(body.Unit)
	if body.Unit == "" {
		body.Unit = "usd"
	}
	if body.Unit != "usd" && body.Unit != "tokens" {
		routekit.ErrBadRequest(w, "unit is usd or tokens")
		return
	}
	if !(body.Amount > 0) || body.Amount > 1e9 {
		routekit.ErrBadRequest(w, "amount is what the call cost, a number above 0")
		return
	}
	what := clitext.Clean(strings.Join(strings.Fields(body.What), " "))
	if what == "" || !board.ValidLabel(what, 120) {
		routekit.ErrBadRequest(w, "what: what the call was for, in plain words of at most 120 characters (never a command line or a key)")
		return
	}
	q, err := h.B.GetSpendQueue(r.Context(), chi.URLParam(r, "name"))
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the spend queue")
		return
	}
	if q == nil {
		routekit.WriteError(w, http.StatusNotFound, "not_found", "there is no spend queue of that name: coral-board queues list --type spend")
		return
	}
	ms, err := h.meters(r.Context(), *q)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not measure the spend queue")
		return
	}
	var counts []spendPaidCount
	var full *SpendMeter
	most := 0.0 // the largest budget the call counts in: one report is never more than a quarter of it (tasks #24961, #24967)
	for i := range ms {
		m := &ms[i]
		if m.Unit != body.Unit || m.Scope.Goal > 0 || !inScope(m.Scope, team, agent) || (team != "" && len(q.Teams) > 0 && !containsString(q.Teams, team)) {
			continue
		}
		after, amount := m.Used+body.Amount, m.Amount+m.Added
		most = math.Max(most, amount)
		c := spendPaidCount{Budget: m.Name, Used: after, Amount: amount, Unit: m.Unit, Word: m.Period.Word, UsedUp: after >= amount}
		if amount > 0 {
			c.Share = int(after / amount * 100)
		}
		if after > amount && full == nil {
			full = m
		}
		counts = append(counts, c)
	}
	who := "the Operator"
	if team != "" {
		who = fmt.Sprintf("%s of %s", agent, team)
	}
	if len(counts) == 0 {
		routekit.WriteError(w, http.StatusUnprocessableEntity, "no_budget", fmt.Sprintf("no budget of %q counts %s for %s: nothing was recorded", q.Name, body.Unit, who))
		return
	}
	// One report is at most a quarter of the largest budget it counts in (task #24967): a report as large as a budget could fill it alone and hold every team's new work.
	if limit := most / maxPaidReportShare; team != "" && body.Amount > limit {
		routekit.WriteError(w, http.StatusUnprocessableEntity, "too_large", fmt.Sprintf("too large: a paid call of %s is more than one report may be: a quarter of the largest budget of %q it counts in (%s), so %s. Nothing was recorded. A call that big is the Operator's to record.",
			spendFigure(body.Amount, body.Unit), q.Name, spendFigure(most, body.Unit), spendFigure(limit, body.Unit)))
		return
	}
	if team != "" {
		n, err := h.B.SpendPaidReports(r.Context(), team, agent, h.now().Add(-24*time.Hour).UTC().Format(time.RFC3339))
		if err != nil {
			routekit.WriteError(w, http.StatusInternalServerError, "", "could not count the paid calls")
			return
		}
		if n >= board.MaxPaidReportsPerDay {
			httputil.WriteActionLimit(w, 3600, "too_many", fmt.Sprintf( // a per-agent cap, not an overloaded server: marked so the dashboard's pollers keep going (#3434)
				"too many: %s has reported %d paid calls in the last 24 hours, the most Coral takes from one agent. Nothing was recorded. Report fewer, larger calls, or ask the Orchestrator to price the command with a budget's match.", who, n))
			return
		}
	}
	if body.Ask && full != nil {
		routekit.WriteErrorWith(w, http.StatusConflict, fmt.Sprintf("no room: %q (%s) has used %s of %s %s, and this call is %s. Nothing was recorded. It starts again %s, or the Operator adds to it.",
			clitext.Clean(full.Name), clitext.Clean(q.Name), spendAmount(full.Used, full.Unit), spendFigure(full.Amount+full.Added, full.Unit), full.Period.Word, spendFigure(body.Amount, body.Unit), startsAgain(full.Per)), map[string]any{"ok": false, "code": "no_room", "queue": q.Name, "budget": full.Name})
		return
	}
	id, err := h.B.RecordSpendPaid(r.Context(), q.Name, team, agent, body.Amount, body.Unit, what, "", h.now())
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not record the paid call")
		return
	}
	usedUp := false
	for _, c := range counts {
		usedUp = usedUp || c.UsedUp
	}
	routekit.WriteJSON(w, http.StatusCreated, map[string]any{"ok": true, "id": id, "queue": q.Name, "budgets": counts, "used_up": usedUp})
}

// paidMatchTTL is how long the shell hook trusts its list of the queues that price commands; Put, Delete and an approval forget it at once.
const paidMatchTTL = 15 * time.Second

// matchQueues are the spend queues with a match, read at most once per paidMatchTTL (the hook asks before every shell call).
func (h *SpendQueuesHandler) matchQueues(ctx context.Context) []board.SpendQueue {
	h.matchMu.Lock()
	defer h.matchMu.Unlock()
	if !h.matchAt.IsZero() && time.Since(h.matchAt) < paidMatchTTL {
		return h.matchQs
	}
	qs, err := h.B.ListSpendQueues(ctx)
	if err != nil {
		return h.matchQs
	}
	h.matchQs = h.matchQs[:0:0]
	for _, q := range qs {
		if q.Matches() {
			h.matchQs = append(h.matchQs, q)
		}
	}
	h.matchAt = time.Now()
	return h.matchQs
}

// forgetMatches makes the hook read the queues again at its next call.
func (h *SpendQueuesHandler) forgetMatches() {
	h.matchMu.Lock()
	h.matchAt = time.Time{}
	h.matchMu.Unlock()
}

// PaidActive says whether a budget prices commands: when none does, the hook reads no command for spend.
func (h *SpendQueuesHandler) PaidActive(ctx context.Context) bool {
	return h != nil && h.B != nil && len(h.matchQueues(ctx)) > 0
}

// PaidMatch is the shell hook's look at a command an agent of team is about to run: refuse is the text it is held with ("" to let it run), and record, when not nil, counts it once it is let run (one
// paid call per queue, at the first match of a budget in the agent's scope). Never the command: the record names the matched words.
func (h *SpendQueuesHandler) PaidMatch(ctx context.Context, team, agent, command string) (refuse string, record func()) {
	if h == nil || h.B == nil || team == "" || agent == "" {
		return "", nil
	}
	type paid struct {
		queue, words string
		amount       float64
	}
	var todo []paid
	for _, q := range h.matchQueues(ctx) {
		if len(q.Teams) > 0 && !containsString(q.Teams, team) {
			continue
		}
		for _, b := range q.Budgets {
			if len(b.Match) == 0 || !inScope(b.Scope, team, agent) {
				continue
			}
			words := make([]string, len(b.Match))
			for i, m := range b.Match {
				words[i] = m.Words
			}
			pattern, hit := resources.MatchCommand(command, words)
			if !hit {
				continue
			}
			amount := 0.0
			for _, m := range b.Match {
				if m.Words == pattern {
					amount = m.Amount
					break
				}
			}
			if at := q.StageAt("waiting"); at > 0 && !q.Pending {
				ms, err := h.meters(ctx, q)
				if err != nil {
					slog.Warn("spend match: the budget could not be measured; the command runs", "queue", q.Name, "error", err)
					break
				}
				for _, m := range ms {
					if m.Name == b.Name && m.Share >= at {
						return fmt.Sprintf("Coral did not run this command: %s This command is a paid call: %q counts an estimated %s in it.", holdWords(q, m), pattern, spendAmount(amount, "usd")), nil
					}
				}
			}
			todo = append(todo, paid{queue: q.Name, words: pattern, amount: amount})
			break // one paid call per queue
		}
	}
	if len(todo) == 0 {
		return "", nil
	}
	return "", func() {
		for _, p := range todo {
			if _, err := h.B.RecordSpendPaid(context.WithoutCancel(ctx), p.queue, team, agent, p.amount, "usd", p.words, board.PaidMatched, h.now()); err != nil {
				slog.Warn("spend match: the paid call was not recorded", "queue", p.queue, "error", err)
			}
		}
	}
}
