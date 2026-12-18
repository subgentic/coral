package board

import (
	"context"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"strings"
)

func (s *Store) ensureGoalsSchema(ctx context.Context) error {
	for _, stmt := range []string{
		`CREATE TABLE IF NOT EXISTS board_goals (
			id            INTEGER PRIMARY KEY AUTOINCREMENT,
			goal_uid      TEXT NOT NULL,
			board_id      TEXT NOT NULL,
			title         TEXT NOT NULL,
			outcome       TEXT NOT NULL DEFAULT '',
			done_when     TEXT NOT NULL DEFAULT '',
			state         TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('proposed', 'active', 'blocked', 'done', 'dropped')),
			blocked_on    TEXT NOT NULL DEFAULT '',
			driver        TEXT NOT NULL DEFAULT '',
			created_by    TEXT NOT NULL DEFAULT '',
			created_at    TEXT NOT NULL,
			updated_at    TEXT NOT NULL,
			closed_at     TEXT,
			closed_reason TEXT NOT NULL DEFAULT ''
		)`,
		// Preserve a task's departure before its new goal can hide unfinished work from the old goal.
		`CREATE TABLE IF NOT EXISTS board_goal_task_moves (
            board_id TEXT NOT NULL,
            goal_id INTEGER NOT NULL,
            task_id INTEGER NOT NULL,
            moved_at TEXT NOT NULL DEFAULT '',
            arrived_at TEXT NOT NULL DEFAULT '',
            PRIMARY KEY(board_id, goal_id, task_id)
        )`,

		`CREATE UNIQUE INDEX IF NOT EXISTS idx_board_goals_uid ON board_goals(goal_uid)`,
		`CREATE INDEX IF NOT EXISTS idx_board_goals_board ON board_goals(board_id, state, id)`,
		// A goal's uid is set at creation and never changes: a reference that outlives re-enrolling and board re-keys is made of it.
		`CREATE TRIGGER IF NOT EXISTS board_goals_uid_immutable BEFORE UPDATE OF goal_uid ON board_goals WHEN OLD.goal_uid IS NOT NEW.goal_uid
			BEGIN SELECT RAISE(ABORT, 'a goal uid is never changed'); END`,
		// The per-board change counter the feed's goals summary carries: one row per board, moved by the database itself on every goal write and every task change that touches a goal, so no
		// writer of board_tasks can forget it (the triggers are the census).
		// The goal events the feed can name (#7355): one row for what a counter move was (ids, a kind and the counter value it gave, never text), written by the same triggers as the move, in the same
		// transaction. Pruned by a periodic job (PruneGoalEvents): the feed's window is the newest few, and a connection that fell behind the window refetches.
		`CREATE TABLE IF NOT EXISTS board_goal_events (
			id       INTEGER PRIMARY KEY AUTOINCREMENT,
			board_id TEXT NOT NULL,
			goal_id  INTEGER NOT NULL,
			kind     TEXT NOT NULL,
			seq      INTEGER NOT NULL,
			at       TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_goal_events_board ON board_goal_events(board_id, id)`,
		`CREATE TABLE IF NOT EXISTS board_goal_meta (
			board_id   TEXT PRIMARY KEY,
			seq        INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL
		)`,
	} {
		if _, err := s.db.ExecContext(ctx, goalStamp(stmt)); err != nil {
			return err
		}
	}
	for _, ddl := range []string{"ALTER TABLE board_tasks ADD COLUMN goal_id INTEGER", "ALTER TABLE boards ADD COLUMN board_uid TEXT", "ALTER TABLE board_goals ADD COLUMN orchestrator_told_at TEXT", "ALTER TABLE board_goals ADD COLUMN closed_by TEXT NOT NULL DEFAULT ''"} {
		if _, err := s.db.ExecContext(ctx, ddl); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			return err
		}
	}
	// The goal decision fields (decision, recommendation, if_silent) and the answer are gone (#7300, the Operator's decision: a goal does not wait on a person): a database that has the columns drops them, after the
	// trigger that watches them, which is made again below without them.
	if _, err := s.db.ExecContext(ctx, `DROP TRIGGER IF EXISTS board_goals_seq_update`); err != nil {
		return err
	}
	for _, col := range []string{"decision", "recommendation", "if_silent", "answer"} {
		if _, err := s.db.ExecContext(ctx, "ALTER TABLE board_goals DROP COLUMN "+col); err != nil && !strings.Contains(err.Error(), "no such column") {
			return err
		}
	}
	const bump = `INSERT INTO board_goal_meta (board_id, seq, updated_at) VALUES (%s, 1, strftime('%%Y-%%m-%%dT%%H:%%M:%%SZ', 'now'))
		ON CONFLICT(board_id) DO UPDATE SET seq = seq + 1, updated_at = excluded.updated_at;`
	// event is the row for what the counter move above was (board, goal, kind), with the counter value it gave; cond (a SQL condition, "1" for always) lets one trigger write more than one.
	event := func(board, goal, kind, cond string) string {
		return fmt.Sprintf(` INSERT INTO board_goal_events (board_id, goal_id, kind, seq, at) SELECT %[1]s, %[2]s, '%[3]s', seq, strftime('%%Y-%%m-%%dT%%H:%%M:%%SZ', 'now') FROM board_goal_meta WHERE board_id = %[1]s AND (%[4]s);`, board, goal, kind, cond)
	}
	moved := func(board string) string { return fmt.Sprintf(bump, board) }
	const goalChanged = `OLD.title IS NOT NEW.title OR OLD.outcome IS NOT NEW.outcome OR OLD.done_when IS NOT NEW.done_when OR OLD.state IS NOT NEW.state OR OLD.blocked_on IS NOT NEW.blocked_on OR OLD.driver IS NOT NEW.driver
			OR OLD.closed_at IS NOT NEW.closed_at OR OLD.closed_reason IS NOT NEW.closed_reason`
	const wasClosed, nowClosed = `OLD.state IN ('done', 'dropped')`, `NEW.state IN ('done', 'dropped')`
	// A moved task still affects its former goals' completion hint. Publish their refresh events in
	// the same counter change as the task's current goal; no cross-board status is followed.
	departedEvent := func(board, task, current, kind string) string {
		return fmt.Sprintf(` INSERT INTO board_goal_events(board_id,goal_id,kind,seq,at)
            SELECT m.board_id,m.goal_id,'%s',meta.seq,strftime('%%Y-%%m-%%dT%%H:%%M:%%SZ','now')
            FROM board_goal_task_moves m JOIN board_goal_meta meta ON meta.board_id=m.board_id
            JOIN board_goals g ON g.board_id=m.board_id AND g.id=m.goal_id
            WHERE m.board_id=%s AND m.task_id=%s AND m.goal_id IS NOT %s;`, kind, board, task, current)
	}

	// A task with no goal is counted by the Goals page ("Tasks with no goal", noGoalOpenTasks), so adding, closing, reopening and deleting one moves the counter too (#27536). There is no event, having no goal to
	// name. The counter is moved only where there is one: a board that never had a goal shows no count and stays out of the feed's brief. A task that left a goal is told by the goal triggers above.
	const movedIfCounted = `UPDATE board_goal_meta SET seq = seq + 1, updated_at = strftime('%%Y-%%m-%%dT%%H:%%M:%%SZ', 'now') WHERE board_id = %s;`
	open := "('" + strings.Join(openTaskStatuses, "', '") + "')"
	countedOnly := func(row string) string {
		return fmt.Sprintf(`%[1]s.goal_id IS NULL AND NOT EXISTS(SELECT 1 FROM board_goal_task_moves m WHERE m.board_id=%[1]s.board_id AND m.task_id=%[1]s.id)`, row)
	}

	for _, stmt := range []string{
		`DROP TRIGGER IF EXISTS board_goal_record_task_move`, // dropped and made again: an older one stamps whole seconds (#25671)
		`CREATE TRIGGER board_goal_record_task_move AFTER UPDATE OF goal_id, board_id ON board_tasks
            WHEN OLD.goal_id IS NOT NEW.goal_id OR OLD.board_id IS NOT NEW.board_id
            BEGIN
                INSERT INTO board_goal_task_moves(board_id,goal_id,task_id,moved_at)
                SELECT OLD.board_id,OLD.goal_id,OLD.id,strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE OLD.goal_id IS NOT NULL AND OLD.goal_id > 0
                ON CONFLICT(board_id,goal_id,task_id) DO UPDATE SET moved_at=excluded.moved_at;
                INSERT INTO board_goal_task_moves(board_id,goal_id,task_id,arrived_at)
                SELECT NEW.board_id,NEW.goal_id,NEW.id,strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE NEW.goal_id IS NOT NULL AND NEW.goal_id > 0
                ON CONFLICT(board_id,goal_id,task_id) DO UPDATE SET arrived_at=excluded.arrived_at;
            END`,
		// The rollup's grouped count reads (board_id, goal_id, status) and nothing else of the task, so the index holds status and the count is index-only (#9584: 1.6 to 0.36 ms for a page of 40 goals). It is the older
		// (board_id, goal_id) index with a column more, so that one is dropped: the same write cost, the same lookups.
		`CREATE INDEX IF NOT EXISTS idx_board_tasks_goal_status ON board_tasks(board_id, goal_id, status) WHERE goal_id IS NOT NULL`,
		`DROP INDEX IF EXISTS idx_board_tasks_goal`,
		// A board's own uid (boards.board_uid) is set by CreateBoard only, is unique where there is one, and is never changed once set: no backfill (a board made before it has none).
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_boards_board_uid ON boards(board_uid) WHERE board_uid IS NOT NULL`,
		`CREATE TRIGGER IF NOT EXISTS boards_board_uid_immutable BEFORE UPDATE OF board_uid ON boards WHEN OLD.board_uid IS NOT NULL AND NEW.board_uid IS NOT OLD.board_uid
			BEGIN SELECT RAISE(ABORT, 'a board uid is never changed'); END`,
		// Each trigger moves the counter and writes the event of that move in one body (#7355), so a counter move and its event cannot part. They are dropped and made again so a database that has the older ones
		// (without the event) gets these. The update triggers fire only when a column they watch really changes (#7239): an UPDATE that writes the same values is not a change, and an open Goals view refreshes on this counter.
		`DROP TRIGGER IF EXISTS board_goals_seq_insert`,
		`CREATE TRIGGER board_goals_seq_insert AFTER INSERT ON board_goals BEGIN ` + moved("NEW.board_id") + event("NEW.board_id", "NEW.id", "goal_created", "1") + ` END`,
		`DROP TRIGGER IF EXISTS board_goals_seq_update`,
		`CREATE TRIGGER board_goals_seq_update AFTER UPDATE OF title, outcome, done_when, state, blocked_on, driver, closed_at, closed_reason ON board_goals
			WHEN (` + goalChanged + `) AND ((` + wasClosed + `) = (` + nowClosed + `))
			BEGIN ` + moved("NEW.board_id") + event("NEW.board_id", "NEW.id", "goal_updated", "1") + ` END`,
		`DROP TRIGGER IF EXISTS board_goals_seq_closed`,
		`CREATE TRIGGER board_goals_seq_closed AFTER UPDATE OF state ON board_goals WHEN NOT (` + wasClosed + `) AND (` + nowClosed + `)
			BEGIN ` + moved("NEW.board_id") + event("NEW.board_id", "NEW.id", "goal_closed", "1") + ` END`,
		`DROP TRIGGER IF EXISTS board_goals_seq_reopened`,
		`CREATE TRIGGER board_goals_seq_reopened AFTER UPDATE OF state ON board_goals WHEN (` + wasClosed + `) AND NOT (` + nowClosed + `)
			BEGIN ` + moved("NEW.board_id") + event("NEW.board_id", "NEW.id", "goal_reopened", "1") + ` END`,
		`DROP TRIGGER IF EXISTS board_goals_seq_delete`,
		`CREATE TRIGGER board_goals_seq_delete AFTER DELETE ON board_goals BEGIN ` + moved("OLD.board_id") + event("OLD.board_id", "OLD.id", "goal_deleted", "1") + ` END`,
		`DROP TRIGGER IF EXISTS board_tasks_goal_seq_insert`,
		`CREATE TRIGGER board_tasks_goal_seq_insert AFTER INSERT ON board_tasks WHEN NEW.goal_id IS NOT NULL BEGIN ` + moved("NEW.board_id") + event("NEW.board_id", "NEW.goal_id", "task_linked", "1") + ` END`,
		// a task's status changed, in the same goal: task_state; the goal changed (linked, unlinked or moved): one counter move, an event for the goal it left and one for the goal it joined
		`DROP TRIGGER IF EXISTS board_tasks_goal_seq_update`,
		`DROP TRIGGER IF EXISTS board_tasks_goal_seq_state`,
		`CREATE TRIGGER board_tasks_goal_seq_state AFTER UPDATE OF status, completed_at ON board_tasks
            WHEN OLD.goal_id IS NEW.goal_id AND (OLD.status IS NOT NEW.status OR OLD.completed_at IS NOT NEW.completed_at)
            AND (NEW.goal_id IS NOT NULL OR EXISTS(SELECT 1 FROM board_goal_task_moves m WHERE m.board_id=NEW.board_id AND m.task_id=NEW.id))
            BEGIN ` + moved("NEW.board_id") + event("NEW.board_id", "NEW.goal_id", "task_state", "NEW.goal_id IS NOT NULL") + departedEvent("NEW.board_id", "NEW.id", "NEW.goal_id", "task_state") + ` END`,
		`DROP TRIGGER IF EXISTS board_goal_departed_board_refresh`,
		`CREATE TRIGGER board_goal_departed_board_refresh AFTER UPDATE OF board_id ON board_tasks
            WHEN OLD.board_id IS NOT NEW.board_id AND (OLD.goal_id IS NOT NULL OR EXISTS(SELECT 1 FROM board_goal_task_moves m WHERE m.board_id=OLD.board_id AND m.task_id=OLD.id))
            BEGIN ` + moved("OLD.board_id") + event("OLD.board_id", "OLD.goal_id", "task_unlinked", "OLD.goal_id IS NOT NULL") + departedEvent("OLD.board_id", "OLD.id", "OLD.goal_id", "task_unlinked") + ` END`,
		`DROP TRIGGER IF EXISTS board_tasks_goal_seq_move`,
		`CREATE TRIGGER board_tasks_goal_seq_move AFTER UPDATE OF goal_id ON board_tasks WHEN OLD.goal_id IS NOT NEW.goal_id
			BEGIN ` + moved("NEW.board_id") + event("NEW.board_id", "OLD.goal_id", "task_unlinked", "OLD.goal_id IS NOT NULL AND OLD.board_id IS NEW.board_id") + event("NEW.board_id", "NEW.goal_id", "task_linked", "NEW.goal_id IS NOT NULL") + ` END`,
		`DROP TRIGGER IF EXISTS board_tasks_goal_seq_delete`,
		`CREATE TRIGGER board_tasks_goal_seq_delete AFTER DELETE ON board_tasks
            WHEN OLD.goal_id IS NOT NULL OR EXISTS(SELECT 1 FROM board_goal_task_moves m WHERE m.board_id=OLD.board_id AND m.task_id=OLD.id)
            BEGIN ` + moved("OLD.board_id") + event("OLD.board_id", "OLD.goal_id", "task_unlinked", "OLD.goal_id IS NOT NULL") + departedEvent("OLD.board_id", "OLD.id", "OLD.goal_id", "task_unlinked") + ` END`,
		`DROP TRIGGER IF EXISTS board_tasks_nogoal_seq_insert`,
		`CREATE TRIGGER board_tasks_nogoal_seq_insert AFTER INSERT ON board_tasks WHEN NEW.goal_id IS NULL AND NEW.status IN ` + open + `
			BEGIN ` + fmt.Sprintf(movedIfCounted, "NEW.board_id") + ` END`,
		`DROP TRIGGER IF EXISTS board_tasks_nogoal_seq_state`,
		`CREATE TRIGGER board_tasks_nogoal_seq_state AFTER UPDATE OF status ON board_tasks
            WHEN OLD.goal_id IS NULL AND (OLD.status IN ` + open + `) IS NOT (NEW.status IN ` + open + `) AND ` + countedOnly("NEW") + `
			BEGIN ` + fmt.Sprintf(movedIfCounted, "NEW.board_id") + ` END`,
		`DROP TRIGGER IF EXISTS board_tasks_nogoal_seq_delete`,
		`CREATE TRIGGER board_tasks_nogoal_seq_delete AFTER DELETE ON board_tasks WHEN OLD.status IN ` + open + ` AND ` + countedOnly("OLD") + `
			BEGIN ` + fmt.Sprintf(movedIfCounted, "OLD.board_id") + ` END`,
	} {
		if _, err := s.db.ExecContext(ctx, goalStamp(stmt)); err != nil {
			return err
		}
	}
	return nil
}

// goalStamp makes the stamp a goal trigger or statement writes the stored shape (timefmt.SQLNow): a whole-second "...:00Z" next to a task's
// "...:00.123456Z" sorts after it, so MAX and ORDER BY over the two picked the wrong one within the same second (#25671).
func goalStamp(sql string) string {
	return strings.NewReplacer(
		"strftime('%Y-%m-%dT%H:%M:%SZ', 'now')", timefmt.SQLNow,
		"strftime('%Y-%m-%dT%H:%M:%SZ','now')", timefmt.SQLNow,
	).Replace(sql)
}
