package board

import (
	"context"
	"fmt"
	"github.com/jmoiron/sqlx"
	"log"
	"strings"
)

func (s *Store) migrateBoardColumns(ctx context.Context) {
	// Migrations for existing DBs — ALTER TABLE ADD COLUMN is idempotent
	// (fails with "duplicate column" on re-run, which is expected and ignored).
	alterColumns := []string{
		"ALTER TABLE board_subscribers ADD COLUMN receive_mode TEXT NOT NULL DEFAULT 'mentions'",
		"ALTER TABLE board_messages ADD COLUMN target_group_id TEXT",
		"ALTER TABLE board_subscribers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1",
		"ALTER TABLE board_subscribers ADD COLUMN can_peek INTEGER NOT NULL DEFAULT 0",
		"ALTER TABLE board_subscribers ADD COLUMN reviews_only INTEGER NOT NULL DEFAULT 0",
		"ALTER TABLE board_subscribers ADD COLUMN review_areas TEXT NOT NULL DEFAULT ''",
		"ALTER TABLE board_subscribers ADD COLUMN subscriber_id TEXT",
		"ALTER TABLE board_subscribers ADD COLUMN session_name TEXT",
		"ALTER TABLE board_messages ADD COLUMN subscriber_id TEXT",
		"ALTER TABLE board_groups ADD COLUMN subscriber_id TEXT",
		"ALTER TABLE board_tasks ADD COLUMN session_id TEXT",
		"ALTER TABLE board_tasks ADD COLUMN last_activity_at TEXT",
		"ALTER TABLE board_tasks ADD COLUMN edited_at TEXT",
		"ALTER TABLE board_tasks ADD COLUMN idle_snoozed_until TEXT",
		"ALTER TABLE board_tasks ADD COLUMN cost_usd REAL",
		"ALTER TABLE board_tasks ADD COLUMN input_tokens INTEGER",
		"ALTER TABLE board_tasks ADD COLUMN output_tokens INTEGER",
		"ALTER TABLE board_tasks ADD COLUMN cache_read_tokens INTEGER",
		"ALTER TABLE board_tasks ADD COLUMN cache_write_tokens INTEGER",
		"ALTER TABLE board_tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 1",
		"ALTER TABLE board_tasks ADD COLUMN initial_instructions TEXT NOT NULL DEFAULT ''",
		"ALTER TABLE board_messages ADD COLUMN external_json TEXT",
		"ALTER TABLE board_messages ADD COLUMN origin TEXT",
		"ALTER TABLE board_messages ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0",
		"ALTER TABLE board_messages ADD COLUMN hub_user TEXT",
		"ALTER TABLE board_messages ADD COLUMN task_id INTEGER",                      // the task a reply answers (#5463): null for every message that is not a reply to a task
		"ALTER TABLE board_messages ADD COLUMN no_answer INTEGER NOT NULL DEFAULT 0", // a post that arrived through a Hub link that may not answer asks (#20413): never counts as an answer, by reply or by @mention
		"ALTER TABLE board_messages ADD COLUMN via_link TEXT",                        // the Hub link and person a tunneled post arrived through (#20387); NULL for a local post, added after no_answer
		"ALTER TABLE board_messages ADD COLUMN via_hub_user TEXT",
		"ALTER TABLE board_messages ADD COLUMN skip_notify INTEGER NOT NULL DEFAULT 0", // internal log-only system confirmation post (task #28339): visible in board history/reads, skipped by unread wakeup queries
		"ALTER TABLE board_tasks ADD COLUMN parked_reason TEXT",
		"ALTER TABLE board_tasks ADD COLUMN parked_until TEXT",
		"ALTER TABLE board_tasks ADD COLUMN parked_at TEXT", // when the task was parked (#11660): the health check lists parks older than a day; NULL on a park made before it was recorded
		"ALTER TABLE board_tasks ADD COLUMN remind_at TEXT",
		"ALTER TABLE board_tasks ADD COLUMN reminded_at TEXT",
		// The earliest a task may start and the time by which someone must have picked it up (task #29401): both NULL for nearly every task. window_woken_at and deadline_alerted_at record that the one wake at the
		// window and the one alert for a missed deadline went out.
		"ALTER TABLE board_tasks ADD COLUMN not_before TEXT",
		"ALTER TABLE board_tasks ADD COLUMN handoff_deadline TEXT",
		"ALTER TABLE board_tasks ADD COLUMN window_woken_at TEXT",
		"ALTER TABLE board_tasks ADD COLUMN deadline_alerted_at TEXT",
		// the thinking level of the agent that claimed the task, as it was at the claim (#8915); NULL: not recorded (every older claim)
		"ALTER TABLE board_tasks ADD COLUMN claim_thinking TEXT",
		// the seconds of work done in the rounds before the last one: a send-back keeps what the author had already spent (#8968); NULL: none
		"ALTER TABLE board_tasks ADD COLUMN work_before_seconds REAL",
		// the claim and hand-in of each of those rounds, as JSON [[claimed, submitted], ...]: the commits of every round are the task's (#8999)
		"ALTER TABLE board_tasks ADD COLUMN work_windows TEXT",
		"ALTER TABLE board_subscribers ADD COLUMN session_joined_at TEXT",
	}
	for _, ddl := range alterColumns {
		if _, err := s.db.ExecContext(ctx, ddl); err != nil {
			if !strings.Contains(err.Error(), "duplicate column") {
				log.Printf("[board] migration warning: %v", err)
			}
			continue
		}
		if strings.Contains(ddl, "ADD COLUMN is_system") {
			// The column is new: mark the existing posts of Coral's own senders once (#3387).
			if _, err := s.db.ExecContext(ctx, "UPDATE board_messages SET is_system = 1 WHERE subscriber_id IN ('Coral Task Queue', 'Coral Health Monitor')"); err != nil {
				log.Printf("[board] migration warning: %v", err)
			}
		}
		if strings.Contains(ddl, "ADD COLUMN hub_user") {
			// A Coral Hub user's earlier posts were sent as that user (#3377, #3404).
			if _, err := s.db.ExecContext(ctx, "UPDATE board_messages SET hub_user = subscriber_id WHERE origin = 'hub_user'"); err != nil {
				log.Printf("[board] migration warning: %v", err)
			}
		}
	}
}

func (s *Store) backfillBoardSubscriberIDs(ctx context.Context) {
	// Backfill: save old session_id as session_name, then set subscriber_id from job_title.
	backfills := []struct {
		desc string
		sql  string
	}{
		{"backfill session_name", "UPDATE board_subscribers SET session_name = session_id WHERE session_name IS NULL"},
		{"backfill subscriber_id", "UPDATE board_subscribers SET subscriber_id = job_title WHERE subscriber_id IS NULL"},
		{"deduplicate subscribers", `DELETE FROM board_subscribers WHERE id NOT IN (
			SELECT MAX(id) FROM board_subscribers GROUP BY project, subscriber_id
		) AND subscriber_id IS NOT NULL`},
		{"mirror subscriber_id", "UPDATE board_subscribers SET session_id = subscriber_id WHERE subscriber_id IS NOT NULL AND session_id != subscriber_id"},
		{"backfill message subscriber_id", `UPDATE board_messages SET subscriber_id = COALESCE(
			(SELECT bs.subscriber_id FROM board_subscribers bs
			 WHERE bs.session_name = board_messages.session_id AND bs.project = board_messages.project
			 LIMIT 1),
			board_messages.session_id
		) WHERE subscriber_id IS NULL`},
		{"backfill group subscriber_id", `UPDATE board_groups SET subscriber_id = COALESCE(
			(SELECT bs.subscriber_id FROM board_subscribers bs
			 WHERE bs.session_name = board_groups.session_id AND bs.project = board_groups.project
			 LIMIT 1),
			board_groups.session_id
		) WHERE subscriber_id IS NULL`},
	}
	// The message backfill looks for rows with no subscriber_id, and scanned every message to find none (89 ms on 500,000, #9611). This index holds a row only while a message has none: empty after the
	// backfill, free on every write, and still the way a message an older binary wrote without one is found.
	if _, err := s.db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_board_messages_no_subscriber ON board_messages(id) WHERE subscriber_id IS NULL`); err != nil {
		log.Printf("[board] migration index of messages with no subscriber_id failed: %v", err)
	}
	for _, bf := range backfills {
		if _, err := s.db.ExecContext(ctx, bf.sql); err != nil {
			log.Printf("[board] migration %s failed: %v", bf.desc, err)
		}
	}
}

func (s *Store) createBoardLookupIndexes(ctx context.Context) {
	// Lookups by session name (notifier, waits) and by subscriber id across
	// boards. Both columns are migrated, so the indexes follow the ALTERs.
	for _, ddl := range []string{
		"CREATE INDEX IF NOT EXISTS idx_board_subscribers_session_name ON board_subscribers(session_name)",
		"CREATE INDEX IF NOT EXISTS idx_board_subscribers_subscriber ON board_subscribers(subscriber_id, project)",
		// The sender of a board's messages by id (#5354): "has the health monitor posted since I read?" is a seek, not a scan of the unread tail.
		// subscriber_id is a migrated column, so this index follows its ALTER too.
		"CREATE INDEX IF NOT EXISTS idx_board_messages_sender ON board_messages(project, subscriber_id, id)",
		// The same lookup with the sender compared case-insensitively (task #26743): the waiting-on-agent query compares lower(subscriber_id), which idx_board_messages_sender cannot answer. Additive; a failed build only logs.
		"CREATE INDEX IF NOT EXISTS idx_board_messages_sender_lower ON board_messages(project, lower(subscriber_id), id)",
		// Only the replies to a task are in it, so building it touches no old row (#5463).
		// The reads that cross every board (task #28921): the reminder sweep (30 s), the lapsed-park sweep (each minute) and the live list's current tasks scanned every task. remind_at and parked_until are migrated columns, so these follow their ALTERs.
		"CREATE INDEX IF NOT EXISTS idx_board_tasks_not_before ON board_tasks(not_before) WHERE not_before IS NOT NULL AND window_woken_at IS NULL",
		"CREATE INDEX IF NOT EXISTS idx_board_tasks_handoff ON board_tasks(handoff_deadline) WHERE handoff_deadline IS NOT NULL AND deadline_alerted_at IS NULL",
		"CREATE INDEX IF NOT EXISTS idx_board_tasks_remind ON board_tasks(remind_at) WHERE remind_at IS NOT NULL AND reminded_at IS NULL",
		"CREATE INDEX IF NOT EXISTS idx_board_tasks_parked_until ON board_tasks(parked_until) WHERE parked_until IS NOT NULL",
		"CREATE INDEX IF NOT EXISTS idx_board_tasks_status_session ON board_tasks(status, session_id)",
		"CREATE INDEX IF NOT EXISTS idx_board_messages_task ON board_messages(project, task_id, id) WHERE task_id IS NOT NULL",
		// The unique key board_groups(project, group_id, session_id) starts with the same two columns and answers the same lookups (task #28922, SQL audit 1.6). An older Coral that opens the file creates it again.
		"DROP INDEX IF EXISTS idx_board_groups_project_group",
	} {
		if _, err := s.db.ExecContext(ctx, ddl); err != nil {
			log.Printf("[board] index warning: %v", err)
		}
	}
}

// Rebuild from the existing schema so all columns, indexes, and personal-task
// projection triggers survive a status constraint upgrade. DDL is atomic.
func (s *Store) migrateTasksCheckConstraint(ctx context.Context) error {
	var schema string
	if err := s.db.GetContext(ctx, &schema, "SELECT sql FROM sqlite_master WHERE type='table' AND name='board_tasks'"); err != nil {
		return err
	}
	if strings.Contains(schema, "'review_pending'") {
		return nil
	}
	var objects []string
	if err := s.db.SelectContext(ctx, &objects, "SELECT sql FROM sqlite_master WHERE tbl_name='board_tasks' AND type IN ('index','trigger') AND sql IS NOT NULL"); err != nil {
		return err
	}
	// Foreign keys must be disabled outside the transaction during a table rebuild.
	// The store uses one connection; startup runs before it is exposed to callers.
	var foreignKeys int
	if err := s.db.GetContext(ctx, &foreignKeys, "PRAGMA foreign_keys"); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, "PRAGMA foreign_keys=OFF"); err != nil {
		return err
	}
	defer s.db.ExecContext(ctx, fmt.Sprintf("PRAGMA foreign_keys=%d", foreignKeys))
	return s.inTx(ctx, func(tx *sqlx.Tx) error {
		var sequence int64
		if err := tx.GetContext(ctx, &sequence, "SELECT COALESCE(MAX(seq),0) FROM sqlite_sequence WHERE name='board_tasks'"); err != nil {
			return err
		}
		schema = strings.Replace(schema, "board_tasks", "board_tasks_new", 1)
		schema = strings.Replace(schema, "'skipped'", "'skipped', 'review_pending'", 1)
		if !strings.Contains(schema, "'blocked'") {
			schema = strings.Replace(schema, "'skipped'", "'skipped', 'blocked'", 1)
		}
		if !strings.Contains(schema, "'draft'") {
			schema = strings.Replace(schema, "'skipped'", "'skipped', 'draft'", 1)
		}
		for _, statement := range append([]string{schema, "INSERT INTO board_tasks_new SELECT * FROM board_tasks", "DROP TABLE board_tasks", "ALTER TABLE board_tasks_new RENAME TO board_tasks"}, objects...) {
			if _, err := tx.ExecContext(ctx, statement); err != nil {
				return fmt.Errorf("migrate task review status: %w", err)
			}
		}
		if _, err := tx.ExecContext(ctx, "UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='board_tasks'", sequence); err != nil {
			return err
		}

		return nil
	})
}
