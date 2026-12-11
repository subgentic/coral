package analyticsroutes

import (
	"errors"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
)

// GET /api/analytics/task-costs (task #24405): the Analytics By task and By goal tables. One page of the tasks worked on in the range (by finish, else claim; a task with neither is in every range), sorted and filtered here, so a page
// of 24,000 tasks is one read of about 30 KB and never the whole table.
//
//	?since=<RFC 3339> | from=&to= (the page's range, as the other Analytics reads take it; none is every task) &team=<board id> (none is every team)
//	&sort=cost_usd|title|id|status|assigned_to|priority|claimed_at|duration|input_tokens|output_tokens|cache_read_tokens|cache_write_tokens &order=asc|desc (cost_usd desc by default)
//	&assigned_to=X&assigned_to=Y &priority=high (the column filters; narrow "tasks" and "matching", not "totals" or "goals") &limit=1..500 (50) &offset=N
//
// The reply: tasks (the page), matching (every task the column filters leave), has_more, totals and goals (added up over every task of the range and team, which the page compares with Total cost and draws as By goal),
// and filters, the agents and priorities the column filters offer. Costs are what the task rows hold, as /api/board/tasks gives them.
const (
	analyticsTasksDefaultLimit = 50
	analyticsTasksMaxLimit     = 500
)

type analyticsTasksReply struct {
	Tasks    []board.AnalyticsTaskRow  `json:"tasks"`
	Matching int64                     `json:"matching"`
	Offset   int                       `json:"offset"`
	Limit    int                       `json:"limit"`
	HasMore  bool                      `json:"has_more"`
	Totals   board.AnalyticsTaskTotals `json:"totals"`
	Goals    []board.AnalyticsGoalRow  `json:"goals"`
	Filters  map[string][]string       `json:"filters"`
}

// AnalyticsTaskCosts is GET /api/analytics/task-costs.
func (h *TokenUsageHandler) AnalyticsTaskCosts(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) { // through Coral Hub the owner's alone, like the Analytics reads beside it: it names every team's tasks and agents (Security, task #24529)
		return
	}
	if h.bs == nil {
		routekit.ErrInternalServer(w, "tasks are not available")
		return
	}
	q := r.URL.Query()
	win, err := parseAnalyticsWindow(q, time.Now())
	if err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	query := board.AnalyticsTaskQuery{Board: q.Get("team"), AssignedTo: q["assigned_to"], Priorities: q["priority"], Sort: q.Get("sort"), Limit: analyticsTasksDefaultLimit}
	if win.Custom {
		query.Since, query.Until = analyticsStamp(win.From), analyticsStamp(win.To)
	} else if s := q.Get("since"); s != "" {
		t, perr := time.Parse(time.RFC3339Nano, s)
		if perr != nil {
			routekit.ErrBadRequest(w, "since must be an RFC 3339 time")
			return
		}
		query.Since = analyticsStamp(t)
	}
	switch q.Get("order") {
	case "", "desc":
		query.Desc = true
	case "asc":
	default:
		routekit.ErrBadRequest(w, "order is asc or desc")
		return
	}
	if v := q.Get("limit"); v != "" {
		n, perr := strconv.Atoi(v)
		if perr != nil || n < 1 || n > analyticsTasksMaxLimit {
			routekit.ErrBadRequest(w, "limit is a number from 1 to "+strconv.Itoa(analyticsTasksMaxLimit))
			return
		}
		query.Limit = n
	}
	if v := q.Get("offset"); v != "" {
		n, perr := strconv.Atoi(v)
		if perr != nil || n < 0 {
			routekit.ErrBadRequest(w, "offset is a number from 0")
			return
		}
		query.Offset = n
	}
	for _, v := range append(append([]string(nil), query.AssignedTo...), query.Priorities...) {
		if len(v) > 200 || strings.ContainsRune(v, 0) {
			routekit.ErrBadRequest(w, "a filter value is too long")
			return
		}
	}
	res, err := h.bs.AnalyticsTasks(r.Context(), query)
	if err != nil {
		if errors.Is(err, board.ErrAnalyticsTaskQuery) {
			routekit.ErrBadRequest(w, "sort is one of cost_usd, title, id, status, assigned_to, priority, claimed_at, duration, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens")
			return
		}
		routekit.ErrInternalServer(w, "the read failed")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	routekit.WriteJSON(w, http.StatusOK, analyticsTasksReply{Tasks: res.Tasks, Matching: res.Matching, Offset: query.Offset, Limit: query.Limit, HasMore: int64(query.Offset+len(res.Tasks)) < res.Matching,
		Totals: res.Totals, Goals: res.Goals, Filters: map[string][]string{"assigned_to": res.Agents, "priority": res.Priorities}})
}
