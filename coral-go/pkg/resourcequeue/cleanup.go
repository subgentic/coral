package resourcequeue

import (
	"errors"
	"strconv"
	"strings"
)

// Cleanup (task #24838, the queues spec's slice 4): one shell line that runs when a slot goes back, however it goes back (released, a run's end, a kick, a lease that ran out), so the next holder never gets
// a dirty folder. The slot is closed to new grants while it runs and stays closed if it fails. Only the Operator, at this computer, sets the text; an Orchestrator's text is a proposal (CleanupProposed)
// that runs nothing until the Operator approves exactly those bytes.

// ErrBadCleanup says what a cleanup line must look like.
var ErrBadCleanup = errors.New("resourcequeue: a cleanup is plain text of at most 1024 bytes, with no NUL or control character but a line break and a tab; a pool has none of its own")

// ErrNoProposal is the answer to an approval of a proposal that is not there, or that changed since.
var ErrNoProposal = errors.New("resourcequeue: there is no such cleanup proposal waiting: it was changed, decided or never made")

// CleanupNone, as a redefine's cleanup, clears the box's cleanup.
const CleanupNone = "none"

// Dirty is a slot whose cleanup has not finished: it is running, or it failed and the slot stays closed.
type Dirty struct {
	Slot   int    `json:"slot"`
	Agent  string `json:"agent,omitempty"` // the holder it was taken back from, who is told if it fails
	Failed bool   `json:"failed,omitempty"`
	Why    string `json:"why,omitempty"` // a failed cleanup's cause, one line
}

// CleanupJob is one cleanup to run: the text with the slot's handouts, on the Box the slot is on.
type CleanupJob struct {
	Box    string
	Slot   int
	Agent  string
	Text   string
	Values []HandoutValue
}

// ValidCleanup checks a cleanup line; it has the shape of a prelude.
func ValidCleanup(c string) error {
	if ValidPrelude(c) != nil {
		return ErrBadCleanup
	}
	return nil
}

// CleanupText is the job's line with {name} replaced by a handout's value, and {name_from} and {name_to} by a range's ends (values are plain text, so they are safe in a shell line).
func CleanupText(text string, vs []HandoutValue) string {
	for _, v := range vs {
		if v.Kind == HandoutRange {
			text = strings.ReplaceAll(text, "{"+v.Name+"_from}", strconv.Itoa(v.From))
			text = strings.ReplaceAll(text, "{"+v.Name+"_to}", strconv.Itoa(v.To))
		} else {
			text = strings.ReplaceAll(text, "{"+v.Name+"}", v.Value)
		}
	}
	return text
}

func (r *Resource) dirtyAt(slot int) *Dirty {
	for i := range r.Dirty {
		if r.Dirty[i].Slot == slot {
			return &r.Dirty[i]
		}
	}
	return nil
}

// startCleanup closes the slot e held and queues its cleanup, when its box has one. Under the lock, from noteWhy: every end of a hold passes there once.
func (q *Queue) startCleanup(e *Entry) {
	box := e.Resource
	if e.Member != "" {
		box = e.Member
	}
	r := q.res[box]
	if r == nil || r.Cleanup == "" || e.Slot < 1 || r.dirtyAt(e.Slot) != nil {
		return
	}
	r.Dirty = append(r.Dirty, Dirty{Slot: e.Slot, Agent: e.Claimant.Agent})
	q.jobs = append(q.jobs, CleanupJob{Box: box, Slot: e.Slot, Agent: e.Claimant.Agent, Text: r.Cleanup, Values: r.HandoutValues(e.Slot)})
}

// Cleanups are the jobs of every slot still dirty. Only the Manager at its start asks for them: nothing is running then, so a slot left running by a restart runs again.
func (q *Queue) Cleanups(key string) []CleanupJob { return q.cleanups(key, false) }

// RetryCleanups are the jobs of the slots whose cleanup FAILED. Each is marked running at once (not Failed), so a second retry while it runs is a no-op: two copies of one line would delete the next holder's folder.
func (q *Queue) RetryCleanups(key string) []CleanupJob { return q.cleanups(key, true) }

func (q *Queue) cleanups(key string, onlyFailed bool) []CleanupJob {
	q.mu.Lock()
	defer q.mu.Unlock()
	var out []CleanupJob
	changed := false
	for k, r := range q.res {
		if key != "" && k != key {
			continue
		}
		for i := range r.Dirty {
			d := &r.Dirty[i]
			if onlyFailed {
				if !d.Failed {
					continue
				}
				d.Failed, d.Why, changed = false, "", true
			}
			out = append(out, CleanupJob{Box: k, Slot: d.Slot, Agent: d.Agent, Text: r.Cleanup, Values: r.HandoutValues(d.Slot)})
		}
	}
	if changed {
		_ = q.save()
	}
	return out
}

// CleanupDone is the end of a cleanup. Success opens the slot (the next waiter is granted it); a failure keeps it closed, says why in the status and tells the sink with a "cleanup failed" event.
func (q *Queue) CleanupDone(box string, slot int, failure string) error {
	q.mu.Lock()
	r := q.res[box]
	var d *Dirty
	if r != nil {
		d = r.dirtyAt(slot)
	}
	if d == nil {
		q.unlockEmit()
		return nil
	}
	var granted []Entry
	if failure == "" {
		rest := r.Dirty[:0:0]
		for _, x := range r.Dirty {
			if x.Slot != slot {
				rest = append(rest, x)
			}
		}
		r.Dirty = rest
		granted = q.fill(box)
		for _, p := range q.poolsWith(box) {
			granted = append(granted, q.fill(p)...)
		}
	} else {
		d.Failed, d.Why = true, oneLineText(failure)
		q.pend = append(q.pend, Event{At: q.now(), Kind: "cleanup failed", Resource: box, Agent: d.Agent, Why: d.Why})
	}
	err := q.save()
	q.unlockEmit()
	q.notify(granted)
	return err
}

func oneLineText(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// ProposeCleanup stores an Orchestrator's cleanup line as a proposal: nothing runs until the Operator approves exactly this text.
func (q *Queue) ProposeCleanup(key, text string) error {
	if text != CleanupNone {
		if err := ValidCleanup(text); err != nil {
			return err
		}
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	r := q.res[key]
	if r == nil {
		return ErrNoResource
	}
	if len(r.Members) > 0 || text == "" {
		return ErrBadCleanup
	}
	r.CleanupProposed = text
	return q.save()
}

// ApproveCleanup makes the proposed line the box's cleanup, only when text is exactly the proposal (a changed proposal is pending again). Deny drops the proposal.
func (q *Queue) ApproveCleanup(key, text string) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	r := q.res[key]
	if r == nil {
		return ErrNoResource
	}
	if r.CleanupProposed == "" || r.CleanupProposed != text {
		return ErrNoProposal
	}
	if text == CleanupNone {
		r.Cleanup = ""
	} else {
		r.Cleanup = text
	}
	r.CleanupProposed = ""
	return q.save()
}

// DenyCleanup drops the box's waiting proposal.
func (q *Queue) DenyCleanup(key string) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	r := q.res[key]
	if r == nil {
		return ErrNoResource
	}
	if r.CleanupProposed == "" {
		return ErrNoProposal
	}
	r.CleanupProposed = ""
	return q.save()
}
