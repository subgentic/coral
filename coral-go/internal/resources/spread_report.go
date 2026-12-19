package resources

import (
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// The spread report (task #24213, the design note's section 7): from the queue's own history it says where the test commands ran, which agents waited too long while a box that could have run their work stood free,
// and which runs fell back to a heavier queue after a setup fault. NAMES AND COUNTS ONLY: a resource, a box, a kind of command ("go test"), a number; never a command, a note or an agent's words. The agent's name
// is not in it either: the numbers are the team's.

// SpreadLongWait is how long an entry waits before the report counts it, while a capable, healthy box was free (the design note's acceptance: 5 minutes).
const SpreadLongWait = 5 * time.Minute

// spreadFreeFor is how long a box must stand free inside a wait for the report to say it could have run it (a slot that opens and fills again in seconds is not an idle box).
const spreadFreeFor = time.Minute

// spreadFallbackWindow is how soon after a setup fault a claim on a plain (heavier) resource by the same agent counts as the fallback the design forbids.
const spreadFallbackWindow = 10 * time.Minute

// SpreadBox is one machine's line.
type SpreadBox struct {
	Box      string         `json:"box"`
	Slots    int            `json:"slots"`
	Held     int            `json:"held"` // slots held now
	Runs     int            `json:"runs"` // grants in the period
	TestRuns int            `json:"test_runs"`
	ByKind   map[string]int `json:"by_kind,omitempty"` // grants by the kind of command the hook matched
}

// SpreadWait is one long wait that a free box could have ended.
type SpreadWait struct {
	Resource string `json:"resource"`
	WaitedS  int64  `json:"waited_s"`
	FreeBox  string `json:"free_box"`
	Ended    bool   `json:"ended"` // false: the entry is still waiting
}

// SpreadFallback is a run that went to a plain resource right after a setup fault of the same agent.
type SpreadFallback struct {
	Resource string `json:"resource"`
	Box      string `json:"box"` // the box that had the fault
}

// SpreadReport is the answer.
type SpreadReport struct {
	Since         time.Time        `json:"since"`
	Until         time.Time        `json:"until"`
	Boxes         []SpreadBox      `json:"boxes"`
	BoxesUsed     int              `json:"boxes_used"` // boxes that ran at least one test command
	LongWaits     []SpreadWait     `json:"long_waits"`
	Fallbacks     []SpreadFallback `json:"fallbacks"`
	SetupFaults   int              `json:"setup_faults"`
	WaitAfterS    int64            `json:"wait_after_s"` // the health check's threshold, for the panel's words
	Dropped       int64            `json:"dropped"`
	AcceptedBoxes bool             `json:"accepted_boxes"` // 1: test runs landed on at least 3 different boxes
	AcceptedWaits bool             `json:"accepted_waits"` // 2: no entry waited over 5 minutes while a capable, healthy box was free
	AcceptedFalls bool             `json:"accepted_falls"` // 3: no run fell back to a heavier queue after a setup fault
}

// RunKind says which of the usual commands a matched pattern is ("" for none): the words the design note names.
func RunKind(pattern string) string {
	switch {
	case strings.Contains(pattern, "go test"):
		return "go test"
	case strings.Contains(pattern, "run_cdp_suites"):
		return "node (CDP)"
	case strings.Contains(pattern, "test:cloud"):
		return "test:cloud"
	case pattern != "":
		return "other"
	}
	return ""
}

type span struct {
	from, to time.Time
}

// BuildSpread reads the events of [since, now] against the queue as it stands.
func BuildSpread(evs []resourcequeue.Event, all []resourcequeue.Status, since, now time.Time) SpreadReport {
	r := SpreadReport{Since: since, Until: now, WaitAfterS: 120}
	def := map[string]resourcequeue.Resource{}
	holders := map[string]int{}
	counted := map[int64]bool{} // a hold is listed by its pool and by the machine it is on: it is one hold (#27704)
	for _, st := range all {
		def[st.Resource.Key] = st.Resource
		for _, h := range st.Holders {
			if counted[h.ID] {
				continue
			}
			counted[h.ID] = true
			b := h.Member
			if b == "" {
				b = st.Resource.Key
			}
			holders[b]++
		}
	}
	isPool := func(k string) bool { return len(def[k].Members) > 0 }
	boxOf := func(e resourcequeue.Event) string {
		if e.Member != "" {
			return e.Member
		}
		return e.Resource
	}

	// the lines, for every machine (a resource with no members)
	boxes := map[string]*SpreadBox{}
	box := func(k string) *SpreadBox {
		if boxes[k] == nil {
			boxes[k] = &SpreadBox{Box: k, Slots: def[k].Slots, Held: holders[k]}
		}
		return boxes[k]
	}
	for k, d := range def {
		if len(d.Members) == 0 {
			box(k)
		}
	}

	// Each change carries both sides, so the first one in the window also
	// describes capacity before it. Current definitions are only the fallback
	// for resources with no recorded changes (including older history files).
	capacities := map[string][]resourcequeue.Event{}
	for _, e := range evs {
		if e.Kind == "capacity" {
			capacities[e.Resource] = append(capacities[e.Resource], e)
		}
	}
	for k := range capacities {
		sort.SliceStable(capacities[k], func(i, j int) bool { return capacities[k][i].At.Before(capacities[k][j].At) })
	}
	capacityAt := func(k string, at time.Time) int {
		n := def[k].Slots
		if def[k].Drained {
			n = 0
		}
		changes := capacities[k]
		if len(changes) > 0 {
			n = changes[0].PreviousCapacity
		}
		for _, e := range changes {
			if e.At.After(at) {
				break
			}
			n = e.Capacity
		}
		return n
	}
	busy := map[string][]span{}        // box -> the times a slot was held
	sick := map[string][]span{}        // box -> the times a setup fault closed it
	faults := map[string][]time.Time{} // agent -> the times its run had a setup fault
	faultBox := map[string]string{}
	for _, e := range evs {
		switch e.Kind {
		case "granted":
			b := box(boxOf(e))
			b.Runs++
			if k := RunKind(e.Pattern); k != "" {
				b.TestRuns++
				if b.ByKind == nil {
					b.ByKind = map[string]int{}
				}
				b.ByKind[k]++
			}
		case "unhealthy":
			r.SetupFaults++
			sick[e.Member] = append(sick[e.Member], span{e.At, e.At.Add(e.Held)})
			faults[e.Agent] = append(faults[e.Agent], e.At)
			faultBox[e.Agent] = e.Member
		}
		if e.Held > 0 && (e.Kind == "released" || e.Kind == "expired" || e.Kind == "gone" || e.Kind == "kicked") {
			b := boxOf(e)
			busy[b] = append(busy[b], span{e.At.Add(-e.Held), e.At})
		}
	}
	spanned := map[int64]bool{}
	for _, st := range all {
		for _, h := range st.Holders {
			if spanned[h.ID] {
				continue
			}
			spanned[h.ID] = true
			b := h.Member
			if b == "" {
				b = st.Resource.Key
			}
			busy[b] = append(busy[b], span{h.Granted, now})
		}
	}
	for _, b := range boxes {
		if b.TestRuns > 0 {
			r.BoxesUsed++
		}
	}

	// the boxes that could have run the work of an entry waiting on resource k: a pool's members, or (a plain resource) the other members of the pools it belongs to
	candidates := func(k string, hook, live bool) []string {
		cands := map[string]bool{}
		var needs []string
		for _, m := range def[k].Members {
			cands[m] = true
		}
		needs = def[k].Needs
		for _, p := range def {
			for _, m := range p.Members {
				if m == k {
					for _, o := range p.Members {
						if o != k {
							cands[o] = true
						}
					}
					if needs == nil {
						needs = p.Needs
					}
				}
			}
		}
		var out []string
		for c := range cands {
			d, ok := def[c]
			if !ok || (live && d.Drained) || len(d.Members) > 0 || d.Slots <= 0 || !resourcequeue.Meets(d.Facts, needs) {
				continue
			}
			if hook && d.Where != resourcequeue.WhereHere && d.Facts[resourcequeue.RunnerFact] != "yes" {
				continue
			}
			out = append(out, c)
		}
		sort.Strings(out)
		return out
	}
	occ := func(b string, from, to time.Time) int { // the most slots held at once over [from, to]: spans are short, so a scan of them is enough
		n := 0
		for _, s := range busy[b] {
			if s.from.Before(to) && s.to.After(from) {
				n++
			}
		}
		return n
	}
	// freeBox: a capable, healthy box with a slot free for spreadFreeFor straight, somewhere inside [from, to]
	freeBox := func(k string, hook bool, from, to time.Time, live bool) string {
		if from.Before(since) { // the events are read from since on (#27932): before it nothing is known, so a box is never called free there
			from = since
		}
		for _, c := range candidates(k, hook, live) {
			pts := []time.Time{from, to}
			for _, e := range capacities[c] {
				if e.At.After(from) && e.At.Before(to) {
					pts = append(pts, e.At)
				}
			}
			for _, s := range busy[c] {
				for _, t := range []time.Time{s.from, s.to} {
					if t.After(from) && t.Before(to) {
						pts = append(pts, t)
					}
				}
			}
			for _, s := range sick[c] {
				for _, t := range []time.Time{s.from, s.to} {
					if t.After(from) && t.Before(to) {
						pts = append(pts, t)
					}
				}
			}
			sort.Slice(pts, func(i, j int) bool { return pts[i].Before(pts[j]) })
			for i := 0; i+1 < len(pts); i++ {
				a, z := pts[i], pts[i+1]
				if z.Sub(a) < spreadFreeFor {
					continue
				}
				mid := a.Add(z.Sub(a) / 2)
				healthy := true
				for _, s := range sick[c] {
					if !mid.Before(s.from) && mid.Before(s.to) {
						healthy = false
					}
				}
				if healthy && occ(c, a, z) < capacityAt(c, mid) {
					return c
				}
			}
		}
		return ""
	}
	// An agent that walked away keeps its place (#13706) but is not waiting: the spans between an entry's "stepped_away" or "away" (abandoned) event and its "returned", its grant or its end are taken off what it waited (task #28081).
	away := map[int64][]span{}
	opened := map[int64]time.Time{}
	timeline := append([]resourcequeue.Event(nil), evs...)
	sort.SliceStable(timeline, func(i, j int) bool { return timeline[i].At.Before(timeline[j].At) })
	for _, e := range timeline {
		if e.Entry == 0 {
			continue
		}
		switch {
		case e.Kind == "away" || e.Kind == "stepped_away": // left a wait, or its command ended (abandoned)
			if _, open := opened[e.Entry]; !open {
				opened[e.Entry] = e.At
			}
		case e.Kind == "returned" || e.Kind == "granted" || e.Kind == "cancelled" || e.Kind == "kicked" || e.Kind == "gone":
			if from, open := opened[e.Entry]; open {
				away[e.Entry] = append(away[e.Entry], span{from, e.At})
				delete(opened, e.Entry)
			}
		}
	}
	for id, from := range opened { // still away at the end of the window
		away[id] = append(away[id], span{from, now})
	}
	awayWithin := func(id int64, from, to time.Time) time.Duration {
		var d time.Duration
		for _, sp := range away[id] {
			a, z := sp.from, sp.to
			if a.Before(from) {
				a = from
			}
			if z.After(to) {
				z = to
			}
			if z.After(a) {
				d += z.Sub(a)
			}
		}
		return d
	}
	for _, e := range evs {
		if e.Kind == "cancelled" && e.Why == "away" { // a place kept for an agent that did not come back: nobody was waiting
			continue
		}
		waited := e.Wait - awayWithin(e.Entry, e.At.Add(-e.Wait), e.At)
		if (e.Kind != "granted" && e.Kind != "cancelled" && e.Kind != "kicked") || waited < SpreadLongWait || (e.Kind != "granted" && e.Held > 0) {
			continue
		}
		if f := freeBox(e.Resource, e.Via == "hook", e.At.Add(-waited), e.At, false); f != "" {
			r.LongWaits = append(r.LongWaits, SpreadWait{Resource: e.Resource, WaitedS: int64(waited.Seconds()), FreeBox: f, Ended: true})
		}
	}
	for _, st := range all {
		for _, e := range st.Queue {
			if e.Resource != st.Resource.Key || e.Enqueued.IsZero() || !e.Away.IsZero() || e.Skipped != "" {
				continue // an agent that is away, or that no slot could go to, is not waiting for one (task #28081)
			}
			waited := now.Sub(e.Enqueued) - awayWithin(e.ID, e.Enqueued, now)
			if waited < SpreadLongWait {
				continue
			}
			if f := freeBox(st.Resource.Key, e.Via == "hook", e.Enqueued, now, true); f != "" {
				r.LongWaits = append(r.LongWaits, SpreadWait{Resource: st.Resource.Key, WaitedS: int64(waited.Seconds()), FreeBox: f})
			}
		}
	}
	// a run on a plain resource right after the same agent's setup fault: the fallback the design forbids
	for _, e := range evs {
		if e.Kind != "granted" || e.Via != "hook" || isPool(e.Resource) || e.Member != "" {
			continue
		}
		for _, t := range faults[e.Agent] {
			if !e.At.Before(t) && e.At.Sub(t) <= spreadFallbackWindow {
				r.Fallbacks = append(r.Fallbacks, SpreadFallback{Resource: e.Resource, Box: faultBox[e.Agent]})
				break
			}
		}
	}

	for _, b := range boxes {
		r.Boxes = append(r.Boxes, *b)
	}
	sort.Slice(r.Boxes, func(i, j int) bool {
		if r.Boxes[i].Runs != r.Boxes[j].Runs {
			return r.Boxes[i].Runs > r.Boxes[j].Runs
		}
		return r.Boxes[i].Box < r.Boxes[j].Box
	})
	r.AcceptedBoxes, r.AcceptedWaits, r.AcceptedFalls = r.BoxesUsed >= 3, len(r.LongWaits) == 0, len(r.Fallbacks) == 0
	return r
}
