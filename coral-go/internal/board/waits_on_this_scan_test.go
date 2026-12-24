package board

import (
	"context"
	"fmt"
	"math/rand"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// waitsOnSessionsScan is WaitsOnSessions as it was before #29018, kept here as the reference the differential test compares the indexed one with., for each session that has any, what waits on it: its in-progress tasks (matched by the session that claimed them, or by the subscriber id they are assigned to on the board the
// session is subscribed to, never by a display name) and the open tasks of every board that wait on those. A session with no task in progress has nothing waiting. The map is keyed by WaitOwner.Key.
func (s *Store) waitsOnSessionsScan(ctx context.Context, owners []WaitOwner) (map[string]WaitsOnThis, error) {
	out := map[string]WaitsOnThis{}
	if len(owners) == 0 {
		return out, nil
	}
	byName := map[string]WaitOwner{}
	var names, sids []string
	for _, o := range owners {
		if o.SessionName != "" {
			byName[o.SessionName] = o
			names = append(names, o.SessionName)
		}
		if o.SessionID != "" {
			sids = append(sids, o.SessionID)
		}
	}
	var subs []waitSub
	if err := chunkStrings(names, func(marks string, args []any) error {
		var rows []struct {
			Name       string `db:"session_name"`
			Project    string `db:"project"`
			Subscriber string `db:"subscriber_id"`
		}
		if err := s.reader().SelectContext(ctx, &rows, `SELECT session_name, project, subscriber_id FROM board_subscribers WHERE is_active = 1 AND session_name IN (`+marks+`)`, args...); err != nil {
			return err
		}
		for _, r := range rows {
			subs = append(subs, waitSub{r.Project, r.Subscriber, r.Name})
		}
		return nil
	}); err != nil {
		return nil, err
	}
	subIDs := make([]string, 0, len(subs))
	for _, sb := range subs {
		subIDs = append(subIDs, sb.Subscriber)
	}
	type own struct {
		ID              int64
		Board, Assigned string
		SessionID       string
		Title, Priority string
	}
	var tasks []own
	collect := func(marks string, args []any, col string) error {
		var rows []struct {
			ID       int64   `db:"id"`
			Board    string  `db:"board_id"`
			Assigned *string `db:"assigned_to"`
			Session  *string `db:"session_id"`
			Title    string  `db:"title"`
			Priority string  `db:"priority"`
		}
		if err := s.reader().SelectContext(ctx, &rows, `SELECT id, board_id, assigned_to, session_id, title, priority FROM board_tasks WHERE status = 'in_progress' AND `+col+` IN (`+marks+`)`, args...); err != nil {
			return err
		}
		for _, r := range rows {
			t := own{ID: r.ID, Board: r.Board, Title: r.Title, Priority: r.Priority}
			if r.Assigned != nil {
				t.Assigned = *r.Assigned
			}
			if r.Session != nil {
				t.SessionID = *r.Session
			}
			tasks = append(tasks, t)
		}
		return nil
	}
	if err := chunkStrings(sids, func(marks string, args []any) error { return collect(marks, args, "session_id") }); err != nil {
		return nil, err
	}
	if err := chunkStrings(subIDs, func(marks string, args []any) error { return collect(marks, args, "assigned_to") }); err != nil {
		return nil, err
	}
	// each task is one task, however it matched
	seen := map[int64]bool{}
	mine := map[string][]own{} // owner key -> its in-progress tasks
	for _, t := range tasks {
		if seen[t.ID] {
			continue
		}
		seen[t.ID] = true
		for _, o := range owners {
			match := o.SessionID != "" && t.SessionID == o.SessionID
			if !match {
				if sb, ok := bySubScan(subs, byName, o); ok && t.Board == sb.Project && strings.EqualFold(t.Assigned, sb.Subscriber) {
					match = true
				}
			}
			if match {
				mine[o.Key] = append(mine[o.Key], t)
			}
		}
	}
	var ids []int64
	for _, ts := range mine {
		for _, t := range ts {
			ids = append(ids, t.ID)
		}
	}
	deps, err := s.dependentsOf(ctx, ids)
	if err != nil {
		return nil, err
	}
	for key, ts := range mine {
		byID := map[int64]waiter{}
		for _, t := range ts {
			byID[t.ID] = waiter{ID: t.ID, Title: t.Title, Priority: t.Priority} // the in-progress tasks are held up by what the session waits for
			for _, d := range deps[t.ID] {
				byID[d.ID] = d
			}
		}
		ws := make([]waiter, 0, len(byID))
		for _, w := range byID {
			ws = append(ws, w)
		}
		if info, ok := infoOf(ws, ""); ok {
			out[key] = info
		}
	}
	return out, nil
}

func bySubScan(subs []waitSub, byName map[string]WaitOwner, o WaitOwner) (waitSub, bool) {
	for _, sb := range subs {
		if w, ok := byName[sb.Name]; ok && w.Key == o.Key {
			return sb, true
		}
	}
	return waitSub{}, false
}

// #29018: the indexed WaitsOnSessions gives the answer the scan gave, over fleets that mix every way a task can belong to a session: its claim session, the subscriber it is assigned to on a board (any letter case), owners that
// share a session name, a name with several subscriptions (only the first counts), an inactive subscription, another board, a task that matches two owners, and tasks of every status with dependents on every board.
func TestWaitsOnSessionsMatchesTheScanOnMixedFleets(t *testing.T) {
	ctx := context.Background()
	for seed := int64(1); seed <= 6; seed++ {
		rng := rand.New(rand.NewSource(seed))
		s := waitsStore(t)
		boards := []string{"alpha", "beta", "gamma"}
		var owners []WaitOwner
		var subscribers []string
		nOwners := 12 + rng.Intn(20)
		for i := 0; i < nOwners; i++ {
			name := fmt.Sprintf("claude-%d", i)
			if i > 3 && rng.Intn(5) == 0 {
				name = fmt.Sprintf("claude-%d", rng.Intn(i)) // two owners under one session name
			}
			o := WaitOwner{Key: fmt.Sprintf("k%d", i), SessionName: name, SessionID: fmt.Sprintf("sid-%d", i)}
			switch rng.Intn(8) {
			case 0:
				o.SessionID = "" // no session id: matches by subscriber only
			case 1:
				o.SessionName = "" // no name: matches by session id only
			case 2:
				o.SessionID = fmt.Sprintf("sid-%d", rng.Intn(i+1)) // shares a session id
			}
			if i > 5 && rng.Intn(9) == 0 {
				o.Key = fmt.Sprintf("k%d", rng.Intn(i)) // the same key twice
			}
			owners = append(owners, o)
			if o.SessionName == "" {
				continue
			}
			for _, b := range boards { // each name is on one to three boards, as a subscriber named for the agent
				if rng.Intn(2) == 0 {
					continue
				}
				who := fmt.Sprintf("Dev %d", i)
				if rng.Intn(4) == 0 {
					who = fmt.Sprintf("Dev %d", rng.Intn(i+1)) // a subscriber id another name also holds
				}
				if _, err := s.Subscribe(ctx, b, who, "Developer", o.SessionName, nil, "all"); err == nil {
					subscribers = append(subscribers, who)
				}
			}
		}
		_, err := s.db.ExecContext(ctx, `UPDATE board_subscribers SET is_active = 0 WHERE id % 7 = 0`)
		require.NoError(t, err)
		statuses := []string{"in_progress", "in_progress", "in_progress", "pending", "blocked", "review_pending", "completed"}
		prios := []string{"critical", "high", "medium", "low"}
		var ids []int64
		boardOf := map[int64]string{}
		for i := 0; i < 120+rng.Intn(120); i++ {
			b := boards[rng.Intn(len(boards))]
			var deps []TaskDep
			picked := map[int64]bool{}
			for d, n := 0, rng.Intn(3); d < n && len(ids) >= 30; d++ { // only the first 30 tasks are depended on, so no chain is deeper than the store allows
				up := ids[rng.Intn(30)]
				if picked[up] {
					continue
				}
				picked[up] = true
				deps = append(deps, TaskDep{TaskID: up, BoardID: boardOf[up]})
			}
			task, err := s.CreateTaskWithOpts(ctx, b, fmt.Sprintf("Task %d", i), "", "medium", "lead", &CreateTaskOpts{BlockedBy: deps})
			require.NoError(t, err)
			ids = append(ids, task.ID)
			boardOf[task.ID] = b
			assigned, session := any(nil), any(nil)
			if len(subscribers) > 0 && rng.Intn(3) > 0 {
				who := subscribers[rng.Intn(len(subscribers))]
				if rng.Intn(3) == 0 {
					who = strings.ToUpper(who) // the subscriber id is matched without regard to case
				}
				assigned = who
			}
			if rng.Intn(3) == 0 {
				session = fmt.Sprintf("sid-%d", rng.Intn(nOwners+3))
			}
			_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = ?, priority = ?, assigned_to = ?, session_id = ? WHERE id = ?`,
				statuses[rng.Intn(len(statuses))], prios[rng.Intn(len(prios))], assigned, session, task.ID)
			require.NoError(t, err)
		}
		want, err := s.waitsOnSessionsScan(ctx, owners)
		require.NoError(t, err)
		got, err := s.WaitsOnSessions(ctx, owners)
		require.NoError(t, err)
		require.NotEmpty(t, want, "seed %d: the fleet must have waits, or this proves nothing", seed)
		require.Equal(t, want, got, "seed %d", seed)
	}
}

// foldKey agrees with strings.EqualFold, case folds beyond ASCII included.
func TestFoldKeyAgreesWithEqualFold(t *testing.T) {
	words := []string{"Dev", "DEV", "dev", "straße", "STRASSE", "ſ", "s", "S", "K", "k", "\u212a", "Ǆ", "ǅ", "ǆ", "", "é", "É", "x\xffy", "X\xffY"}
	for _, a := range words {
		for _, b := range words {
			require.Equal(t, strings.EqualFold(a, b), foldKey(a) == foldKey(b), "%q vs %q", a, b)
		}
	}
}
