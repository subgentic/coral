package board

import "context"

// TaskHydration is the three fields a personal task's row takes from the board's task of the same id: its status, its workflow and what blocks it.
type TaskHydration struct {
	Status    string
	Workflow  TaskWorkflow
	BlockedBy []TaskDep
}

// HydrateTasks gives, for each id that is a task, what GetTask gives for those three fields, in a few IN (...) reads of the reader pool in place of the nine to eleven statements GetTask runs per task (#28935: the
// agent page's poll lists its personal tasks every half second). An id that is not a task is not in the map. As the list reads do (hydrateWorkflows, loadBlockedBy), a workflow or a dependency list that cannot be
// read leaves its part empty rather than failing the rest.
func (s *Store) HydrateTasks(ctx context.Context, ids []int64) (map[int64]TaskHydration, error) {
	out := make(map[int64]TaskHydration, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var tasks []Task
	err := forEachIDChunk(ids, func(ph string, args []any) error {
		var rows []Task
		if err := s.reader().SelectContext(ctx, &rows, "SELECT id, status FROM board_tasks WHERE id IN ("+ph+")", args...); err != nil {
			return err
		}
		tasks = append(tasks, rows...)
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.hydrateWorkflows(ctx, tasks)
	s.loadBlockedBy(ctx, tasks)
	for _, t := range tasks {
		out[t.ID] = TaskHydration{Status: t.Status, Workflow: t.Workflow, BlockedBy: t.BlockedBy}
	}
	return out, nil
}
