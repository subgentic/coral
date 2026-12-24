package board

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/jmoiron/sqlx"
)

// A wait that would close a circle of agents each waiting on the next is refused (#29268). Two agents that each held a wait on the other stayed parked until the timeout, because neither could post.
// A wait on one's own name is not refused (see waitCycleCheck). Which waits name an agent: a message wait "from X" waits on X (X is a member's id or job title), and a task wait waits on the task's assignee. Bare, "any" and Operator waits name nobody in particular, so they never make an edge.

// WaitCycleError is a wait refused because the agent it waits on is already (through others) waiting on the agent asking.
type WaitCycleError struct {
	Chain []string // the agents on the way: the one asked of first, then each one it waits on, ending with the one waiting on the asker
	Waits []int64  // the existing waits that make the circle, in the same order
	Asker string
}

func (e *WaitCycleError) Error() string {
	if len(e.Chain) == 1 {
		return fmt.Sprintf("%s is already waiting on you (wait #%d); reply to them instead of waiting", e.Chain[0], e.Waits[0])
	}
	parts := make([]string, 0, len(e.Chain))
	for i, name := range e.Chain {
		next := e.Asker
		if i+1 < len(e.Chain) {
			next = e.Chain[i+1]
		}
		parts = append(parts, fmt.Sprintf("%s waits on %s (wait #%d)", name, nextName(next, e.Asker), e.Waits[i]))
	}
	return "waiting on " + e.Chain[0] + " would deadlock: " + strings.Join(parts, ", ") + "; reply to them instead of waiting"
}

func nextName(name, asker string) string {
	if name == asker {
		return "you"
	}
	return name
}

// ErrWaitCycle matches a WaitCycleError with errors.Is.
var ErrWaitCycle = errors.New("wait would deadlock")

func (e *WaitCycleError) Is(target error) bool { return target == ErrWaitCycle }

type waitNode struct {
	ID       int64  `db:"id"`
	Waiter   string `db:"waiter"`
	WaitType string `db:"wait_type"`
	Target   string `db:"target_id"`
}

// waitCycleCheck refuses the wait about to be inserted (asker waiting for waitType/target) when it closes a circle through the waits that are active and not past their time. It reads in tx, after the asker's own
// old wait was cancelled there, and the caller holds waitDispatchMu, so two waits registered at once cannot each miss the other.
func waitCycleCheck(ctx context.Context, tx *sqlx.Tx, project, nowStr, asker, waitType, target string) error {
	subs := []struct {
		ID    string `db:"subscriber_id"`
		Title string `db:"job_title"`
	}{}
	if err := tx.SelectContext(ctx, &subs, "SELECT subscriber_id, job_title FROM board_subscribers WHERE project = ? AND is_active = 1", project); err != nil {
		return fmt.Errorf("wait cycle check: %w", err)
	}
	resolve := func(name string) string { // the member a name stands for ("" when none): an id first, then a job title
		name = strings.TrimSpace(name)
		if name == "" || name == "*" {
			return ""
		}
		for _, s := range subs {
			if strings.EqualFold(s.ID, name) || SameIdentity(s.ID, name) {
				return s.ID
			}
		}
		for _, s := range subs {
			if s.Title != "" && strings.EqualFold(s.Title, name) {
				return s.ID
			}
		}
		return ""
	}
	taskOwner := func(id string) string {
		n, err := strconv.ParseInt(strings.TrimPrefix(strings.TrimSpace(id), "#"), 10, 64)
		if err != nil {
			return ""
		}
		var owner *string
		if err := tx.GetContext(ctx, &owner, "SELECT assigned_to FROM board_tasks WHERE id = ? AND board_id = ?", n, project); err != nil || owner == nil {
			return ""
		}
		return resolve(*owner)
	}
	waitsOn := func(wt, tg string) string {
		switch wt {
		case "message", "":
			return resolve(tg)
		case "task":
			return taskOwner(tg)
		}
		return ""
	}

	first := waitsOn(waitType, target)
	if first == "" {
		return nil
	}
	if first == asker {
		// A wait "from" the asker's own name is no circle: a same-named member of another team ends it with a cross-team post (every team has an "Orchestrator", #28774), and a task the asker owns is its own work.
		return nil
	}
	var rows []waitNode
	if err := tx.SelectContext(ctx, &rows, "SELECT id, subscriber_id AS waiter, wait_type, target_id FROM board_waits WHERE project = ? AND status = 'active' AND expires_at > ?", project, nowStr); err != nil {
		return fmt.Errorf("wait cycle check: %w", err)
	}
	byWaiter := map[string]waitNode{} // one active wait per member per board
	for _, w := range rows {
		byWaiter[w.Waiter] = w
	}
	// Walk from the agent asked of: each member has at most one wait, so the way is a chain.
	chain, ids := []string{first}, []int64{}
	seen := map[string]bool{first: true}
	for cur := first; ; {
		w, ok := byWaiter[cur]
		if !ok {
			return nil
		}
		next := waitsOn(w.WaitType, w.Target)
		if next == "" {
			return nil
		}
		ids = append(ids, w.ID)
		if next == asker {
			return &WaitCycleError{Chain: chain, Waits: ids, Asker: asker}
		}
		if seen[next] {
			return nil // a circle that does not include the asker: not this wait's doing
		}
		seen[next] = true
		chain = append(chain, next)
		cur = next
	}
}
