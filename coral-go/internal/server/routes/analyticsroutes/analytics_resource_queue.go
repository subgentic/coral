package analyticsroutes

import (
	"context"
	"log/slog"
	"math"
	"net/http"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// GET /api/analytics/resource-queue?days= (#13671, the Operator's Analytics tab): how much the resource queue is used and whether it improves coordination. NUMBERS ONLY: per resource, per agent and per matched
// pattern counts, wait and hold times, and by day the minutes heavy runs overlapped on one machine and the slot-request posts, before and since the queue went live (QueueGoLive). The queue's own numbers come
// from its history file (resources.History: names, times and the hook's pattern, never a command or a note); the "before" numbers from the board's HEAVY RUN posts, reduced to times and counts by board.HeavyRuns,
// and no post text is ever in the reply. The Operator's alone and read only, on this computer: not through Coral Hub, not an agent's.

// QueueGoLive is the moment the queue became the way to get a heavy machine (the Operator's day, 2026-11-05 16:00 UTC): the line the page draws before/after at.
var QueueGoLive = time.Date(2026, 11, 5, 16, 0, 0, 0, time.UTC)

// ResourceQueueAnalyticsHandler serves the read.
type ResourceQueueAnalyticsHandler struct {
	mu  sync.Mutex
	m   *resources.Manager // set once the queue is open (SetManager): the route is there either way, and says "no queue" until then
	bs  *board.Store
	now func() time.Time
}

// SetManager gives the handler the queue it reads.
func (h *ResourceQueueAnalyticsHandler) SetManager(m *resources.Manager) {
	h.mu.Lock()
	h.m = m
	h.mu.Unlock()
}

func (h *ResourceQueueAnalyticsHandler) manager() *resources.Manager {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.m
}

// NewResourceQueueAnalyticsHandler creates the handler.
func NewResourceQueueAnalyticsHandler(m *resources.Manager, bs *board.Store) *ResourceQueueAnalyticsHandler {
	return &ResourceQueueAnalyticsHandler{m: m, bs: bs}
}

func (h *ResourceQueueAnalyticsHandler) clock() time.Time {
	if h.now != nil {
		return h.now().UTC()
	}
	return time.Now().UTC()
}

func median(d []time.Duration) time.Duration {
	if len(d) == 0 {
		return 0
	}
	s := append([]time.Duration(nil), d...)
	sort.Slice(s, func(i, j int) bool { return s[i] < s[j] })
	return s[len(s)/2]
}

func p90(d []time.Duration) time.Duration {
	if len(d) == 0 {
		return 0
	}
	s := append([]time.Duration(nil), d...)
	sort.Slice(s, func(i, j int) bool { return s[i] < s[j] })
	return s[int(math.Ceil(0.9*float64(len(s))))-1]
}

type rqResource struct {
	Resource    string  `json:"resource"`
	Slots       int     `json:"slots"`
	Claims      int     `json:"claims"`
	BusyPct     float64 `json:"busy_pct"`
	WaitMedianS int64   `json:"wait_median_s"`
	WaitP90S    int64   `json:"wait_p90_s"`
	AtOncePct   float64 `json:"at_once_pct"`
	Auto        int     `json:"auto"`
	Hand        int     `json:"hand"`
	Refused     int     `json:"refused"`
	Kicked      int     `json:"kicked"`
	Expired     int     `json:"expired"`
}

type rqAgent struct {
	Agent string  `json:"agent"`
	Holds int     `json:"holds"`
	Hours float64 `json:"hours"`
}

// rqHour is the claims granted in one hour of the day (UTC), summed over the range, for each resource.
type rqHour struct {
	Hour       int            `json:"hour"`
	ByResource map[string]int `json:"by_resource"`
}

type rqPattern struct {
	Pattern string `json:"pattern"`
	Holds   int    `json:"holds"`
}

type rqDay struct {
	Day         string         `json:"day"`
	Claims      int            `json:"claims"`
	Refused     int            `json:"refused"`
	Kicked      int            `json:"kicked"`
	Expired     int            `json:"expired"`
	ByResource  map[string]int `json:"by_resource"`                  // claims granted that day, for each resource
	OverlapMac  int            `json:"overlap_mac_min"`              // legacy: the minutes on the machine a team's rules call "Mac" (the page still draws these two); overlap_by_machine has every machine
	OverlapMini int            `json:"overlap_mini_min"`             // legacy: the machine they call "mini"
	OverlapBy   map[string]int `json:"overlap_by_machine,omitempty"` // minutes two or more heavy runs were on a machine, for each machine the posts name
	SlotPosts   int            `json:"slot_posts"`
}

// heavyTeam is one team that turned the post baseline on: its rules, ready, and the posts they read.
type heavyTeam struct {
	m     *board.HeavyMatcher
	posts []board.HeavyPost
}

// rqSpan is one side of the cut.
type rqSpan struct {
	Days             float64 `json:"days"`
	OverlapMin       int     `json:"overlap_min"`         // the side's total, whatever its length
	SlotPosts        int     `json:"slot_posts"`          // the side's total
	OverlapMinPerDay float64 `json:"overlap_min_per_day"` // a rate only means something once the side spans a day: the page shows totals ('so far') before that
	SlotPostsPerDay  float64 `json:"slot_posts_per_day"`
	WaitMedianMin    float64 `json:"wait_median_min"` // before: estimated from the posts; since: the queue's own waits (0 samples: -1)
	WaitSamples      int     `json:"wait_samples"`
	WaitUnavailable  bool    `json:"wait_unavailable"` // the queue's own record is not available: not "no samples"
	Runs             int     `json:"runs"`
}

// Read answers the read.
func (h *ResourceQueueAnalyticsHandler) Read(w http.ResponseWriter, r *http.Request) { // through Coral Hub the owner's alone (operatorOnlyRead; coral-hub #261001): numbers only
	if !routekit.OperatorOnlyRead(w, r) {
		return
	}
	days, ok := analyticsDays(w, r, 7, resources.HistoryDays)
	if !ok {
		return
	}
	now := h.clock()
	until := now.Truncate(24 * time.Hour).Add(24 * time.Hour) // the end of today, UTC
	since := until.Add(-time.Duration(days) * 24 * time.Hour)
	// a plain q, not r.URL.Query(): tools/gen_route_queries.py follows a call only when its arguments have no parentheses, and lists from and to for the tunnel through it (task #24395)
	q := r.URL.Query()
	win, werr := parseAnalyticsWindow(q, now) // the Analytics page's Custom range (task #24395): from and to replace days
	if werr != nil {
		routekit.ErrBadRequest(w, werr.Error())
		return
	}
	if win.Custom {
		since, until, days = win.From, win.To, windowDays(win)
	}

	m := h.manager()
	out := map[string]any{"days_asked": days, "generated_at": now.Format(time.RFC3339), "go_live": QueueGoLive.Format(time.RFC3339), "queue": m != nil, "history": m != nil && m.History() != nil}
	var evs []resourcequeue.Event
	if m != nil && m.History() != nil {
		m.History().Flush()
		var err error
		if evs, err = m.History().Events(since, until); err != nil {
			slog.Error("resource history read failed", "error", err)
			routekit.ErrInternalServer(w, "the read failed")
			return
		}
		out["dropped"] = m.History().Dropped()
	}
	if m != nil && m.History() != nil { // task #24213: the spread report's last four hours, the same numbers as `coral-board resource spread`
		if sev, err := m.History().Events(now.Add(-4*time.Hour), now.Add(time.Minute)); err == nil {
			rep := resources.BuildSpread(sev, m.Queue().All(), now.Add(-4*time.Hour), now)
			rep.Dropped = m.History().Dropped()
			out["spread"] = rep
		}
	}
	out["resources"], out["by_agent"], out["by_pattern"], out["per_day"], out["by_hour"], out["queue_wait_s"] = h.fromHistory(m, evs, since, until, now)

	teams, runs, err := h.heavyTeams(r.Context(), m, since, until, now) // only the teams that turned the board-post baseline on (design-14170 Area 7): none by default
	if err != nil {
		slog.Error("resource queue baseline read failed", "error", err)
		routekit.ErrInternalServer(w, "the read failed")
		return
	}
	overlap := board.OverlapMinutes(runs)
	slots := map[string]int{}
	for _, t := range teams {
		for day, n := range t.m.SlotRequestPosts(t.posts) {
			slots[day] += n
		}
	}
	unclosed := 0
	for _, r := range runs {
		if r.Unclosed {
			unclosed++
		}
	}
	out["heavy"] = map[string]any{"runs": len(runs), "unclosed": unclosed, "overlap_by_day": overlap, "slot_posts_by_day": slots, "teams_reading_posts": len(teams)}
	out["per_day"] = mergeDays(out["per_day"].([]rqDay), overlap, slots, since, until)
	out["before_after"] = h.beforeAfter(runs, teams, evs, m != nil && m.History() != nil, since, now)
	routekit.WriteJSON(w, http.StatusOK, out)
}

func dayOf(t time.Time) string { return t.UTC().Format("2006-01-02") }

func mergeDays(days []rqDay, overlap map[string]map[string]int, slots map[string]int, since, until time.Time) []rqDay {
	byDay := map[string]*rqDay{}
	for i := range days {
		byDay[days[i].Day] = &days[i]
	}
	var out []rqDay
	for d := since; d.Before(until); d = d.Add(24 * time.Hour) {
		k := dayOf(d)
		row := rqDay{Day: k}
		if x := byDay[k]; x != nil {
			row = *x
		}
		row.OverlapMac, row.OverlapMini, row.SlotPosts = overlap[k]["Mac"], overlap[k]["mini"], slots[k]
		if len(overlap[k]) > 0 {
			row.OverlapBy = overlap[k]
		}
		out = append(out, row)
	}
	return out
}

func (h *ResourceQueueAnalyticsHandler) fromHistory(m *resources.Manager, evs []resourcequeue.Event, since, until, now time.Time) (any, any, any, []rqDay, []rqHour, any) {
	type acc struct {
		rqResource
		waits []time.Duration
		held  time.Duration
		once  int
	}
	res := map[string]*acc{}
	get := func(k string) *acc {
		if res[k] == nil {
			res[k] = &acc{rqResource: rqResource{Resource: k}}
		}
		return res[k]
	}
	if m != nil {
		for _, st := range m.Queue().All() {
			get(st.Resource.Key).Slots = st.Resource.Slots
			for _, e := range st.Holders { // a hold still going counts up to now
				from := e.Granted
				if from.Before(since) {
					from = since
				}
				get(st.Resource.Key).held += now.Sub(from)
			}
		}
	}
	agents := map[string]*rqAgent{}
	patterns := map[string]int{}
	days := map[string]*rqDay{}
	day := func(t time.Time) *rqDay {
		k := dayOf(t)
		if days[k] == nil {
			days[k] = &rqDay{Day: k}
		}
		return days[k]
	}
	var allWaits []time.Duration
	hours := make([]rqHour, 24)
	for i := range hours {
		hours[i] = rqHour{Hour: i, ByResource: map[string]int{}}
	}
	for _, e := range evs {
		a := get(e.Resource)
		d := day(e.At)
		switch e.Kind {
		case "granted":
			a.Claims++
			d.Claims++
			if d.ByResource == nil {
				d.ByResource = map[string]int{}
			}
			d.ByResource[e.Resource]++
			hours[e.At.UTC().Hour()].ByResource[e.Resource]++
			a.waits = append(a.waits, e.Wait)
			allWaits = append(allWaits, e.Wait)
			if e.Wait < time.Second {
				a.once++
			}
			if e.Via == "hook" {
				a.Auto++
			} else {
				a.Hand++
			}
			if e.Pattern != "" {
				patterns[e.Pattern]++
			}
			if agents[e.Agent] == nil {
				agents[e.Agent] = &rqAgent{Agent: e.Agent}
			}
			agents[e.Agent].Holds++
		case "refused":
			a.Refused++
			d.Refused++
		case "kicked":
			a.Kicked++
			d.Kicked++
		case "expired":
			a.Expired++
			d.Expired++
		}
		if e.Held > 0 && (e.Kind == "released" || e.Kind == "kicked" || e.Kind == "expired" || e.Kind == "gone") {
			a.held += e.Held
			if agents[e.Agent] == nil {
				agents[e.Agent] = &rqAgent{Agent: e.Agent}
			}
			agents[e.Agent].Hours += e.Held.Hours()
		}
	}
	span := until.Sub(since)
	var rs []rqResource
	keys := make([]string, 0, len(res))
	for k := range res {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		a := res[k]
		a.WaitMedianS, a.WaitP90S = int64(median(a.waits).Seconds()), int64(p90(a.waits).Seconds())
		if a.Claims > 0 {
			a.AtOncePct = math.Round(1000*float64(a.once)/float64(a.Claims)) / 10
		}
		if a.Slots > 0 {
			a.BusyPct = math.Round(10000*float64(a.held)/(float64(a.Slots)*float64(span))) / 100
		}
		rs = append(rs, a.rqResource)
	}
	var as []rqAgent
	for _, a := range agents {
		a.Hours = math.Round(a.Hours*100) / 100
		as = append(as, *a)
	}
	sort.Slice(as, func(i, j int) bool {
		if as[i].Holds != as[j].Holds {
			return as[i].Holds > as[j].Holds
		}
		return as[i].Agent < as[j].Agent
	})
	var ps []rqPattern
	for p, n := range patterns {
		ps = append(ps, rqPattern{Pattern: p, Holds: n})
	}
	sort.Slice(ps, func(i, j int) bool {
		if ps[i].Holds != ps[j].Holds {
			return ps[i].Holds > ps[j].Holds
		}
		return ps[i].Pattern < ps[j].Pattern
	})
	var ds []rqDay
	for _, d := range days {
		ds = append(ds, *d)
	}
	sort.Slice(ds, func(i, j int) bool { return ds[i].Day < ds[j].Day })
	if rs == nil {
		rs = []rqResource{}
	}
	if as == nil {
		as = []rqAgent{}
	}
	if ps == nil {
		ps = []rqPattern{}
	}
	return rs, as, ps, ds, hours, map[string]any{"median": int64(median(allWaits).Seconds()), "p90": int64(p90(allWaits).Seconds()), "n": len(allWaits)}
}

// beforeAfter cuts the range at QueueGoLive, to the minute: the posts and run minutes before the cut are one side, those from the cut on the other (a run or an overlap that crosses the cut is split, a post at the cut
// is "since"), so nothing is counted on both sides. A side with nothing of the range in it says so by Days = 0. recorded says whether the queue's own record is available: without it the since wait is unavailable,
// never "no samples".
func (h *ResourceQueueAnalyticsHandler) beforeAfter(runs []board.HeavyRun, teams []heavyTeam, evs []resourcequeue.Event, recorded bool, since, now time.Time) map[string]any {
	cut := QueueGoLive
	side := func(from, to time.Time, queueWaits bool) rqSpan {
		var sp rqSpan
		if !to.After(from) {
			return sp
		}
		sp.Days = math.Round(to.Sub(from).Hours()/24*100) / 100
		days := to.Sub(from).Hours() / 24
		sp.OverlapMin = board.OverlapMinutesIn(runs, from, to)
		for _, t := range teams {
			sp.SlotPosts += countPosts(t.m.SlotRequestPosts(board.PostsIn(t.posts, from, to)))
		}
		sp.OverlapMinPerDay = math.Round(float64(sp.OverlapMin)/days*10) / 10
		sp.SlotPostsPerDay = math.Round(float64(sp.SlotPosts)/days*10) / 10
		for _, r := range runs {
			if !r.Start.Before(from) && r.Start.Before(to) {
				sp.Runs++
			}
		}
		var ws []time.Duration
		if queueWaits {
			if !recorded {
				sp.WaitUnavailable = true
				sp.WaitMedianMin = -1
				return sp
			}
			for _, e := range evs {
				if e.Kind == "granted" && !e.At.Before(from) && e.At.Before(to) {
					ws = append(ws, e.Wait)
				}
			}
		} else {
			for _, t := range teams {
				for _, w := range t.m.SlotWaits(board.PostsIn(t.posts, from, to), runs) {
					ws = append(ws, w.Wait)
				}
			}
		}
		sp.WaitSamples = len(ws)
		sp.WaitMedianMin = -1
		if len(ws) > 0 {
			sp.WaitMedianMin = math.Round(median(ws).Minutes()*10) / 10
		}
		return sp
	}
	after := since
	if cut.After(after) {
		after = cut
	}
	beforeEnd := cut
	if now.Before(beforeEnd) {
		beforeEnd = now
	}
	return map[string]any{"cut": cut.Format(time.RFC3339), "before": side(since, beforeEnd, false), "since": side(after, now, true)}
}

// heavyTeams reads the board posts of each team that turned the baseline on, by that team's own rules, and pairs them into runs. The machine of a run is derived from the resource queue first: a post that names a
// resource the queue defines (its name or its machine) is that resource's machine; the team's machine words and default come after. A team that never turned it on has no post read.
func (h *ResourceQueueAnalyticsHandler) heavyTeams(ctx context.Context, m *resources.Manager, since, until, now time.Time) ([]heavyTeam, []board.HeavyRun, error) {
	if h.bs == nil {
		return nil, nil, nil
	}
	rules, err := h.bs.HeavyRulesByTeam(ctx)
	if err != nil {
		return nil, nil, err
	}
	words := map[string]string{}
	if m != nil {
		for _, st := range m.Queue().All() {
			machine := st.Resource.Machine
			if machine == "" {
				machine = st.Resource.Key
			}
			words[st.Resource.Key] = machine
			if st.Resource.Machine != "" {
				words[st.Resource.Machine] = machine
			}
		}
	}
	names := make([]string, 0, len(rules))
	for team := range rules {
		names = append(names, team)
	}
	sort.Strings(names)
	var teams []heavyTeam
	var runs []board.HeavyRun
	for _, team := range names {
		r := rules[team]
		r.ResourceMachines = words
		matcher := r.Matcher()
		posts, err := h.bs.HeavyPosts(ctx, team, matcher, since, until)
		if err != nil {
			return nil, nil, err
		}
		teams = append(teams, heavyTeam{m: matcher, posts: posts})
		runs = append(runs, matcher.Runs(posts, now)...)
	}
	return teams, runs, nil
}

func countPosts(byDay map[string]int) int {
	n := 0
	for _, c := range byDay {
		n += c
	}
	return n
}

// Register mounts the resource queue analytics read.
func (h *ResourceQueueAnalyticsHandler) Register(r chi.Router) {
	r.Get("/api/resources/history", h.RecentRuns)  // the runs that ended, newest first (task #29057): the same numbers-only record, the Operator's alone, this computer only
	r.Get("/api/analytics/resource-queue", h.Read) // how much the queue is used and whether it helps (#13671): numbers only, the Operator's alone, this computer only; there with no queue too (it says so)
}

// SetClock sets the read's clock (nil is the real clock); the routes tests set it.
func (h *ResourceQueueAnalyticsHandler) SetClock(now func() time.Time) { h.now = now }

const (
	recentRunsDefault = 100
	recentRunsMax     = 500
)

type rqRun struct {
	EndedAt  string `json:"ended_at"`
	Kind     string `json:"kind"`
	Why      string `json:"why"`
	Resource string `json:"resource"`
	Member   string `json:"member,omitempty"`
	Agent    string `json:"agent"`
	TaskID   int    `json:"task_id,omitempty"`
	WaitMs   int64  `json:"wait_ms"`
	HoldMs   int64  `json:"hold_ms"`
	Renews   int    `json:"renews"`
	Via      string `json:"via,omitempty"`
	Pattern  string `json:"pattern,omitempty"`
}

// RecentRuns answers GET /api/resources/history?resource=&limit= (task #29057): the runs that ended, newest first. Names, times and the hook's pattern only (never a command, a note or a path). resource is a resource,
// a pool or the machine a pool entry went to; limit defaults to 100 and is at most 500. The Operator's alone, on this computer (through Coral Hub it is refused).
func (h *ResourceQueueAnalyticsHandler) RecentRuns(w http.ResponseWriter, r *http.Request) {
	if !routekit.OperatorOnlyRead(w, r) {
		return
	}
	q := r.URL.Query()
	limit := recentRunsDefault
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			routekit.ErrBadRequest(w, "limit is a positive number")
			return
		}
		limit = min(n, recentRunsMax)
	}
	m := h.manager()
	out := map[string]any{"queue": m != nil, "history": m != nil && m.History() != nil, "runs": []rqRun{}}
	if m != nil && m.History() != nil {
		m.History().Flush()
		evs, err := m.History().Recent(q.Get("resource"), limit)
		if err != nil {
			slog.Error("resource history read failed", "error", err)
			routekit.ErrInternalServer(w, "the read failed")
			return
		}
		runs := make([]rqRun, 0, len(evs))
		for _, e := range evs {
			runs = append(runs, rqRun{EndedAt: e.At.Format(time.RFC3339), Kind: e.Kind, Why: e.Why, Resource: e.Resource, Member: e.Member, Agent: e.Agent, TaskID: e.Task,
				WaitMs: e.Wait.Milliseconds(), HoldMs: e.Held.Milliseconds(), Renews: e.Renews, Via: e.Via, Pattern: e.Pattern})
		}
		out["runs"] = runs
	}
	routekit.WriteJSON(w, http.StatusOK, out)
}
