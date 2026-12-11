package queueroutes

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// Spend queues, slice 10 (task #24845, queues spec section 4.1): what a budget does when it is used up.
//
//   - hold_new_work (the waiting stage): coral-board task claim answers "this budget is used up, your place is kept" for an agent in the budget's scope, and an Orchestrator's wake or launch of one is
//     refused with the same words. A goal's budget passes over the goal's tasks and offers the agent its next other task. The agent keeps its place: nothing is taken from it, and a turn that is running
//     is never cut off (open question 3). Each held agent is recorded once per budget and period, so the view lists it as Waiting, with the task that waits.
//   - ask_operator (the asked stage): one question in Needs you per budget and period, with the offers the definition names: add an amount for this period, or let it wait.
//   - An Orchestrator's queue that holds new work waits for the Operator's approval in Needs you (open question 5): until then it tells, and its waiting and asked stages do not apply.
//
// A queue that names teams holds only agents of those teams (Security, task #24844 INFO 3); an Orchestrator's queue only ever has budgets of its own team.

// spendAsk is the Operator's open question about a budget, as the view offers it.
type spendAsk struct {
	Board     string           `json:"board"`
	MessageID int64            `json:"message_id"`
	Buttons   []spendAskButton `json:"buttons"`
}

type spendAskButton struct {
	ID    int64  `json:"id"`
	Label string `json:"label"`
}

// SpendHold is a budget that holds an agent's new work now.
type SpendHold struct {
	Queue, Budget, Period, Word, Team string
	Goal                              int64 // a goal's budget: only the goal's tasks wait
	Words                             string
}

// SpendRefusal is a claim, wake or launch refused because a budget is used up: the words the agent reads, and the budget.
type SpendRefusal struct {
	Words  string
	Queue  string
	Budget string
}

// holdWords are the words a held agent reads: the spec's sentence, then which budget and when it starts again.
func holdWords(q board.SpendQueue, m SpendMeter) string {
	return fmt.Sprintf("this budget is used up, your place is kept: %q (%s) has used %s of %s %s; it starts again %s. A turn that is running is never cut off.",
		clitext.Clean(m.Name), clitext.Clean(q.Name), spendAmount(m.Used, m.Unit), spendFigure(m.Amount+m.Added, m.Unit), m.Period.Word, startsAgain(m.Per))
}

func startsAgain(per string) string {
	switch per {
	case "week":
		return "on Monday"
	case "month":
		return "on the 1st"
	}
	return "at midnight"
}

// holds are the budgets that hold the agent's new work now: those of its own scope (any task), and those of a goal of its team (that goal's tasks only).
func (h *SpendQueuesHandler) holds(ctx context.Context, team, agent string) (mine []SpendHold, goals map[int64]SpendHold) {
	qs, err := h.B.ListSpendQueues(ctx)
	if err != nil {
		return nil, nil
	}
	goals = map[int64]SpendHold{}
	for _, q := range qs {
		at := q.StageAt("waiting")
		if at == 0 || q.Pending || (len(q.Teams) > 0 && !containsString(q.Teams, team)) {
			continue
		}
		ms, err := h.meters(ctx, q)
		if err != nil {
			continue
		}
		for _, m := range ms {
			if m.Share < at {
				continue
			}
			hold := SpendHold{Queue: q.Name, Budget: m.Name, Period: m.Period.Key, Word: m.Period.Word, Team: team, Goal: m.Scope.Goal, Words: holdWords(q, m)}
			switch {
			case m.Scope.Goal > 0:
				if m.Scope.Team == team {
					if _, seen := goals[m.Scope.Goal]; !seen {
						goals[m.Scope.Goal] = hold
					}
				}
			case inScope(m.Scope, team, agent):
				mine = append(mine, hold)
			}
		}
	}
	return mine, goals
}

func containsString(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// ClaimCheck is hold_new_work at a claim: the task the claim should take (the one asked for, or another than a held goal's), or the refusal. With no budget that holds, it answers the request as
// it came, without reading anything else.
func (h *SpendQueuesHandler) ClaimCheck(ctx context.Context, project, agent string, requested int64) (int64, *SpendRefusal) {
	mine, goals := h.holds(ctx, project, agent)
	if len(mine) == 0 && len(goals) == 0 {
		return requested, nil
	}
	candidates, err := h.B.ClaimCandidates(ctx, project, agent, requested)
	if err != nil || len(candidates) == 0 {
		return requested, nil // nothing to claim: the claim answers why, as it does today
	}
	refuse := func(hold SpendHold, taskID int64) (int64, *SpendRefusal) {
		if _, err := h.B.RecordSpendHeld(ctx, hold.Queue, hold.Budget, hold.Period, project, agent, taskID); err != nil {
			slog.Warn("spend hold not recorded", "queue", hold.Queue, "budget", hold.Budget, "error", err)
		}
		words := hold.Words
		if t, err := h.B.GetTask(ctx, project, taskID); err == nil && t != nil {
			words += fmt.Sprintf(" Its next task, #%d %q, waits.", t.ID, clitext.Clean(t.Title))
		}
		return 0, &SpendRefusal{Words: words, Queue: hold.Queue, Budget: hold.Budget}
	}
	if len(mine) > 0 {
		return refuse(mine[0], candidates[0])
	}
	var first *SpendHold
	firstTask := int64(0)
	for _, id := range candidates {
		t, err := h.B.GetTask(ctx, project, id)
		if err != nil || t == nil {
			continue
		}
		if t.GoalID != nil {
			if hold, held := goals[*t.GoalID]; held {
				if first == nil {
					first, firstTask = &hold, id
				}
				if requested > 0 {
					break // the task asked for is a held goal's: no other is taken in its place
				}
				continue
			}
		}
		if requested > 0 || id == candidates[0] {
			return requested, nil // the claim takes what it would have taken
		}
		return id, nil // a held goal's task is passed over: the next other task, by its number
	}
	if first == nil {
		return requested, nil
	}
	return refuse(*first, firstTask)
}

// HeldWords are the words that refuse an Orchestrator's wake or launch of the agent ("" when no budget holds it). A goal's budget holds no agent, only the goal's tasks.
func (h *SpendQueuesHandler) HeldWords(ctx context.Context, team, agent string) string {
	mine, _ := h.holds(ctx, team, agent)
	if len(mine) == 0 {
		return ""
	}
	hold := mine[0]
	if _, err := h.B.RecordSpendHeld(ctx, hold.Queue, hold.Budget, hold.Period, team, agent, 0); err != nil {
		slog.Warn("spend hold not recorded", "queue", hold.Queue, "budget", hold.Budget, "error", err)
	}
	return hold.Words
}

// addHolds puts in the view the agents a budget holds this period, and each budget's open question to the Operator.
func (h *SpendQueuesHandler) addHolds(ctx context.Context, v *SpendQueueView, recs []board.SpendRecord) {
	for i := range v.Meters {
		m := &v.Meters[i]
		at := v.StageAt("waiting")
		holding := at > 0 && !v.Pending && m.Share >= at
		for _, r := range recs {
			if r.Budget != m.Name || r.Period != m.Period.Key {
				continue
			}
			switch r.Kind {
			case "held":
				if !holding {
					continue // the budget was raised, or its period passed: nothing waits on it now
				}
				what := "New work"
				taskID := int64(r.Amount)
				if taskID > 0 {
					if t, err := h.B.GetTask(ctx, r.Board, taskID); err == nil && t != nil {
						what = fmt.Sprintf("Task %q", clitext.Clean(t.Title))
					}
				}
				v.Held = append(v.Held, spendHeld{Who: r.What, Team: r.Board, State: "waiting", Budget: m.Name, Word: m.Period.Word, TaskID: taskID, What: what, Since: r.At})
			case "asked":
				id, err := strconv.ParseInt(r.What, 10, 64)
				if err != nil || id <= 0 || m.Ask != nil {
					continue
				}
				if closed, _ := h.B.AskIsClosed(ctx, r.Board, id); closed {
					continue
				}
				btns, _ := h.B.AskButtonsOf(ctx, r.Board, []int64{id})
				ask := &spendAsk{Board: r.Board, MessageID: id, Buttons: []spendAskButton{}}
				for _, b := range btns[id] {
					if b.State == board.ButtonPending {
						ask.Buttons = append(ask.Buttons, spendAskButton{ID: b.ID, Label: b.Label})
					}
				}
				m.Ask = ask
			}
		}
	}
}

// goalsAreTheirTeams refuses a goal's budget whose goal is not one of the team it names: the budget would count, and hold, another team's work.
func (h *SpendQueuesHandler) goalsAreTheirTeams(w http.ResponseWriter, r *http.Request, budgets []board.SpendBudget) bool {
	for _, b := range budgets {
		if b.Scope.Goal <= 0 || b.Scope.Team == "" || b.Scope.Agent != "" { // a scope the store refuses is left to its words
			continue
		}
		if g, err := h.B.GetGoal(r.Context(), b.Scope.Team, b.Scope.Goal); err != nil || g == nil {
			routekit.ErrBadRequest(w, fmt.Sprintf("%s: the team %s has no goal %d", b.Name, b.Scope.Team, b.Scope.Goal))
			return false
		}
	}
	return true
}

// offerWords says ask_operator's answers in words: "add 500K, or let it wait".
func offerWords(offers []board.SpendOffer) string {
	var parts []string
	for _, o := range offers {
		if o.Wait {
			parts = append(parts, "let it wait")
		} else {
			parts = append(parts, "add "+spendAmount(o.Add, ""))
		}
	}
	return strings.Join(parts, ", or ")
}

// spendTeams are the teams a queue's budgets name: where its approval question is filed and closed.
func spendTeams(q *board.SpendQueue) []string {
	var out []string
	if q == nil {
		return nil
	}
	for _, b := range q.Budgets {
		if b.Scope.Team != "" && !containsString(out, b.Scope.Team) {
			out = append(out, b.Scope.Team)
		}
	}
	return out
}

// askApproval files the Operator's approval of an Orchestrator's queue that holds new work, on the Orchestrator's board.
func (h *SpendQueuesHandler) askApproval(ctx context.Context, project string, q board.SpendQueue) {
	names := h.B.BoardMentionNames(ctx, project)
	quote := func(s string) string { return board.DefuseMentions(clitext.Clean(s), names) }
	var does []string
	if q.Slows() {
		does = append(does, "switch agents to a cheaper model") // slice 12 (task #24847)
	}
	if q.Holds() {
		does = append(does, "hold new work")
	}
	if len(does) == 0 {
		does = append(does, "ask you in Needs you") // a queue that only asks (Security's SHOULD on task #24845)
	}
	text := fmt.Sprintf("@Operator [Coral spend] The spend queue \"%s\" waits for your approval: %s\nApprove lets it %s as its budgets fill. Deny keeps its notices and takes out its slowed, waiting and asked stages.",
		quote(q.Name), quote(spendUnderstood(q)), strings.Join(does, " and "))
	msg, err := h.postSpendNotice(ctx, project, text)
	if err != nil {
		slog.Warn("spend approval question not posted", "board", project, "queue", q.Name, "error", err)
		return
	}
	if err := h.B.RecordAsk(ctx, project, msg, []string{board.OperatorName}); err != nil {
		slog.Warn("spend approval question not recorded", "board", project, "queue", q.Name, "error", err)
		return
	}
	arg := board.CheckButtonArg(q.Name, q.DefinitionHash())
	buttons := []board.AskButton{{Label: "Approve", Action: board.ActionApproveSpend, Arg: arg}, {Label: "Deny", Action: board.ActionDenySpend, Arg: arg}}
	if err := h.B.RecordAskButtons(ctx, project, msg.ID, buttons, time.Now()); err != nil {
		slog.Warn("spend approval buttons not stored", "board", project, "queue", q.Name, "error", err)
	}
	if h.Notify != nil {
		h.Notify(project)
	}
}

// closeApprovalAsks closes the open approval questions of the queue as it was (nil: none).
func (h *SpendQueuesHandler) closeApprovalAsks(ctx context.Context, q *board.SpendQueue, note string) {
	if q == nil {
		return
	}
	for _, team := range spendTeams(q) {
		ids, err := h.B.OpenSpendApprovalAsks(ctx, team, q.Name)
		if err != nil {
			continue
		}
		for _, id := range ids {
			_ = h.B.CloseAsk(ctx, team, id, "Coral", note)
		}
	}
}

// askOperator files ask_operator's one question for the budget in this period, on the budget's team's board (for everything, the first board that used it). It reports whether it posted one.
func (h *SpendQueuesHandler) askOperator(ctx context.Context, q board.SpendQueue, m SpendMeter, st board.SpendStage) bool {
	project := m.Scope.Team
	if project == "" && len(m.Boards) > 0 {
		project = m.Boards[0]
	}
	if project == "" {
		return false
	}
	rec, err := h.B.RecordSpendAsked(ctx, q.Name, m.Name, m.Period.Key, project, m.Used)
	if err != nil || rec == 0 {
		return false
	}
	msg, err := h.postSpendNotice(ctx, project, h.askText(ctx, project, q, m))
	if err != nil {
		_ = h.B.ForgetSpendAsked(ctx, rec)
		return false
	}
	if err := h.B.RecordAsk(ctx, project, msg, []string{board.OperatorName}); err != nil {
		slog.Warn("spend question not recorded", "board", project, "queue", q.Name, "error", err)
	}
	var buttons []board.AskButton
	for _, o := range st.Offer {
		if o.Wait {
			buttons = append(buttons, board.AskButton{Label: "Let it wait", Action: board.ActionSpendWait, Arg: strconv.FormatInt(rec, 10)})
			continue
		}
		label := fmt.Sprintf("Add %s for %s", spendAmount(o.Add, m.Unit), m.Period.Word) // "Add 500K for today"
		buttons = append(buttons, board.AskButton{Label: label, Action: board.ActionSpendAdd, Arg: strconv.FormatInt(rec, 10) + ":" + strconv.FormatFloat(o.Add, 'f', -1, 64)})
	}
	if err := h.B.RecordAskButtons(ctx, project, msg.ID, buttons, time.Now()); err != nil {
		slog.Warn("spend question buttons not stored", "board", project, "queue", q.Name, "error", err)
	}
	_ = h.B.SetSpendAskMessage(ctx, rec, msg.ID)
	if h.Notify != nil {
		h.Notify(project)
	}
	return true
}

func (h *SpendQueuesHandler) askText(ctx context.Context, project string, q board.SpendQueue, m SpendMeter) string {
	names := h.B.BoardMentionNames(ctx, project)
	quote := func(s string) string { return board.DefuseMentions(clitext.Clean(s), names) }
	waits := "Nothing is held."
	if q.StageAt("waiting") > 0 {
		waits = "New work in its scope waits; a turn that is running is never cut off."
		if recs, err := h.B.SpendRecords(ctx, q.Name, 200); err == nil {
			for i := len(recs) - 1; i >= 0; i-- { // the first agent held this period
				r := recs[i]
				if r.Kind == "held" && r.Budget == m.Name && r.Period == m.Period.Key && r.Amount > 0 {
					if t, err := h.B.GetTask(ctx, r.Board, int64(r.Amount)); err == nil && t != nil {
						waits = fmt.Sprintf("%s's next task, \"%s\", is waiting; a turn that is running is never cut off.", quote(r.What), quote(t.Title))
						break
					}
				}
			}
		}
	}
	return fmt.Sprintf("@Operator [Coral spend] The budget \"%s\" (%s) is used up %s: %s of %s %s. %s It starts again %s. Add to it for %s, or let it wait.",
		quote(m.Name), quote(q.Name), m.Period.Word, spendAmount(m.Used, m.Unit), spendAmount(m.Amount+m.Added, m.Unit), m.Unit, waits, startsAgain(m.Per), m.Period.Word)
}

// RunButton runs a claimed spend button (the click route claimed it once). It answers the request itself; a stale question is closed with the reason.
func (h *SpendQueuesHandler) RunButton(w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any) {
	ctx := r.Context()
	stale := func(code, why string) {
		_ = h.B.CloseAsk(ctx, project, askID, "Coral", why)
		routekit.WriteError(w, http.StatusConflict, code, why)
	}
	failed := func(why string) {
		_, _ = h.B.ReleaseAskButton(ctx, project, askID, b.ID) // the question stays, to be clicked again
		routekit.ErrInternalServer(w, why)
	}
	switch b.Action {
	case board.ActionApproveSpend, board.ActionDenySpend:
		name, hash, ok := board.SplitCheckButtonArg(b.Arg)
		if !ok {
			stale("queue_gone", "this question names no spend queue")
			return
		}
		approve := b.Action == board.ActionApproveSpend
		q, done, err := h.B.DecideSpendQueue(ctx, name, hash, approve)
		h.forgetMatches()
		if err != nil {
			failed("could not change the spend queue")
			return
		}
		if !done {
			if q == nil {
				stale("queue_gone", "the spend queue was removed")
			} else {
				stale("queue_changed", "the spend queue changed since this question was filed")
			}
			return
		}
		out["result"] = map[bool]string{true: "approved", false: "denied"}[approve]
		_ = h.B.CloseAsk(ctx, project, askID, "Operator", out["result"].(string)+" spend queue "+name)
	case board.ActionSpendAdd, board.ActionSpendWait:
		idText, amountText, _ := strings.Cut(b.Arg, ":")
		id, _ := strconv.ParseInt(idText, 10, 64)
		rec, err := h.B.SpendRecord(ctx, id)
		if err != nil {
			failed("could not read the budget")
			return
		}
		if rec == nil || rec.Kind != "asked" || rec.Board != project {
			stale("budget_gone", "the budget this question was about is gone")
			return
		}
		q, err := h.B.GetSpendQueue(ctx, rec.Queue)
		if err != nil {
			failed("could not read the spend queue")
			return
		}
		var budget *board.SpendBudget
		if q != nil {
			for i := range q.Budgets {
				if q.Budgets[i].Name == rec.Budget {
					budget = &q.Budgets[i]
				}
			}
		}
		if budget == nil {
			stale("budget_gone", "the budget this question was about is gone")
			return
		}
		if periodOf(budget.Per, h.now(), h.loc()).Key != rec.Period {
			stale("period_over", "that period is over: the budget started again")
			return
		}
		if b.Action == board.ActionSpendWait {
			out["result"] = "waits"
			_ = h.B.CloseAsk(ctx, project, askID, "Operator", "let it wait: "+rec.Budget)
			break
		}
		amount, err := strconv.ParseFloat(amountText, 64)
		if err != nil || !(amount > 0) {
			stale("budget_gone", "this button names no amount")
			return
		}
		if err := h.B.RecordSpendAdded(ctx, rec.Queue, rec.Budget, rec.Period, amount, "Operator"); err != nil {
			failed("could not add to the budget")
			return
		}
		out["result"] = "added"
		_ = h.B.CloseAsk(ctx, project, askID, "Operator", "added "+spendAmount(amount, budget.Unit)+" to "+rec.Budget+" for "+periodOf(budget.Per, h.now(), h.loc()).Word)
	default:
		stale("button_gone", "this button is not a spend button")
		return
	}
	out["ran"] = true
	routekit.WriteJSON(w, http.StatusOK, out)
}
