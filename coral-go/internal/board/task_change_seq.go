package board

import (
	"context"
	"strings"
	"sync"
)

// The task change counter (#25662): one number the database moves on every write that can change what BoardTaskStates reads, so the board status read (polled by every
// open sidebar) keeps a board's task states until a task changes instead of reloading and sorting every open task on each call. Triggers move it, so no writer of these
// tables can forget it. One counter for all boards, not one per board: a task's blockers can be on another board, and their status and title are part of its states.
// Tables: board_tasks (the tasks), task_workflows (reviews, and a review task is not held), task_dependencies (BlockedBy) and board_goals (a task in a proposed goal is held).
const taskChangeSeqTable = `CREATE TABLE IF NOT EXISTS board_task_change_seq (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL)`

var taskChangeSeqWatched = []string{"board_tasks", "task_workflows", "task_dependencies", "board_goals"}

func (s *Store) ensureTaskChangeSeqSchema(ctx context.Context) error {
	stmts := []string{taskChangeSeqTable, `INSERT OR IGNORE INTO board_task_change_seq (id, seq) VALUES (1, 0)`}
	for _, tbl := range taskChangeSeqWatched {
		for _, ev := range []string{"INSERT", "UPDATE", "DELETE"} {
			stmts = append(stmts, `CREATE TRIGGER IF NOT EXISTS `+tbl+`_change_seq_`+strings.ToLower(ev)+` AFTER `+ev+` ON `+tbl+` BEGIN UPDATE board_task_change_seq SET seq = seq + 1 WHERE id = 1; END`)
		}
	}
	for _, q := range stmts {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

// TaskChangeSeq is the task change counter's value: it moves after any write to a board's tasks, their workflows, dependencies or goals.
func (s *Store) TaskChangeSeq(ctx context.Context) (int64, error) {
	var n int64
	err := s.reader().GetContext(ctx, &n, `SELECT seq FROM board_task_change_seq WHERE id = 1`)
	return n, err
}

// BoardTaskStates is what the board status read reads of a board's tasks: ListOpenTaskStates, ListReviewStates and TasksUnderReview.
type BoardTaskStates struct {
	Open        []Task
	Reviews     []Task
	UnderReview map[int64]string
}

type taskStatesEntry struct {
	seq    int64
	states *BoardTaskStates
}

// taskStatesCache keeps each board's task states with the counter value read before them.
type taskStatesCache struct {
	mu      sync.Mutex
	entries map[string]taskStatesEntry
}

// taskStatesCacheBoards bounds the boards kept: past it the cache starts again (boards are few; a deleted board's entry must not stay for ever).
const taskStatesCacheBoards = 256

// BoardTaskStates returns the board's task states, read again only when the task change counter moved since they were read. The answer is shared between callers:
// read it, never change it. The counter is read before the states, so a write that lands between the two leaves a newer answer under an older counter, which the next
// call reads again; never an older answer under a newer counter.
func (s *Store) BoardTaskStates(ctx context.Context, project string) (*BoardTaskStates, error) {
	seq, err := s.TaskChangeSeq(ctx)
	if err != nil {
		return nil, err
	}
	c := &s.taskStates
	c.mu.Lock()
	e, ok := c.entries[project]
	c.mu.Unlock()
	if ok && e.seq == seq {
		return e.states, nil
	}
	st := &BoardTaskStates{}
	if st.Open, err = s.ListOpenTaskStates(ctx, project); err != nil {
		return nil, err
	}
	if st.Reviews, err = s.ListReviewStates(ctx, project); err != nil {
		return nil, err
	}
	if st.UnderReview, err = s.TasksUnderReview(ctx, project); err != nil {
		return nil, err
	}
	c.mu.Lock()
	if c.entries == nil || len(c.entries) >= taskStatesCacheBoards {
		c.entries = make(map[string]taskStatesEntry)
	}
	if cur, ok := c.entries[project]; !ok || cur.seq <= seq {
		c.entries[project] = taskStatesEntry{seq: seq, states: st}
	}
	c.mu.Unlock()
	return st, nil
}
