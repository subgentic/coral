package resourcequeue

import (
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Handouts (task #24837, the queues spec's slice 3): a slot can hand its holder named values, a port range, a folder, a name. A handout is a statement, never a fence: Coral
// does not stop an agent from binding another port, it makes the right port the easy one. Three kinds:
//   - range: a number range cut into equal parts, one per slot (slot 1 gets From..From+Each-1, slot 2 the next Each numbers ...);
//   - template: text with {slot} in it, "/tmp/ts-{slot}";
//   - list: one value per slot, in order.
const (
	HandoutRange    = "range"
	HandoutTemplate = "template"
	HandoutList     = "list"
)

// Limits of a handout, so a definition stays small and plain text.
const (
	MaxHandouts    = 8
	MaxHandoutText = 200
)

// ErrBadHandout says what a handout must look like.
var ErrBadHandout = errors.New("resourcequeue: a handout is a name (lowercase letters, digits and _, up to 16) with a range (from-to and how many each), a template with {slot}, or a list with one value per slot; values are letters, digits and . _ / : - only; up to 8 handouts")

var (
	handoutNameRe = regexp.MustCompile(`^[a-z][a-z0-9_]{0,15}$`)
	handoutTextRe = regexp.MustCompile(`^[A-Za-z0-9._/:-]+$`)
)

// Handout is one named value a slot gives its holder.
type Handout struct {
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`
	From     int      `json:"from,omitempty"`     // range: the first number
	To       int      `json:"to,omitempty"`       // range: the last number
	Each     int      `json:"each,omitempty"`     // range: how many numbers one slot gets
	Template string   `json:"template,omitempty"` // template: text with {slot}
	List     []string `json:"list,omitempty"`     // list: one value per slot
}

// HandoutValue is a handout as one holder was given it. A range has From and To, the others a Value.
type HandoutValue struct {
	Name  string `json:"name"`
	Kind  string `json:"kind"`
	From  int    `json:"from,omitempty"`
	To    int    `json:"to,omitempty"`
	Value string `json:"value,omitempty"`
}

// ValidHandouts checks a resource's handouts against its slot count: every slot must get a value.
func ValidHandouts(hs []Handout, slots int) error {
	if len(hs) > MaxHandouts {
		return ErrBadHandout
	}
	seen := map[string]bool{}
	for _, h := range hs {
		if !handoutNameRe.MatchString(h.Name) || seen[h.Name] {
			return ErrBadHandout
		}
		seen[h.Name] = true
		switch h.Kind {
		case HandoutRange:
			if h.From < 1 || h.To > 65535 || h.Each < 1 || h.Each > 65535 || h.To < h.From || (h.To-h.From+1) < slots*h.Each {
				return fmt.Errorf("%w: handout %s: the range must be inside 1-65535 and hold %d slots of %d each", ErrBadHandout, h.Name, slots, h.Each)
			}
		case HandoutTemplate:
			if err := validHandoutText(strings.ReplaceAll(h.Template, "{slot}", "0")); err != nil {
				return fmt.Errorf("%w: handout %s", err, h.Name)
			}
		case HandoutList:
			if len(h.List) < slots {
				return fmt.Errorf("%w: handout %s: a list needs a value for each of the %d slots", ErrBadHandout, h.Name, slots)
			}
			for _, v := range h.List {
				if err := validHandoutText(v); err != nil {
					return fmt.Errorf("%w: handout %s", err, h.Name)
				}
			}
		default:
			return ErrBadHandout
		}
	}
	return nil
}

func validHandoutText(s string) error {
	if s == "" || len(s) > MaxHandoutText || !handoutTextRe.MatchString(s) {
		return ErrBadHandout
	}
	return nil
}

// HandoutValues is what slot n (1 is the first) of this resource hands its holder, in the order the handouts are defined. A handout with no value for that slot is left out.
func (r Resource) HandoutValues(n int) []HandoutValue {
	var out []HandoutValue
	if n < 1 {
		return nil
	}
	for _, h := range r.Handouts {
		switch h.Kind {
		case HandoutRange:
			from := h.From + (n-1)*h.Each
			if to := from + h.Each - 1; to <= h.To {
				out = append(out, HandoutValue{Name: h.Name, Kind: h.Kind, From: from, To: to})
			}
		case HandoutTemplate:
			out = append(out, HandoutValue{Name: h.Name, Kind: h.Kind, Value: strings.ReplaceAll(h.Template, "{slot}", strconv.Itoa(n))})
		case HandoutList:
			if n <= len(h.List) {
				out = append(out, HandoutValue{Name: h.Name, Kind: h.Kind, Value: h.List[n-1]})
			}
		}
	}
	return out
}

// HandoutEnv is the environment a command run under the claim gets: CORAL_HANDOUT_<NAME>_FROM and _TO for a range, CORAL_HANDOUT_<NAME> for the others.
func HandoutEnv(vs []HandoutValue) map[string]string {
	env := map[string]string{}
	for _, v := range vs {
		key := "CORAL_HANDOUT_" + strings.ToUpper(v.Name)
		if v.Kind == HandoutRange {
			env[key+"_FROM"], env[key+"_TO"] = strconv.Itoa(v.From), strconv.Itoa(v.To)
		} else {
			env[key] = v.Value
		}
	}
	return env
}

// HandoutWords is the grant's line for a person: "port 8450-8459, folder /tmp/ts-1".
func HandoutWords(vs []HandoutValue) string {
	parts := make([]string, 0, len(vs))
	for _, v := range vs {
		if v.Kind == HandoutRange {
			parts = append(parts, fmt.Sprintf("%s %d-%d", v.Name, v.From, v.To))
		} else {
			parts = append(parts, v.Name+" "+v.Value)
		}
	}
	return strings.Join(parts, ", ")
}

// freeSlot is the lowest slot number (1 is the first) of box m that no holder has. Holds from before slots were numbered get the lowest free numbers first, oldest hold first. Call it for a
// waiting entry, before it is marked granted: it counts only the holds already granted.
func (q *Queue) freeSlot(m string) int {
	used := map[int]bool{}
	var legacy []*Entry
	if r := q.res[m]; r != nil {
		for _, d := range r.Dirty {
			used[d.Slot] = true // a slot being cleaned is not free
		}
	}
	for _, e := range q.entries {
		if e.Waiting() || (e.Resource != m && e.Member != m) {
			continue
		}
		if e.Slot > 0 {
			used[e.Slot] = true
		} else {
			legacy = append(legacy, e)
		}
	}
	sort.Slice(legacy, func(i, j int) bool { return legacy[i].Granted.Before(legacy[j].Granted) })
	next := func() int {
		for n := 1; ; n++ {
			if !used[n] {
				used[n] = true
				return n
			}
		}
	}
	for _, e := range legacy {
		e.Slot = next()
	}
	return next()
}

// handoutsOf is what the hold e was handed: the values of the slot it holds on the box it holds (the member, for a pool's entry). Nil for a waiting entry or a box without handouts.
func (q *Queue) handoutsOf(e *Entry) []HandoutValue {
	if e.Waiting() || e.Slot < 1 {
		return nil
	}
	box := e.Resource
	if e.Member != "" {
		box = e.Member
	}
	r := q.res[box]
	if r == nil {
		return nil
	}
	return r.HandoutValues(e.Slot)
}
