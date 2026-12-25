package resourcequeue

import (
	"errors"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Spread and capability (#17586, goal #246): a pool hands a claim to the ELIGIBLE member with the lowest recent use, not the first free one in listed order. A member is eligible when it meets every need of the
// claim (the pool's Needs, copied onto the entry) and no health veto closes it. Use is busy slot-seconds in the last UseWindow over weight, so a box that has done little work for its size goes first;
// ties go to the one granted longest ago. The record of use lives in memory: after a restart every box starts level, which is fair, not wrong.

// RunnerFact is the fact the Operator sets (runner=yes) on a box that may take runs the shell hook sends there by itself; without it only the agent's own explicit claim reaches the box.
const RunnerFact = "runner"

// MinMemFact is the fact a pool may carry for the free memory (MB) a box must have to take a run through it (a browser pool needs room for Chrome): the veto is asked with it as the claim's own ask when it is
// more than the claim's (task #29271, which moved Coral's 4 GB for its browser pool out of code and into its example resources.yml).
const MinMemFact = "min_mem_mb"

// ErrBadFacts and ErrBadNeeds say what a fact or a need must look like.
var (
	ErrBadFacts   = errors.New("resourcequeue: a fact is name=value (letters, digits and . _ - : /), at most 16 of them")
	ErrBadNeeds   = errors.New("resourcequeue: a need is name=value, name!=value or name>=number, at most 8 of them")
	ErrNoCapable  = errors.New("resourcequeue: no member of this pool can meet the needs of this command")
	ErrBadWeight  = errors.New("resourcequeue: a weight is a whole number from 0 to 1000 (0: 1)")
	factPart      = regexp.MustCompile(`^[A-Za-z0-9._:/-]{1,64}$`)
	needOperators = []string{">=", "!=", "="}
)

// UseWindow is how far back use is counted.
const UseWindow = time.Hour

// span is one finished hold of a member.
type span struct{ from, to time.Time }

// ValidFacts checks a resource's facts.
func ValidFacts(f map[string]string) error {
	if len(f) > 16 {
		return ErrBadFacts
	}
	for k, v := range f {
		if !factPart.MatchString(k) || !factPart.MatchString(v) {
			return ErrBadFacts
		}
	}
	return nil
}

// ValidNeeds checks a list of needs.
func ValidNeeds(needs []string) error {
	if len(needs) > 8 {
		return ErrBadNeeds
	}
	for _, n := range needs {
		k, op, v, ok := splitNeed(n)
		if !ok || !factPart.MatchString(k) || !factPart.MatchString(v) {
			return ErrBadNeeds
		}
		if op == ">=" {
			if _, err := strconv.ParseFloat(v, 64); err != nil {
				return ErrBadNeeds
			}
		}
	}
	return nil
}

func splitNeed(n string) (k, op, v string, ok bool) {
	for _, o := range needOperators { // ">=" and "!=" first: "=" is inside both
		if i := strings.Index(n, o); i > 0 {
			return n[:i], o, n[i+len(o):], true
		}
	}
	return "", "", "", false
}

// Meets reports whether a resource with these facts meets every need. A need on a fact the resource does not state is not met (never guessed), except "!=", which only asks that the fact is not that value.
func Meets(facts map[string]string, needs []string) bool {
	for _, n := range needs {
		k, op, v, ok := splitNeed(n)
		if !ok {
			return false
		}
		have, has := facts[k]
		switch op {
		case "=":
			if !has || have != v {
				return false
			}
		case "!=":
			if has && have == v {
				return false
			}
		case ">=":
			a, e1 := strconv.ParseFloat(have, 64)
			b, e2 := strconv.ParseFloat(v, 64)
			if !has || e1 != nil || e2 != nil || a < b {
				return false
			}
		}
	}
	return true
}

func (r *Resource) weight() int {
	if r.Weight < 1 {
		return 1
	}
	return r.Weight
}

// record keeps a finished hold of member m for the use count.
func (q *Queue) record(m string, e *Entry) {
	if e.Waiting() {
		return
	}
	if q.spans == nil {
		q.spans = map[string][]span{}
	}
	now := q.now()
	kept := q.spans[m][:0]
	for _, s := range q.spans[m] {
		if now.Sub(s.to) < UseWindow {
			kept = append(kept, s)
		}
	}
	q.spans[m] = append(kept, span{e.Granted, now})
}

// useOf is member m's busy slot-seconds in the window (finished holds and the ones going on) over weight.
func (q *Queue) useOf(m string) float64 {
	mr := q.res[m]
	if mr == nil {
		return 0
	}
	now := q.now()
	from := now.Add(-UseWindow)
	var busy float64
	add := func(a, b time.Time) {
		if a.Before(from) {
			a = from
		}
		if b.After(a) {
			busy += b.Sub(a).Seconds()
		}
	}
	for _, s := range q.spans[m] {
		add(s.from, s.to)
	}
	for _, e := range q.entries {
		if !e.Waiting() && (e.Resource == m || e.Member == m) {
			add(e.Granted, now)
			if now.Sub(e.Granted) < time.Second { // a hold that has just begun still counts, so two grants in one instant do not land on one box
				busy += 1 - now.Sub(e.Granted).Seconds()
			}
		}
	}
	return busy / float64(mr.weight())
}

// lastGrant is when member m was last given to anyone (zero: never in the window).
func (q *Queue) lastGrant(m string) time.Time {
	var last time.Time
	for _, s := range q.spans[m] {
		if s.from.After(last) {
			last = s.from
		}
	}
	for _, e := range q.entries {
		if !e.Waiting() && (e.Resource == m || e.Member == m) && e.Granted.After(last) {
			last = e.Granted
		}
	}
	return last
}

// eligible reports whether waiting entry x may take member m: the member meets x's needs and no veto closes it. A claim on a member by its own name is the agent's own choice and is never vetoed or filtered.
func (q *Queue) eligible(x *Entry, m string) bool { return q.ineligibleWhy(x, m) == "" }

// ineligibleWhy says why member m is not x's to take, in words a person can act on; "" when it is.
func (q *Queue) ineligibleWhy(x *Entry, m string) string {
	if r := q.res[x.Resource]; r != nil && r.Drained {
		return x.Resource + " is drained"
	}
	if r := q.res[m]; r != nil && r.Drained {
		return m + " is drained"
	}
	if x.Resource == m {
		return ""
	}
	mr := q.res[m]
	if mr == nil {
		return m + " is gone"
	}
	if !Meets(mr.Facts, x.Needs) {
		return m + " lacks " + strings.Join(missingFacts(mr.Facts, x.Needs), " ")
	}
	if t := q.sick[m]; t.After(q.now()) { // its last run failed before the command could start (#24198): no new pool claim until then
		return m + " is closed to pool claims for " + t.Sub(q.now()).Round(time.Minute).String() + " (its last run failed to start)"
	}
	if x.Via == "hook" && mr.Where != WhereHere && mr.Facts[RunnerFact] != "yes" { // fail closed (Security, task #24196): the shell hook sends a run in the agent's place only to a box the Operator marked runner=yes; a remote one that is not, or does not say where it is, is never chosen
		return m + " is not marked runner=yes"
	}
	if q.cfg.Veto != nil && q.cfg.Veto(*mr, q.vetoClaim(x)) {
		return m + " is closed to new pool claims (low memory or disk)"
	}
	return ""
}

// vetoClaim is the entry the veto judges a member for: x, with the pool's own memory floor (its min_mem_mb fact) as the claim's ask when that is more.
func (q *Queue) vetoClaim(x *Entry) Entry {
	c := *x
	if pr := q.res[x.Resource]; pr != nil {
		if n, err := strconv.Atoi(strings.TrimSpace(pr.Facts[MinMemFact])); err == nil && n > c.MinMemMB {
			c.MinMemMB = n
		}
	}
	return c
}

// missingFacts are the needs a member's facts do not meet (the words a Needs entry is written in).
func missingFacts(facts map[string]string, needs []string) []string {
	var out []string
	for _, n := range needs {
		if !Meets(facts, []string{n}) {
			out = append(out, n)
		}
	}
	return out
}

// skipReason says why a waiting entry cannot be granted a slot now, "" when it can: its agent is away or its waiting command ended (it keeps its place), or no member it could take will have it. A grant skips such an entry for the next one; so does a place told to the ones behind it (task #24441).
func (q *Queue) skipReason(x *Entry) string {
	if !x.Away.IsZero() {
		return "away: its wait ended, its place is kept until it asks again"
	}
	if q.abandoned(x) {
		return "away: its waiting command ended"
	}
	var why []string
	for _, m := range q.slotsOf(x.Resource) {
		w := q.ineligibleWhy(x, m)
		if w == "" {
			return ""
		}
		why = append(why, w)
	}
	return "cannot take a slot: " + strings.Join(why, "; ")
}

// capable reports whether some member of pool r could ever meet the needs (health aside).
func (q *Queue) capable(r *Resource, needs []string) bool {
	if len(needs) == 0 || len(r.Members) == 0 {
		return true
	}
	for _, m := range r.Members {
		if mr := q.res[m]; mr != nil && Meets(mr.Facts, needs) {
			return true
		}
	}
	return false
}

// heldOf is the slots member m has in hand right now (a direct hold on it and a pool's hold on it) over weight (#27856).
func (q *Queue) heldOf(m string) float64 {
	mr := q.res[m]
	if mr == nil {
		return 0
	}
	held := 0
	for _, e := range q.entries {
		if !e.Waiting() && (e.Resource == m || e.Member == m) {
			held++
		}
	}
	return float64(held) / float64(mr.weight())
}

// byUse orders members: the one with the fewest slots in hand for its size first (two claims seconds apart must not both land on a box that is already busy while another sits idle, #27856), then lowest use in the
// last hour, then the one granted longest ago, then the listed order. With nothing held (runs one after another) the hour's use decides, as before.
func (q *Queue) byUse(members []string) []string {
	out := append([]string(nil), members...)
	held := map[string]float64{}
	use := map[string]float64{}
	last := map[string]time.Time{}
	for _, m := range out {
		held[m], use[m], last[m] = q.heldOf(m), q.useOf(m), q.lastGrant(m)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if held[a] != held[b] {
			return held[a] < held[b]
		}
		if use[a] != use[b] {
			return use[a] < use[b]
		}
		return last[a].Before(last[b])
	})
	return out
}
