package analyticsroutes

import (
	"context"
	"encoding/json"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"net/http"
	"sort"
	"strconv"
	"sync"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/outcalls"
	"github.com/subgentic/coral/internal/safego"
)

// GET /api/analytics/outside-calls?days=&team= (task #25490, from the design note of task #25454): how often agents called a service outside this computer (GitHub, a Git remote, a package registry, a website, an
// SSH host, an MCP server), counted from the agent transcripts Coral already reads. No hook, no proxy, no request to any service.
//
// WHAT IS KEPT: a service name, an agent name, a team name, a day and a count. Never a command, an address, a path, an argument or a body: each tool call is classified while it is read (internal/outcalls) and
// only the service name survives. What is counted is CALLS, not requests: one `gh run watch` is one call and may be thousands of requests, and a build that fetches modules inside its own process is not seen
// (totals.may_reach_out says how many such calls there were), so the figures are a floor.
//
// The Operator's alone and read only, on this computer: through Coral Hub it is never served (class b for agents, tier "never" via Hub), as the Waste card is.

type outsideAgentRow struct {
	Agent string `json:"agent"`
	Team  string `json:"team,omitempty"`
	Calls int    `json:"calls"`
	Top   string `json:"top_service,omitempty"`
}

type outsideCount struct {
	Service string `json:"service,omitempty"`
	Team    string `json:"team,omitempty"`
	Day     string `json:"day,omitempty"`
	Calls   int    `json:"calls"`
}

// outsideReaders is how many transcripts are read at once.
const outsideReaders = 8

// OutsideCalls is GET /api/analytics/outside-calls.
func (h *TokenUsageHandler) OutsideCalls(w http.ResponseWriter, r *http.Request) {
	if !routekit.OperatorOnlyRead(w, r) {
		return
	}
	days := 7
	if v := r.URL.Query().Get("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			routekit.ErrBadRequest(w, "days is a positive number")
			return
		}
		days = n
	}
	if days > 90 {
		days = 90
	}
	team := r.URL.Query().Get("team")
	if team != "" && !routekit.CommentBoardRe.MatchString(team) {
		routekit.ErrBadRequest(w, "team must be a team name")
		return
	}
	now := time.Now()
	if h.now != nil {
		now = h.now()
	}
	since, end, until := now.AddDate(0, 0, -days), now, ""
	// a plain q, not r.URL.Query(): tools/gen_route_queries.py follows a call only when its arguments have no parentheses, and lists from and to for the tunnel through it (task #24395)
	q := r.URL.Query()
	win, werr := parseAnalyticsWindow(q, now)
	if werr != nil {
		routekit.ErrBadRequest(w, werr.Error())
		return
	}
	if win.Custom {
		since, until = win.From, win.To.Format("2006-01-02T15:04:05")
		if win.To.Before(end) {
			end = win.To
		}
	}
	key := team + "\x00" + strconv.Itoa(days)
	if win.Custom {
		key = team + "\x00" + since.UTC().Format(time.RFC3339) + "\x00" + until
	}
	answer, fail := h.outsideAnswers.do(r.Context(), key, h.wasteTTL, func(ctx context.Context) ([]byte, string) {
		return h.buildOutsideCalls(ctx, days, team, now, since, end, until)
	})
	if fail != "" {
		routekit.ErrInternalServer(w, fail)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(answer)
}

func (h *TokenUsageHandler) buildOutsideCalls(ctx context.Context, days int, team string, now, since, end time.Time, until string) ([]byte, string) {
	rows, err := h.ts.GetUsageSummaryByAgentBoardGrossUntil(ctx, since.UTC().Format("2006-01-02T15:04:05.000Z"), until, team)
	if err != nil {
		return nil, "the read failed"
	}
	type read struct {
		calls []jsonl.OutCall
		ok    bool
	}
	reads := make([]read, len(rows))
	reader := jsonl.NewSessionReader()
	var wg sync.WaitGroup
	sem := make(chan struct{}, outsideReaders)
	for i, s := range rows {
		if s.AgentType != at.Claude && s.AgentType != at.Codex && s.AgentType != "" {
			continue
		}
		agentType := s.AgentType
		if agentType == "" {
			agentType = at.Claude
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(i int, sid, dir, typ string) {
			defer safego.Recover("analytics outside calls read")
			defer wg.Done()
			defer func() { <-sem }()
			reads[i].calls, reads[i].ok = reader.OutsideCalls(sid, dir, typ, since, end.Add(time.Minute))
		}(i, s.SessionID, s.WorkingDir, agentType)
	}
	wg.Wait()

	byAgent := map[string]*outsideAgentRow{}
	agentSvc := map[string]map[string]int{}
	var order []string
	byService, byTeam, byDay := map[string]int{}, map[string]int{}, map[string]int{}
	var totalCalls, outside, unknown, mayReach, read_, unread int
	for i, s := range rows {
		if !reads[i].ok {
			unread++
			continue
		}
		read_++
		name := s.AgentName
		if name == "" {
			name = s.Folder
		}
		tm := ""
		if s.BoardName != nil {
			tm = *s.BoardName
		}
		k := name + "\x00" + tm
		row := byAgent[k]
		if row == nil {
			row = &outsideAgentRow{Agent: name, Team: tm}
			byAgent[k] = row
			agentSvc[k] = map[string]int{}
			order = append(order, k)
		}
		for _, c := range reads[i].calls {
			totalCalls++
			if c.Invisible {
				mayReach++
			}
			switch c.Class {
			case outcalls.Unknown:
				unknown++
			case outcalls.Outside:
				outside++
				row.Calls++
				byTeam[tm]++
				byDay[c.At.UTC().Format("2006-01-02")]++
				for _, svc := range c.Services {
					byService[svc]++
					agentSvc[k][svc]++
				}
			}
		}
	}
	agents := make([]outsideAgentRow, 0, len(order))
	for _, k := range order {
		row := byAgent[k]
		if row.Calls == 0 {
			continue
		}
		best := 0
		for svc, n := range agentSvc[k] {
			if n > best || n == best && svc < row.Top {
				best, row.Top = n, svc
			}
		}
		agents = append(agents, *row)
	}
	sort.SliceStable(agents, func(i, j int) bool {
		if agents[i].Calls != agents[j].Calls {
			return agents[i].Calls > agents[j].Calls
		}
		return agents[i].Agent < agents[j].Agent
	})
	counts := func(m map[string]int, set func(*outsideCount, string)) []outsideCount {
		out := make([]outsideCount, 0, len(m))
		for k, n := range m {
			c := outsideCount{Calls: n}
			set(&c, k)
			out = append(out, c)
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].Calls != out[j].Calls {
				return out[i].Calls > out[j].Calls
			}
			return out[i].Service+out[i].Team+out[i].Day < out[j].Service+out[j].Team+out[j].Day
		})
		return out
	}
	series := counts(byDay, func(c *outsideCount, k string) { c.Day = k })
	sort.Slice(series, func(i, j int) bool { return series[i].Day < series[j].Day })
	b, err := json.Marshal(map[string]any{
		"days_asked": days, "team": team, "generated_at": now.UTC().Format(time.RFC3339), "bucket": "day",
		"totals":     map[string]any{"tool_calls": totalCalls, "outside_calls": outside, "unknown_calls": unknown, "may_reach_out": mayReach, "sessions_read": read_, "sessions_unread": unread},
		"by_service": counts(byService, func(c *outsideCount, k string) { c.Service = k }),
		"by_team":    counts(byTeam, func(c *outsideCount, k string) { c.Team = k }),
		"by_agent":   agents,
		"series":     series,
	})
	if err != nil {
		return nil, "could not write the answer"
	}
	return b, ""
}
