package analyticsroutes

import (
	"encoding/base64"
	"fmt"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/store"
)

// TokenUsageHandler provides HTTP handlers for token usage API.
type TokenUsageHandler struct {
	ts  *store.TokenUsageStore
	bs  *board.Store     // board labels: a team's row says its name, not its id (#10936)
	now func() time.Time // tests; nil is the clock

	wasteAnswers   answerCache   // the Waste card's answer for a minute, shared by a burst of reads (#24406)
	wasteTTL       time.Duration // how long it is reused: WasteCacheTTL; 0 reads every time
	outsideAnswers answerCache   // the Outside calls card's answer, kept as long as the Waste one (task #25490)
}

// WasteCacheTTL is how long a team's Waste answer is reused: the card's figures are days of usage, and its read walks every session's transcript.
const WasteCacheTTL = 60 * time.Second

// SetBoardStore lets the by-team answer carry each team's current label.
func (h *TokenUsageHandler) SetBoardStore(bs *board.Store) { h.bs = bs }

// NewTokenUsageHandler creates a new TokenUsageHandler.
func NewTokenUsageHandler(db *store.DB) *TokenUsageHandler {
	return &TokenUsageHandler{
		ts:       store.NewTokenUsageStore(db),
		wasteTTL: WasteCacheTTL,
	}
}

// ListUsage returns filtered token usage records.
// GET /api/token-usage
func (h *TokenUsageHandler) ListUsage(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()

	var filter store.UsageFilter
	filter.SessionID = q.Get("session_id")
	filter.BoardName = q.Get("board_name")
	filter.Since = q.Get("since")

	if teamIDStr := q.Get("team_id"); teamIDStr != "" {
		id, err := strconv.ParseInt(teamIDStr, 10, 64)
		if err != nil {
			routekit.ErrBadRequest(w, "invalid team_id")
			return
		}
		filter.TeamID = &id
	}

	limit, after, ok := usagePageParams(w, q)
	if !ok {
		return
	}
	// One page and its place are cut in SQL (limit+1 rows say whether there is more); the totals and the per-agent rows are added up in SQL over every match (#13218).
	rows, err := h.ts.ListUsagePage(r.Context(), filter, after, limit+1)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	tot, err := h.ts.UsageTotalsFor(r.Context(), filter)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	agents, err := h.ts.UsageByAgent(r.Context(), filter)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	nextCursor := ""
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1]
		nextCursor = base64.RawURLEncoding.EncodeToString([]byte(last.RecordedAt + "|" + last.SessionID))
	}
	if rows == nil {
		rows = []store.TokenUsage{}
	}

	var firstMessage, lastMessage time.Time
	if ts, err := time.Parse(time.RFC3339Nano, tot.FirstStart); err == nil {
		firstMessage = ts
	}
	if ts, err := time.Parse(time.RFC3339Nano, tot.LastActivity); err == nil {
		lastMessage = ts
	}
	var executionTimeSec int64
	if !firstMessage.IsZero() && !lastMessage.IsZero() && lastMessage.After(firstMessage) {
		executionTimeSec = int64(lastMessage.Sub(firstMessage).Seconds())
	}

	routekit.WriteJSON(w, http.StatusOK, map[string]any{
		"records":     rows,
		"total":       tot.Sessions,
		"next_cursor": nextCursor,
		"agents":      agents,
		"totals": map[string]any{
			"input_tokens":       tot.InputTokens,
			"output_tokens":      tot.OutputTokens,
			"cache_read_tokens":  tot.CacheReadTokens,
			"cache_write_tokens": tot.CacheWriteTokens,
			"total_tokens":       tot.TotalTokens,
			"cost_usd":           tot.CostUSD,
			"num_sessions":       tot.Sessions,
			"first_message_at":   formatOptionalTime(firstMessage),
			"last_message_at":    formatOptionalTime(lastMessage),
			"execution_time_sec": executionTimeSec,
		},
	})
}

// usagePageSize is the most session rows one request answers (#13187): the rest come by next_cursor.
const usagePageSize = 50

// usagePageParams reads limit=N (1..50, default 50) and cursor (the previous answer's next_cursor: the last row sent, its recorded_at and session id; 200 characters at most).
// A bad one is a 400. The cursor is only a position in the list, never a query or a path.
func usagePageParams(w http.ResponseWriter, q url.Values) (limit int, after *store.UsageAfter, ok bool) {
	limit = usagePageSize
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > usagePageSize {
			routekit.ErrBadRequest(w, "limit must be 1 to 50")
			return 0, nil, false
		}
		limit = n
	}
	if c := q.Get("cursor"); c != "" {
		raw, err := base64.RawURLEncoding.DecodeString(c)
		at, id, found := strings.Cut(string(raw), "|")
		if err != nil || len(c) > 200 || !found {
			routekit.ErrBadRequest(w, "invalid cursor")
			return 0, nil, false
		}
		after = &store.UsageAfter{RecordedAt: at, SessionID: id}
	}
	return limit, after, true
}

func formatOptionalTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339Nano)
}

// maxUsageByAgentLimit bounds by_agent_limit: more sessions than a machine has ever had (#9820).
const maxUsageByAgentLimit = 100000

// UsageSummary returns high-level aggregated usage.
// GET /api/token-usage/summary
//
// by_agent is one row per session (about 0.9 MiB for 3,000 sessions, #9820). include=totals leaves it out (and its query is not run); by_agent_limit=N keeps the N sessions with the most tokens
// and adds by_agent_total, how many there were. Neither given, the answer is what it always was (the sessions by cost); the totals are always of every session.
func (h *TokenUsageHandler) UsageSummary(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	since, until, ok := usageWindowParams(w, q) // from and to (the Analytics page's Custom range, task #24395), else since with no end
	if !ok {
		return
	}
	if inc := q.Get("include"); inc != "" && inc != "totals" {
		routekit.ErrBadRequest(w, "include is totals, or leave it out")
		return
	}
	totalsOnly := q.Get("include") == "totals"
	agentLimit, ok := routekit.ParseBoundedInt(q.Get("by_agent_limit"), 0, 1, maxUsageByAgentLimit)
	if !ok {
		routekit.ErrBadRequest(w, fmt.Sprintf("by_agent_limit must be an integer between 1 and %d", maxUsageByAgentLimit))
		return
	}

	team := teamParam(q) // the page's Team select (#21037): a team no row names gives empty answers, never every team
	summaries, err := h.ts.GetUsageSummaryBoardUntil(r.Context(), since, until, team)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}

	var byAgent []store.AgentUsageSummary
	if !totalsOnly {
		if byAgent, err = h.ts.GetUsageSummaryByAgentBoardUntil(r.Context(), since, until, derefTeam(team)); err != nil {
			routekit.ErrInternalServer(w, err.Error())
			return
		}
	}
	byAgentTotal := len(byAgent)
	if agentLimit > 0 && len(byAgent) > 0 {
		sort.SliceStable(byAgent, func(i, j int) bool { return byAgent[i].TotalTokens > byAgent[j].TotalTokens }) // the most tokens first; ties keep the cost order
		if len(byAgent) > agentLimit {
			byAgent = byAgent[:agentLimit]
		}
	}

	byModel, err := h.ts.GetUsageSummaryByModelBoardUntil(r.Context(), since, until, team)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}

	tracked, err := h.ts.GetUsageByThinkingUntil(r.Context(), since, until)
	if team != nil {
		tracked = nil // the thinking breakdown is kept by hour, agent type and model only, with no team: a team's usage is all "Not reported" rather than another team's levels (#21037)
	}
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	byThinking := withNotReported(tracked, byModel)

	// Compute grand totals
	var totalInput, totalOutput, totalCacheRead, totalCacheWrite, totalTokens int64
	var totalCost float64
	var totalSessions int
	var totalRequests int64
	for _, s := range summaries {
		totalInput += s.InputTokens
		totalOutput += s.OutputTokens
		totalCacheRead += s.CacheReadTokens
		totalCacheWrite += s.CacheWriteTokens
		totalTokens += s.TotalTokens
		totalCost += s.CostUSD
		totalSessions += s.NumSessions
		totalRequests += s.NumRequests
	}

	out := map[string]any{
		"by_agent_type": summaries,
		"by_model":      byModel,
		"by_thinking":   byThinking,
		"totals": map[string]any{
			"input_tokens":       totalInput,
			"output_tokens":      totalOutput,
			"cache_read_tokens":  totalCacheRead,
			"cache_write_tokens": totalCacheWrite,
			"total_tokens":       totalTokens,
			"cost_usd":           totalCost,
			"num_sessions":       totalSessions,
			"num_requests":       totalRequests,
		},
	}
	// by_agent is one row per session of every board (id, name, board, working directory): an agent's token gets the totals, not that list (#5041).
	if _, isAgent := routekit.VerifiedSession(r.Context()); !isAgent && !totalsOnly {
		out["by_agent"] = byAgent
		if agentLimit > 0 {
			out["by_agent_total"] = byAgentTotal
		}
	}
	routekit.WriteJSON(w, http.StatusOK, out)
}

// SessionTurns returns per-turn cost data for a session.
// GET /api/token-usage/session/{sessionID}/turns
func (h *TokenUsageHandler) SessionTurns(w http.ResponseWriter, r *http.Request) {
	sessionID := chi.URLParam(r, "sessionID")
	if sessionID == "" {
		routekit.ErrBadRequest(w, "session_id required")
		return
	}

	turns, err := h.ts.GetSessionTurns(r.Context(), sessionID)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}

	// Compute cumulative cost
	type turnWithCumulative struct {
		Turn             int     `json:"turn"`
		CostUSD          float64 `json:"cost_usd"`
		CumulativeCost   float64 `json:"cumulative_cost"`
		InputTokens      int64   `json:"input_tokens"`
		OutputTokens     int64   `json:"output_tokens"`
		CacheReadTokens  int64   `json:"cache_read_tokens"`
		CacheWriteTokens int64   `json:"cache_write_tokens"`
		Model            string  `json:"model"`
		Timestamp        string  `json:"timestamp"`
	}

	result := make([]turnWithCumulative, len(turns))
	var cumulative float64
	for i, t := range turns {
		cumulative += t.CostUSD
		result[i] = turnWithCumulative{
			Turn:             i + 1,
			CostUSD:          t.CostUSD,
			CumulativeCost:   cumulative,
			InputTokens:      t.InputTokens,
			OutputTokens:     t.OutputTokens,
			CacheReadTokens:  t.CacheReadTokens,
			CacheWriteTokens: t.CacheWriteTokens,
			Model:            t.Model,
			Timestamp:        t.RecordedAt,
		}
	}

	routekit.WriteJSON(w, http.StatusOK, map[string]any{"turns": result})
}

// UsageTurns lists the turns that made up a window of usage.
// GET /api/token-usage/turns?agent=...&session_id=...&since=...&until=...&order=cost|time&limit=N
// It names agents, so an agent's token is not given it (as it is not given by_agent). until is exclusive, an RFC 3339 time.
func (h *TokenUsageHandler) UsageTurns(w http.ResponseWriter, r *http.Request) {
	if _, isAgent := routekit.VerifiedSession(r.Context()); isAgent {
		routekit.ErrForbidden(w, "an agent's token cannot read the turns of every agent")
		return
	}
	q := r.URL.Query()
	until := q.Get("until")
	if until != "" {
		t, err := time.Parse(time.RFC3339Nano, until)
		if err != nil {
			routekit.ErrBadRequest(w, "until must be an RFC 3339 time")
			return
		}
		until = t.UTC().Format("2006-01-02T15:04:05.000Z")
	}
	order := q.Get("order")
	if order != "" && order != "cost" && order != "time" {
		routekit.ErrBadRequest(w, "order must be cost or time")
		return
	}
	limit := 0
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			routekit.ErrBadRequest(w, "limit must be a positive number")
			return
		}
		limit = n
	}
	turns, err := h.ts.GetUsageTurns(r.Context(), store.UsageTurnsQuery{Agent: q.Get("agent"), Session: q.Get("session_id"), Since: q.Get("since"), Until: until, Order: order, Limit: limit})
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	if turns == nil {
		turns = []store.UsageTurn{}
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"turns": turns})
}

// timeseriesHourlySpan is the longest range that is read in hourly buckets when the caller names no interval (#9113): a week is 168 of them.
const timeseriesHourlySpan = 7 * 24 * time.Hour

// timeseriesDailySpan is the longest Custom range (task #24395, from and to) read in day buckets when the caller names no interval: a longer one is read in weeks, 92 days
// being the 90-day preset with room for its local day bounds. A since read keeps defaultTimeseriesInterval's daily buckets.
const timeseriesDailySpan = 92 * 24 * time.Hour

// defaultTimeseriesInterval is the bucket size of a timeseries read that names none: hourly for a range of up to a week, daily for a longer one, so the reply is bounded by the
// range (365 buckets for a year, not 8,760). No since is all history, which is a long range. The range stays what the caller asked for: the line still ends at the summary's total.
// A since that is not a time keeps the old default (the read answers it as it always did).
func defaultTimeseriesInterval(since, until string, now time.Time) string {
	if since == "" {
		return "1d"
	}
	from, err := time.Parse(time.RFC3339Nano, since)
	if err != nil {
		return "1h"
	}
	to := now
	if until != "" {
		if t, err := time.Parse(time.RFC3339Nano, until); err == nil {
			to = t
		}
	}
	if to.Sub(from) > timeseriesHourlySpan {
		return "1d"
	}
	return "1h"
}

// UsageTimeSeries returns bucketed time-series cost data.
// GET /api/token-usage/timeseries?since=...&until=...&interval=5m|1h|1d|1w&board=...&group_by=team|agent|provider|model (or from=...&to=..., task #24395)
// interval defaults to 1h for a range of up to 7 days, to 1d up to 92 days and to 1w (weeks from Monday) for a longer one (no since is all history: 1d); an interval that is named is used as named.
// until is exclusive (an RFC 3339 time: the prior period is since=A&until=B beside since=B); group_by adds, to each bucket, the series that had usage in it (the bucket's own
// figures stay the sum of all of them). The agent's token is not given group_by=agent (it names the agents of every board, as by_agent does).
func (h *TokenUsageHandler) UsageTimeSeries(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	since := q.Get("since")
	until := q.Get("until")
	if until != "" {
		t, err := time.Parse(time.RFC3339Nano, until)
		if err != nil {
			routekit.ErrBadRequest(w, "until must be an RFC 3339 time")
			return
		}
		until = t.UTC().Format("2006-01-02T15:04:05.000Z")
	}
	// a plain now: the generator follows a call with no parentheses in its arguments (task #24395)
	now := time.Now()
	win, werr := parseAnalyticsWindow(q, now) // the Analytics page's Custom range (task #24395): from and to are since and until
	if werr != nil {
		routekit.ErrBadRequest(w, werr.Error())
		return
	}
	if win.Custom {
		since, until = analyticsStamp(win.From), win.To.Format("2006-01-02T15:04:05.000Z")
	}
	interval := q.Get("interval")
	if interval == "" {
		interval = defaultTimeseriesInterval(since, until, time.Now())
		if win.Custom && win.Span() > timeseriesDailySpan {
			interval = "1w" // a Custom range over 92 days that names no interval is read in weeks; a since read keeps its daily default (#9113)
		}
	}
	groupBy := q.Get("group_by")
	if groupBy != "goal" && !store.ValidUsageGroup(groupBy) {
		routekit.ErrBadRequest(w, "group_by must be team, agent, provider, model or goal")
		return
	}
	if _, isAgent := routekit.VerifiedSession(r.Context()); isAgent && (groupBy == "agent" || groupBy == "goal") {
		routekit.ErrForbidden(w, "an agent's token cannot read the usage of every agent")
		return
	}

	query := store.TimeSeriesQuery{Since: since, Until: until, Interval: interval, Board: q.Get("board"), Team: teamParam(q), GroupBy: groupBy}
	var buckets []store.GroupedBucket
	var err error
	if groupBy == "goal" {
		if h.bs == nil {
			routekit.ErrInternalServer(w, "task attribution unavailable")
			return
		}
		windows, readErr := h.bs.UsageWindows(r.Context(), usageBound(since), usageBound(until))
		if readErr != nil {
			routekit.ErrInternalServer(w, readErr.Error())
			return
		}
		goalWindows := make([]store.GoalUsageWindow, 0, len(windows))
		for _, v := range windows {
			goalWindows = append(goalWindows, store.GoalUsageWindow{TaskID: v.TaskID, Session: v.Session, Board: v.Board, Key: v.GoalKey, Label: v.GoalLabel, Claimed: v.Claimed, Ended: v.Ended})
		}
		buckets, err = h.ts.GoalUsageSeries(r.Context(), query, goalWindows)
	} else {
		buckets, err = h.ts.GetUsageTimeSeriesGrouped(r.Context(), query)
	}
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}

	// A team's series is keyed by its board id (the chart and the By team rows join on it) and says the team's current label, as the By team rows do (#13045): a board with no row, or no board store, keeps its key.
	if groupBy == "team" && h.bs != nil {
		var ids []string
		for _, b := range buckets {
			for _, s := range b.Series {
				ids = append(ids, s.Key)
			}
		}
		labels := h.bs.BoardLabels(r.Context(), ids)
		for i := range buckets {
			for j := range buckets[i].Series {
				if l := labels[buckets[i].Series[j].Key]; l != "" {
					buckets[i].Series[j].Label = l
				}
			}
		}
	}

	// Compute cumulative cost
	type bucketWithCumulative struct {
		Bucket           string                   `json:"bucket"`
		CostUSD          float64                  `json:"cost_usd"`
		CumulativeCost   float64                  `json:"cumulative_cost"`
		InputTokens      int64                    `json:"input_tokens"`
		OutputTokens     int64                    `json:"output_tokens"`
		CacheReadTokens  int64                    `json:"cache_read_tokens"`
		CacheWriteTokens int64                    `json:"cache_write_tokens"`
		NumRequests      int                      `json:"num_requests"`
		Series           []store.TimeSeriesSeries `json:"series,omitempty"`
	}

	result := make([]bucketWithCumulative, len(buckets))
	var cumulative float64
	for i, b := range buckets {
		cumulative += b.CostUSD
		result[i] = bucketWithCumulative{
			Bucket:           b.Bucket,
			CostUSD:          b.CostUSD,
			CumulativeCost:   cumulative,
			InputTokens:      b.InputTokens,
			OutputTokens:     b.OutputTokens,
			CacheReadTokens:  b.CacheReadTokens,
			CacheWriteTokens: b.CacheWriteTokens,
			NumRequests:      b.NumRequests,
			Series:           b.Series,
		}
	}

	out := map[string]any{"buckets": result, "interval": interval}
	if groupBy != "" {
		out["group_by"] = groupBy
	}
	routekit.WriteJSON(w, http.StatusOK, out)
}

// UsageSummaryByBranch returns per-branch usage breakdown.
// GET /api/token-usage/by-branch?since=...&branch=...
func (h *TokenUsageHandler) UsageSummaryByBranch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	since, until, ok := usageWindowParams(w, q) // task #24395
	if !ok {
		return
	}
	branch := q.Get("branch")

	branches, err := h.ts.GetUsageSummaryByBranchBoardUntil(r.Context(), since, until, branch, teamParam(q))
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}

	for i := range branches {
		branches[i].RepoName = gitutil.ParseRepoName(branches[i].RemoteURL)
	}

	var totalInput, totalOutput, totalCacheRead, totalCacheWrite, totalTokens int64
	var totalCost float64
	var totalAgents int
	for _, b := range branches {
		totalInput += b.InputTokens
		totalOutput += b.OutputTokens
		totalCacheRead += b.CacheReadTokens
		totalCacheWrite += b.CacheWriteTokens
		totalTokens += b.TotalTokens
		totalCost += b.CostUSD
		totalAgents += b.NumAgents
	}

	routekit.WriteJSON(w, http.StatusOK, map[string]any{
		"branches": branches,
		"totals": map[string]any{
			"input_tokens":       totalInput,
			"output_tokens":      totalOutput,
			"cache_read_tokens":  totalCacheRead,
			"cache_write_tokens": totalCacheWrite,
			"total_tokens":       totalTokens,
			"cost_usd":           totalCost,
			"num_agents":         totalAgents,
		},
	})
}

// UsageSummaryByBoard returns per-board/team usage breakdown.
// GET /api/token-usage/by-team?since=...
func (h *TokenUsageHandler) UsageSummaryByBoard(w http.ResponseWriter, r *http.Request) {
	// a plain q, not r.URL.Query(): tools/gen_route_queries.py follows a call only when its arguments have no parentheses, and lists from and to for the tunnel through it (task #24395)
	q := r.URL.Query()
	since, until, ok := usageWindowParams(w, q) // task #24395
	if !ok {
		return
	}

	teams, err := h.ts.GetUsageSummaryByBoardUntil(r.Context(), since, until)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}

	// Each row also says its team's current label (a board renamed later shows its new name; one with no board row, or no board store, shows its id): the page names a team by it, with the id as its fallback (#10936).
	ids := make([]string, 0, len(teams))
	for _, t := range teams {
		ids = append(ids, t.BoardName)
	}
	labels := map[string]string{}
	if h.bs != nil {
		labels = h.bs.BoardLabels(r.Context(), ids)
	}
	type teamRow struct {
		store.BoardUsageSummary
		BoardLabel string `json:"board_label"`
	}
	rows := make([]teamRow, 0, len(teams))
	for _, t := range teams {
		label := labels[t.BoardName]
		if label == "" {
			label = t.BoardName
		}
		rows = append(rows, teamRow{BoardUsageSummary: t, BoardLabel: label})
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"teams": rows})
}

// withNotReported is the usage by thinking level: the levels the transcripts recorded (tracked) and, for each agent type and model, a ""
// row for the rest of that model's usage: calls whose turn recorded no level, and everything from before the levels were tracked (#4969). It is
// the model's total (byModel, the By Model table) less what is tracked for it, never filled with the level an agent was launched with. The breakdown
// is kept by hour, so a range that starts inside an hour can track a little more than the total counts: the rest is then none, never negative.
//
// Tracked rows with no model are what was kept before the model was in the key (#5120) and calls that named none; the first are part of the
// totals of models that were not kept with them, so counting them besides those models' remainders would count them twice. They are shown as they
// are and taken out of the type's remainders (the model-less remainder first, then the models' largest first), so that a type's rows still add
// up to its totals. Nothing is attributed to a model: the remainders are what is left.
func withNotReported(tracked []store.ThinkingUsageSummary, byModel []store.ModelUsageSummary) []store.ThinkingUsageSummary {
	out := append([]store.ThinkingUsageSummary{}, tracked...)
	type key struct{ agentType, model string }
	sum := map[key]*store.ThinkingUsageSummary{}
	legacy := map[string]*store.ThinkingUsageSummary{} // by agent type: the tracked rows with no model
	add := func(to *store.ThinkingUsageSummary, t store.ThinkingUsageSummary) {
		to.InputTokens += t.InputTokens
		to.OutputTokens += t.OutputTokens
		to.CacheReadTokens += t.CacheReadTokens
		to.CacheWriteTokens += t.CacheWriteTokens
		to.TotalTokens += t.TotalTokens
		to.CostUSD += t.CostUSD
		to.NumCalls += t.NumCalls
	}
	for _, t := range tracked {
		k := key{t.AgentType, t.Model}
		if sum[k] == nil {
			sum[k] = &store.ThinkingUsageSummary{AgentType: t.AgentType, Model: t.Model}
		}
		add(sum[k], t)
		if t.Model == "" {
			if legacy[t.AgentType] == nil {
				legacy[t.AgentType] = &store.ThinkingUsageSummary{AgentType: t.AgentType}
			}
			add(legacy[t.AgentType], t)
		}
	}
	clamp := func(a, b int64) int64 {
		if a < b {
			return 0
		}
		return a - b
	}
	// The remainders, by agent type.
	rests := map[string][]*store.ThinkingUsageSummary{}
	var types []string
	for _, tot := range byModel {
		have := sum[key{tot.AgentType, tot.Model}]
		if tot.Model == "" {
			have = nil // the model-less tracked rows come out of the pool below, not out of this model's own total
		}
		if have == nil {
			have = &store.ThinkingUsageSummary{}
		}
		rest := &store.ThinkingUsageSummary{AgentType: tot.AgentType, Model: tot.Model,
			InputTokens: clamp(tot.InputTokens, have.InputTokens), OutputTokens: clamp(tot.OutputTokens, have.OutputTokens),
			CacheReadTokens: clamp(tot.CacheReadTokens, have.CacheReadTokens), CacheWriteTokens: clamp(tot.CacheWriteTokens, have.CacheWriteTokens),
			TotalTokens: clamp(tot.TotalTokens, have.TotalTokens), NumCalls: clamp(tot.NumRequests, have.NumCalls)}
		if tot.CostUSD > have.CostUSD {
			rest.CostUSD = tot.CostUSD - have.CostUSD
		}
		if len(rests[tot.AgentType]) == 0 {
			types = append(types, tot.AgentType)
		}
		rests[tot.AgentType] = append(rests[tot.AgentType], rest)
	}
	for _, typ := range types {
		pool := rests[typ]
		if l := legacy[typ]; l != nil {
			// Model-less remainder first, then the largest remainders.
			sort.SliceStable(pool, func(i, j int) bool {
				if (pool[i].Model == "") != (pool[j].Model == "") {
					return pool[i].Model == ""
				}
				return pool[i].CostUSD > pool[j].CostUSD
			})
			left := *l
			for _, r := range pool {
				take := func(have *int64, want *int64) {
					n := min(*have, *want)
					*have -= n
					*want -= n
				}
				take(&r.InputTokens, &left.InputTokens)
				take(&r.OutputTokens, &left.OutputTokens)
				take(&r.CacheReadTokens, &left.CacheReadTokens)
				take(&r.CacheWriteTokens, &left.CacheWriteTokens)
				take(&r.TotalTokens, &left.TotalTokens)
				take(&r.NumCalls, &left.NumCalls)
				if n := min(r.CostUSD, left.CostUSD); n > 0 {
					r.CostUSD -= n
					left.CostUSD -= n
				}
			}
		}
		for _, r := range rests[typ] {
			if r.TotalTokens > 0 || r.CostUSD > 0 {
				out = append(out, *r)
			}
		}
	}
	return out
}

// usageBound reads a since or until of the usage routes as a time; empty or unreadable is an open end (the store's own filters still apply).
func usageBound(v string) time.Time {
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05", "2006-01-02T15:04:05"} {
		if t, err := time.Parse(layout, v); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

// teamParam is the Team select's value ("team=<board>"), nil when none is given or it is empty: every team.
func teamParam(q url.Values) *string {
	if v := q.Get("team"); v != "" {
		return &v
	}
	return nil
}

func derefTeam(t *string) string {
	if t == nil {
		return ""
	}
	return *t
}

// Register mounts the token usage and cost page routes.
func (h *TokenUsageHandler) Register(r chi.Router) {
	r.Get("/api/token-usage", h.ListUsage)
	r.Get("/api/token-usage/summary", h.UsageSummary)
	r.Get("/api/token-usage/session/{sessionID}/turns", h.SessionTurns)
	r.Get("/api/token-usage/timeseries", h.UsageTimeSeries)
	r.Get("/api/token-usage/turns", h.UsageTurns)
	r.Get("/api/token-usage/by-team", h.UsageSummaryByBoard)
	r.Get("/api/token-usage/by-branch", h.UsageSummaryByBranch)
	r.Get("/api/analytics/task-costs", h.AnalyticsTaskCosts) // the cost page's By task and By goal tables: one page of the range's tasks, sorted and filtered here (#24405)
	r.Get("/api/analytics/waste", h.Waste)                   // the cost page's Waste card (#21057): names and counts only, the Operator's alone, this computer only
	r.Get("/api/analytics/outside-calls", h.OutsideCalls)    // the cost page's Outside calls card (task #25490): service, agent, team and day counts from the transcripts, the Operator's alone, this computer only
}

// SetClock sets the clock the Waste and Outside calls reads use (nil is the real clock); the routes tests set it.
func (h *TokenUsageHandler) SetClock(now func() time.Time) { h.now = now }

// SetWasteTTL sets how long a Waste answer is reused; 0 reads every time.
func (h *TokenUsageHandler) SetWasteTTL(d time.Duration) { h.wasteTTL = d }

// WasteTTL is how long a Waste answer is reused.
func (h *TokenUsageHandler) WasteTTL() time.Duration { return h.wasteTTL }
