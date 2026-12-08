package board

import (
	"context"
	"log/slog"
	"sort"
	"strings"
)

// The field checks of a playbook's workflow: step that guard task.create (#25146, design #25133 section 7): task.body and task.acceptance. A task made on the goal a playbook started is checked as it is made: at level
// require it is refused before anything is stored, with the words "needs_failed: <field> must be <check>"; at warn it is made and the miss is recorded as a rule warning on it, as the other rules do.
// A review task Coral makes, and a task made for another team's request, are not checked. The checks that guard a later move (task.worktree on task.submit_review) run with the other rules (requireMissing).

// createMiss is one field check a new task did not meet.
type createMiss struct{ rule, missing string }

// checkNeedsAtCreate runs the task.create checks of the rules of the goal the new task goes on. A require miss is the refusal; warn misses come back to be recorded once the task exists.
func (s *Store) checkNeedsAtCreate(ctx context.Context, goalID *int64, project, body string, opts *CreateTaskOpts) ([]createMiss, error) {
	if goalID == nil || (opts != nil && (opts.reviewTask || opts.remote != nil)) {
		return nil, nil
	}
	rules, ok := s.goalRules(ctx, project, *goalID)
	if !ok {
		return nil, nil
	}
	facts := TaskFacts{Body: body}
	var refused []string
	var warns []createMiss
	needs := append([]NeedRule(nil), rules.Needs...)
	sort.Slice(needs, func(i, j int) bool { return needs[i].Field < needs[j].Field })
	for _, n := range needs {
		if n.On != "task.create" {
			continue
		}
		level := rules.LevelOf(n.Field)
		if level == RuleLevelOff {
			continue
		}
		missing := needFinding(n, facts)
		if missing == "" {
			continue
		}
		if level == RuleLevelRequire {
			refused = append(refused, missing)
		} else {
			warns = append(warns, createMiss{n.Field, missing})
		}
	}
	if len(refused) > 0 {
		return nil, &GoalError{"needs_failed", strings.Join(refused, "; ") + ". The task is not made: give it what its playbook needs and add it again."}
	}
	return warns, nil
}

// recordCreateWarnings writes the warn-level misses of a task just made as open rule warnings.
func (s *Store) recordCreateWarnings(ctx context.Context, project string, taskID, goalID int64, misses []createMiss) {
	now := nowUTC()
	for _, m := range misses {
		if _, err := s.db.ExecContext(ctx, `INSERT INTO board_rule_warnings (task_id, board_id, goal_id, rule, missing, state, event, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', 'create', ?, ?)
			ON CONFLICT(task_id, rule) DO UPDATE SET missing = excluded.missing, state = 'open', event = excluded.event, updated_at = excluded.updated_at`, taskID, project, goalID, m.rule, m.missing, now, now); err != nil {
			slog.Warn("[playbook] a rule warning could not be recorded", "task", taskID, "rule", m.rule, "error", err)
		}
	}
}
