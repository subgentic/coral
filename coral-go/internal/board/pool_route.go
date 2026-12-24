// Routing a pool's task to one free member (goal #474, Pools 2).

package board

import (
	"context"
	"database/sql"
	"strings"
)

// PoolRouted is one task a routing pass assigned: the task as it is now, who got it and from which pool.
type PoolRouted struct {
	Task   *Task
	Member string
	Pool   string
}

// PoolActor is who the task's steps name for an assignment a pool made.
const PoolActor = "Coral"

// RoutePoolTasks gives each ready task that waits in a pool to one free member of that pool, and returns what it assigned. A task is ready when it is pending (not a draft, blocked, in review or finished), has no assignee, is
// not parked and not held in a backlog goal. A member is free when they are active, are not an Orchestrator, have no task in progress and no ready task already assigned, are not asleep, and skip (the caller's check of what
// the board cannot see, such as an agent at a person's prompt) does not pass them over. Tasks go highest priority first, then oldest; the member who has been idle longest gets the task; a member gets one task per pass. A
// task with no free member is left as it is, still in its pool. Passes are serialised, so two passes at once never give a member two tasks.
func (s *Store) RoutePoolTasks(ctx context.Context, project string, skip func(*Subscriber) bool) ([]PoolRouted, error) {
	s.routeMu.Lock()
	defer s.routeMu.Unlock()

	var waiting []struct {
		ID         int64  `db:"id"`
		PoolID     int64  `db:"pool_id"`
		Pool       string `db:"name"`
		ReleasedBy string `db:"released_by"` // the member who put it back in this pool: not given it again by a pass (#29022)
	}
	if err := s.db.SelectContext(ctx, &waiting,
		`SELECT board_tasks.id, p.id AS pool_id, p.name, COALESCE(lp.released_by, '') AS released_by FROM board_tasks
		 JOIN board_task_pools tp ON tp.task_id = board_tasks.id
		 JOIN board_pools p ON p.id = tp.pool_id AND p.board_id = board_tasks.board_id
		 LEFT JOIN board_task_last_pool lp ON lp.task_id = board_tasks.id AND lp.pool_id = tp.pool_id
		 WHERE board_tasks.board_id = ? AND board_tasks.status = 'pending' AND COALESCE(board_tasks.assigned_to, '') = ''
		 AND NOT `+parkedSQL+` AND NOT `+heldSQL+`
		 ORDER BY CASE board_tasks.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, board_tasks.created_at, board_tasks.id`, project); err != nil {
		return nil, err
	}
	if len(waiting) == 0 {
		return nil, nil
	}
	subs, err := s.ListSubscribers(ctx, project)
	if err != nil {
		return nil, err
	}
	asleep, _ := s.SleepingSubscribers(ctx, project)
	auto, _ := s.AutoAsleepSubscribers(ctx, project)

	var out []PoolRouted
	taken := map[string]bool{} // given a task in this pass
	members := map[int64][]string{}
	for _, w := range waiting {
		if _, ok := members[w.PoolID]; !ok {
			p, err := s.getPool(ctx, s.db, project, w.PoolID)
			if err != nil {
				return out, err
			}
			members[w.PoolID] = p.Members
		}
		var best *Subscriber
		var bestIdle string
		for i := range subs {
			sub := &subs[i]
			if taken[sub.SubscriberID] || !containsFold(members[w.PoolID], sub.SubscriberID) || (w.ReleasedBy != "" && strings.EqualFold(w.ReleasedBy, sub.SubscriberID)) {
				continue
			}
			if strings.TrimSpace(sub.SessionName) == "" || isOrchestrator(sub.SubscriberID, sub.JobTitle, sub.CanPeek) || asleep[sub.SubscriberID] || auto[sub.SubscriberID] || (skip != nil && skip(sub)) {
				continue
			}
			busy, err := s.memberIsBusy(ctx, project, sub.SubscriberID)
			if err != nil {
				return out, err
			}
			if busy {
				continue
			}
			idle, err := s.idleSince(ctx, project, sub)
			if err != nil {
				return out, err
			}
			if best == nil || idle < bestIdle {
				best, bestIdle = sub, idle
			}
		}
		if best == nil {
			continue // no free member: the task waits in its pool
		}
		res, err := s.db.ExecContext(ctx,
			`UPDATE board_tasks SET assigned_to = ?, claimed_at = NULL, session_id = NULL
			 WHERE id = ? AND board_id = ? AND status = 'pending' AND COALESCE(assigned_to, '') = ''`, best.SubscriberID, w.ID, project)
		if err != nil {
			return out, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			continue
		}
		if err := noteStep(ctx, s.db, project, w.ID, StepAssigned, PoolActor, best.SubscriberID, "routed from pool "+w.Pool); err != nil {
			return out, err
		}
		task, err := s.getTaskByID(ctx, project, w.ID)
		if err != nil {
			return out, err
		}
		taken[best.SubscriberID] = true
		out = append(out, PoolRouted{Task: task, Member: best.SubscriberID, Pool: w.Pool})
	}
	return out, nil
}

// memberIsBusy: the member has a task in progress, or a ready task already assigned to them.
func (s *Store) memberIsBusy(ctx context.Context, project, member string) (bool, error) {
	var n int
	err := s.db.GetContext(ctx, &n,
		`SELECT COUNT(1) FROM board_tasks WHERE board_id = ? AND assigned_to = ? COLLATE NOCASE
		 AND ((`+holdsSlotSQL+`) OR (status = 'pending' AND NOT `+parkedSQL+` AND NOT `+heldSQL+`))`, project, member)
	return n > 0, err
}

// idleSince is when the member last finished a task, or when they joined if they have not: the earlier, the longer idle.
func (s *Store) idleSince(ctx context.Context, project string, sub *Subscriber) (string, error) {
	var last sql.NullString
	if err := s.db.GetContext(ctx, &last, `SELECT MAX(completed_at) FROM board_tasks WHERE board_id = ? AND assigned_to = ? COLLATE NOCASE`, project, sub.SubscriberID); err != nil {
		return "", err
	}
	if last.Valid && last.String != "" {
		return last.String, nil
	}
	return sub.SubscribedAt, nil
}

// BoardsWithWaitingPoolTasks lists the boards that have a pending, unassigned task in a pool: the boards a routing pass can do something for.
func (s *Store) BoardsWithWaitingPoolTasks(ctx context.Context) ([]string, error) {
	var boards []string
	err := s.db.SelectContext(ctx, &boards,
		`SELECT DISTINCT board_tasks.board_id FROM board_tasks JOIN board_task_pools tp ON tp.task_id = board_tasks.id
		 WHERE board_tasks.status = 'pending' AND COALESCE(board_tasks.assigned_to, '') = ''`)
	return boards, err
}
