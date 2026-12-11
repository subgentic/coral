package board

import (
	"context"
	"strings"
	"time"
)

// OperatorAskTasks answers, for the tasks of the board that have a question to the Operator open in their Needs you, who asked it: task id -> the askers (lower case) of the open asks linked to that
// task (--task, or the asker's claimed task: board_ask_subjects). A task whose owner asked is waiting on the Operator: its silence is not a stall and a status post about it is not a second ask (task #25914).
func (s *Store) OperatorAskTasks(ctx context.Context, project string, now time.Time) (map[int64]map[string]bool, error) {
	open, err := s.OpenAsksOf(ctx, project, OperatorName, now)
	if err != nil || len(open) == 0 {
		return nil, err
	}
	out := map[int64]map[string]bool{}
	for _, a := range open {
		var taskID int64
		if err := s.reader().GetContext(ctx, &taskID, `SELECT task_id FROM board_ask_subjects WHERE project = ? AND message_id = ?`, project, a.MessageID); err != nil || taskID <= 0 {
			continue
		}
		if out[taskID] == nil {
			out[taskID] = map[string]bool{}
		}
		out[taskID][strings.ToLower(a.Asker)] = true
	}
	return out, nil
}

// OperatorAskOpenOnTask reports whether asker has a question to the Operator open on task.
func (s *Store) OperatorAskOpenOnTask(ctx context.Context, project, asker string, task int64, now time.Time) bool {
	m, err := s.OperatorAskTasks(ctx, project, now)
	return err == nil && task > 0 && m[task][strings.ToLower(asker)]
}
