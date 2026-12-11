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
	"github.com/subgentic/coral/internal/safego"
)

// GET /api/analytics/waste?days=&team= (feature bets stage 2, task 9, #21057): the waste line per agent on the cost page, from data Coral already collects. NUMBERS AND NAMES ONLY (an agent's name and counts).
//   - re-read share: of the input an agent's calls paid for (new input + cache reads + cache writes), the share that was the earlier conversation read again (cache reads). From the usage rows, every vendor.
//   - cache expiries and idle compactions: from a Claude transcript (jsonl.Waste); null for another vendor's agent, never a zero that says "none".
//
// The Operator's alone and read only, on this computer: through Coral Hub it is never served (class b for agents, tier "never" via Hub), as the limit waits are. Rows are per agent name (one role over several
// sessions is one row); a team that no row names answers empty, never every team.

type wasteRow struct {
	Agent           string  `json:"agent"`
	InputTokens     int64   `json:"input_tokens"`  // new input + cache reads + cache writes
	RereadTokens    int64   `json:"reread_tokens"` // the cache reads
	RereadShare     float64 `json:"reread_share"`  // 0..1
	CacheExpiries   *int    `json:"cache_expiries"`
	IdleCompactions *int    `json:"idle_compactions"`
}

// Waste is GET /api/analytics/waste.
func (h *TokenUsageHandler) Waste(w http.ResponseWriter, r *http.Request) {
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
	win, werr := parseAnalyticsWindow(q, now) // the Analytics page's Custom range (task #24395): from and to replace days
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
	// The card asks every 15 s from each open tab and the read walks every session's usage and transcript: one build per team and range a minute, shared by a burst (task #24406). A Custom range is its own answer.
	key := team + "\x00" + strconv.Itoa(days)
	if win.Custom {
		key = team + "\x00" + since.UTC().Format(time.RFC3339) + "\x00" + until
	}
	answer, fail := h.wasteAnswers.do(r.Context(), key, h.wasteTTL, func(ctx context.Context) ([]byte, string) {
		return h.buildWaste(ctx, days, team, now, since, end, until)
	})
	if fail != "" {
		routekit.ErrInternalServer(w, fail)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(answer)
}

// wasteReaders is how many transcripts are read at once.
const wasteReaders = 8

// buildWaste reads the usage rows and the transcripts and assembles the answer as JSON. fail is the text of a failed read.
func (h *TokenUsageHandler) buildWaste(ctx context.Context, days int, team string, now, since, end time.Time, until string) ([]byte, string) {
	rows, err := h.ts.GetUsageSummaryByAgentBoardGrossUntil(ctx, since.UTC().Format("2006-01-02T15:04:05.000Z"), until, team) // the input as recorded: the Waste figures are the same as before Codex's cache was taken out of the Cost views (task #24401)
	if err != nil {
		return nil, "the read failed"
	}
	by := map[string]*wasteRow{}
	var order []string
	reader := jsonl.NewSessionReader()
	// The transcripts are read side by side (a few at a time: a read is disk and parse, and the first one after a start is most of the wait), then added up in the rows' order.
	type read struct {
		w  jsonl.Waste
		ok bool
	}
	reads := make([]read, len(rows))
	var wg sync.WaitGroup
	sem := make(chan struct{}, wasteReaders)
	for i, s := range rows {
		if s.AgentType != at.Claude && s.AgentType != "" {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(i int, sid, dir string) {
			defer safego.Recover("analytics waste read")
			defer wg.Done()
			defer func() { <-sem }()
			reads[i].w, reads[i].ok = reader.Waste(sid, dir, at.Claude, since, end.Add(time.Minute))
		}(i, s.SessionID, s.WorkingDir)
	}
	wg.Wait()
	for i, s := range rows {
		name := s.AgentName
		if name == "" {
			name = s.Folder
		}
		row := by[name]
		if row == nil {
			row = &wasteRow{Agent: name}
			by[name] = row
			order = append(order, name)
		}
		row.InputTokens += s.InputTokens + s.CacheReadTokens + s.CacheWriteTokens
		row.RereadTokens += s.CacheReadTokens
		if wf := reads[i]; wf.ok {
			row.CacheExpiries = addCount(row.CacheExpiries, wf.w.CacheExpiries)
			row.IdleCompactions = addCount(row.IdleCompactions, wf.w.IdleCompactions)
		}
	}
	out := make([]wasteRow, 0, len(order))
	var tot wasteRow
	var totExp, totComp int
	var anyExp bool
	for _, name := range order {
		row := by[name]
		if row.InputTokens > 0 {
			row.RereadShare = float64(row.RereadTokens) / float64(row.InputTokens)
		}
		tot.InputTokens += row.InputTokens
		tot.RereadTokens += row.RereadTokens
		if row.CacheExpiries != nil {
			totExp += *row.CacheExpiries
			anyExp = true
		}
		if row.IdleCompactions != nil {
			totComp += *row.IdleCompactions
		}
		out = append(out, *row)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].RereadTokens > out[j].RereadTokens })
	totals := map[string]any{"input_tokens": tot.InputTokens, "reread_tokens": tot.RereadTokens, "reread_share": 0.0, "cache_expiries": nil, "idle_compactions": nil}
	if tot.InputTokens > 0 {
		totals["reread_share"] = float64(tot.RereadTokens) / float64(tot.InputTokens)
	}
	if anyExp {
		totals["cache_expiries"], totals["idle_compactions"] = totExp, totComp
	}
	b, err := json.Marshal(map[string]any{"days_asked": days, "team": team, "generated_at": now.UTC().Format(time.RFC3339), "totals": totals, "rows": out})
	if err != nil {
		return nil, "could not write the answer"
	}
	return b, ""
}

func addCount(p *int, n int) *int {
	if p == nil {
		return &n
	}
	*p += n
	return p
}
