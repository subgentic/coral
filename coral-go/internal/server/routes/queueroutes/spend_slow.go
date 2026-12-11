package queueroutes

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"strings"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
)

// Spend queues, slice 12 (task #24847, queues spec section 4.1): cheaper_model, so work slows before it stops.
//
// At the slowed stage's share, an agent in the budget's scope is switched to the stage's model for its kind ({claude: claude-haiku-5-5}) when its current task ends and before its next one
// starts: Coral looks at its next coral-board task claim. A Claude agent that is awake is switched live, between turns, with the Operator's own checked switch; another kind (or one asleep) gets the
// model at its next start. An agent of a kind the stage does not name is not switched. Each switch is recorded once per agent, budget and period, with the model it ran before.
//
// It goes back at its first claim once the budget no longer slows it (the next period, or an amount the Operator added), to the model it ran before; an agent whose model someone changed since
// is left as it is. The budget's approval is the Operator's standing yes: an Orchestrator's queue that slows waits for it in Needs you (open question 5), and an Operator's is approved by being made.
// Any error lets the claim go on, as the holds do: a budget never stops work because Coral could not read it.

// spendAgent is the live session of the agent of team, or nil.
func (h *SpendQueuesHandler) spendAgent(ctx context.Context, team, agent string) *store.LiveSession {
	if h.Live == nil || team == "" || agent == "" {
		return nil
	}
	ls, err := h.Live(ctx)
	if err != nil {
		return nil
	}
	for i := range ls {
		s := &ls[i]
		if s.IsArchived == 0 && ptr.Value(s.BoardName) == team && (ptr.Value(s.DisplayName) == agent || (ptr.Value(s.DisplayName) == "" && s.AgentName == agent)) {
			return s
		}
	}
	return nil
}

// SlowCheck is cheaper_model at a claim that takes a task: the agent goes back from a switch whose budget no longer slows it, then is switched by the first budget that slows it now.
func (h *SpendQueuesHandler) SlowCheck(ctx context.Context, team, agent string) {
	if h == nil || h.B == nil || h.SwitchModel == nil {
		return
	}
	qs, err := h.B.ListSpendQueues(ctx)
	if err != nil {
		return
	}
	open, err := h.B.SpendSlowedOf(ctx, team, agent)
	if err != nil {
		return
	}
	slows := false
	for _, q := range qs {
		slows = slows || (q.Slows() && !q.Pending)
	}
	if !slows && len(open) == 0 {
		return // no budget slows anyone and nobody is to go back: nothing more is read
	}
	byName := map[string]board.SpendQueue{}
	for _, q := range qs {
		byName[q.Name] = q
	}
	meters := map[string][]SpendMeter{}
	measure := func(q board.SpendQueue) []SpendMeter {
		ms, done := meters[q.Name]
		if !done {
			ms, err = h.meters(ctx, q)
			if err != nil {
				slog.Warn("cheaper model: the budget could not be measured", "queue", q.Name, "error", err)
			}
			meters[q.Name] = ms
		}
		return ms
	}
	// slowing says whether the queue's budget slows the agent now (nil meter: it does not).
	slowing := func(q board.SpendQueue, budget string) *SpendMeter {
		at := q.StageAt("slowed")
		if at == 0 || q.Pending || (len(q.Teams) > 0 && !containsString(q.Teams, team)) {
			return nil
		}
		for _, m := range measure(q) {
			if m.Name == budget && m.Scope.Goal == 0 && inScope(m.Scope, team, agent) && m.Share >= at {
				c := m
				return &c
			}
		}
		return nil
	}
	ls := h.spendAgent(ctx, team, agent)
	carry := map[string]string{} // queue/budget: the model the agent ran before a switch that a new period keeps
	for _, r := range open {
		q, ok := byName[r.Queue]
		if ok {
			if m := slowing(q, r.Budget); m != nil {
				if m.Period.Key == r.Period {
					continue // still slowed this period
				}
				// a new period that slows it again: no going back and forth; its model before the first switch is kept for the next
				if _, err := h.B.RecordSpendRestored(ctx, r, "", r.Model, h.now()); err == nil {
					carry[r.Queue+"/"+r.Budget] = r.What
				}
				continue
			}
		}
		if ls == nil {
			continue // asleep and gone, or not on this computer: it goes back at a later claim
		}
		now := ptr.Value(ls.Model)
		if now != r.Model {
			slog.Info("cheaper model: the agent's model was changed since; it is left as it is", "agent", agent, "team", team, "model", now)
		} else if _, err := h.SwitchModel(ctx, ls.SessionID, r.What); err != nil {
			slog.Warn("cheaper model: the agent could not go back", "agent", agent, "team", team, "model", r.What, "error", err)
			continue
		}
		if _, err := h.B.RecordSpendRestored(ctx, r, r.What, now, h.now()); err != nil {
			slog.Warn("cheaper model: going back not recorded", "agent", agent, "error", err)
		}
	}
	if !slows || ls == nil {
		return
	}
	for _, q := range qs {
		if !q.Slows() {
			continue
		}
		st := q.Stage("slowed")
		to := st.Model[ls.AgentType]
		if to == "" {
			continue // the stage names no cheaper model for this kind of agent
		}
		for _, b := range q.Budgets {
			m := slowing(q, b.Name)
			if m == nil {
				continue
			}
			from := ptr.Value(ls.Model)
			if was, ok := carry[q.Name+"/"+b.Name]; ok {
				from = was
			}
			first, err := h.B.RecordSpendSlowed(ctx, q.Name, b.Name, m.Period.Key, team, agent, from, to, h.now())
			if err != nil || !first {
				return // recorded already this period (it was switched), or the record failed: switch nothing twice
			}
			if ptr.Value(ls.Model) != to { // on it already (a new period that keeps it slowed): nothing to type
				if _, err := h.SwitchModel(ctx, ls.SessionID, to); err != nil {
					slog.Warn("cheaper model: the agent could not be switched", "agent", agent, "team", team, "model", to, "error", err)
				}
			}
			return // one switch per claim
		}
	}
}

// addSlowed puts in the view the agents a budget slows this period: those switched (Cheaper model) and those in its scope not switched yet (Cheaper model next: at their next task).
func (h *SpendQueuesHandler) addSlowed(ctx context.Context, v *SpendQueueView, recs []board.SpendRecord) {
	st := v.Stage("slowed")
	if st == nil || v.Pending {
		return
	}
	waiting := map[string]bool{}
	for _, held := range v.Held {
		waiting[held.Team+"/"+held.Who] = true
	}
	var live []store.LiveSession
	if h.Live != nil {
		live, _ = h.Live(ctx)
	}
	for _, m := range v.Meters {
		if m.Scope.Goal > 0 || m.Share < st.At {
			continue
		}
		switched, since := map[string]bool{}, ""
		for _, r := range recs {
			if r.Kind != "slowed" || r.Budget != m.Name || r.Period != m.Period.Key {
				continue
			}
			switched[r.Board+"/"+r.Agent] = true
			if since == "" || r.At < since {
				since = r.At
			}
			if waiting[r.Board+"/"+r.Agent] {
				continue
			}
			v.Held = append(v.Held, spendHeld{Who: r.Agent, Team: r.Board, State: "slowed", Budget: m.Name, Word: m.Period.Word, What: "Its next task starts on the cheaper model", Model: r.Model, Since: r.At})
		}
		var next []spendHeld
		for _, s := range live {
			team, who := ptr.Value(s.BoardName), ptr.Value(s.DisplayName)
			if who == "" {
				who = s.AgentName
			}
			key := team + "/" + who
			if s.IsArchived == 1 || team == "" || st.Model[s.AgentType] == "" || switched[key] || waiting[key] || !inScope(m.Scope, team, who) || (len(v.Teams) > 0 && !containsString(v.Teams, team)) {
				continue
			}
			switched[key] = true // one row per agent, whichever session it has
			next = append(next, spendHeld{Who: who, Team: team, State: "slowed_next", Budget: m.Name, Word: m.Period.Word, What: "Nothing yet: its running task finishes first", Model: st.Model[s.AgentType], Since: since})
		}
		sort.Slice(next, func(i, j int) bool { return next[i].Team+"/"+next[i].Who < next[j].Team+"/"+next[j].Who })
		v.Held = append(v.Held, next...)
	}
}

// slowWords is the slowed stage in one sentence: what it does, the models, and when it goes back.
func slowWords(st *board.SpendStage) string {
	kinds := make([]string, 0, len(st.Model))
	for k := range st.Model {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	models := make([]string, 0, len(kinds))
	for _, k := range kinds {
		models = append(models, fmt.Sprintf("%s agents on %s", k, st.Model[k]))
	}
	return fmt.Sprintf("At %d%% new tasks start on the cheaper model: %s (a Claude agent is switched between tasks; another kind at its next start), and it goes back at the next period", st.At, strings.Join(models, ", "))
}
