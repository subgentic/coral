package board

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/clitext"
)

// Task pools (goal #474): the Orchestrator makes named pools of agents and gives a task to a pool instead of a person. A pool has a name and members (subscriber ids, never display names) per board.
// Every board has the built-in pool "Team": every member except Orchestrators, worked out when it is read, so it follows who joins and leaves. A task carries a pool or an assignee, never both.

const (
	// TeamPoolName is the built-in pool's name; no other pool may take it.
	TeamPoolName = "Team"
	maxPoolName  = 60
)

var (
	ErrPoolNotFound    = errors.New("pool not found")
	ErrPoolBuiltin     = errors.New("the Team pool is built in: it cannot be renamed, deleted or given members")
	ErrPoolName        = errors.New("a pool needs a name of 1 to 60 characters that no other pool of the board uses (Team is taken)")
	ErrPoolMember      = errors.New("a pool member must be a member of the board")
	ErrPoolAndAssignee = errors.New("a task has a pool or an assignee, never both")
)

// Pool is a named group of a board's agents.
type Pool struct {
	ID        int64    `db:"id" json:"id"`
	Board     string   `db:"board_id" json:"board_id"`
	Name      string   `db:"name" json:"name"`
	Builtin   bool     `db:"builtin" json:"builtin"`
	CreatedAt string   `db:"created_at" json:"created_at"`
	Members   []string `db:"-" json:"members"` // subscriber ids
	// Template is the approved worker (a name in the team's workers) Coral may start for a task that waits here with nobody free; "" means the task just waits. AutoLaunch is the switch for that,
	// OFF by default: the pool names a template, and only the Operator or the Orchestrator turns the launching on (goal #474, Pools 4).
	Template   string `db:"template" json:"template"`
	AutoLaunch bool   `db:"auto_launch" json:"auto_launch"`
}

// ensurePoolsSchema adds the pool tables: additive, so a database from an earlier release upgrades with no pools (Team is made on first read).
func (s *Store) ensurePoolsSchema(ctx context.Context) error {
	var hadPickups int
	if err := s.db.GetContext(ctx, &hadPickups, `SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'board_pool_pickups'`); err != nil {
		return err
	}
	for _, ddl := range []string{
		`CREATE TABLE IF NOT EXISTS board_pools (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			board_id TEXT NOT NULL,
			name TEXT NOT NULL,
			builtin INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL
		)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_board_pools_name ON board_pools(board_id, name COLLATE NOCASE)`,
		`CREATE TABLE IF NOT EXISTS board_pool_members (
			pool_id INTEGER NOT NULL,
			subscriber_id TEXT NOT NULL,
			PRIMARY KEY (pool_id, subscriber_id)
		)`,
		`CREATE TABLE IF NOT EXISTS board_task_pools (
			task_id INTEGER PRIMARY KEY,
			pool_id INTEGER NOT NULL
		)`,
		// Whoever sets an assignee, by any path (the claim, an edit, a review hand-off), takes the pool off the task.
		`CREATE TRIGGER IF NOT EXISTS board_task_pools_assigned AFTER UPDATE OF assigned_to ON board_tasks
			WHEN NEW.assigned_to IS NOT NULL AND NEW.assigned_to <> ''
			BEGIN DELETE FROM board_task_pools WHERE task_id = NEW.id; END`,
		// The named pool a task was in when it got an assignee, so a release puts it back there (#29022), and who released it last. It runs before the trigger above takes the pool off.
		`CREATE TABLE IF NOT EXISTS board_task_last_pool (
			task_id INTEGER PRIMARY KEY,
			pool_id INTEGER NOT NULL,
			released_by TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE TRIGGER IF NOT EXISTS board_task_pools_remember BEFORE UPDATE OF assigned_to ON board_tasks
			WHEN NEW.assigned_to IS NOT NULL AND NEW.assigned_to <> ''
			BEGIN INSERT OR REPLACE INTO board_task_last_pool(task_id, pool_id, released_by)
				SELECT tp.task_id, tp.pool_id, '' FROM board_task_pools tp JOIN board_pools p ON p.id = tp.pool_id WHERE tp.task_id = NEW.id AND p.builtin = 0; END`,
		// Every pickup from a pool, named or the built-in Team: who took the task and when, kept after the pool is taken off the task (task #29527, the Queues page's pool history). It runs before the
		// trigger above takes the pool off, like board_task_pools_remember, and writes only when the task really was in a pool.
		`CREATE TABLE IF NOT EXISTS board_pool_pickups (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			pool_id INTEGER NOT NULL,
			task_id INTEGER NOT NULL,
			agent TEXT NOT NULL,
			picked_up_at TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_pool_pickups_pool ON board_pool_pickups(pool_id, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_board_pool_pickups_task ON board_pool_pickups(task_id)`,
		`CREATE TRIGGER IF NOT EXISTS board_task_pools_picked BEFORE UPDATE OF assigned_to ON board_tasks
			WHEN NEW.assigned_to IS NOT NULL AND NEW.assigned_to <> ''
			BEGIN INSERT INTO board_pool_pickups(pool_id, task_id, agent, picked_up_at)
				SELECT tp.pool_id, NEW.id, NEW.assigned_to, strftime('%Y-%m-%dT%H:%M:%SZ', 'now') FROM board_task_pools tp WHERE tp.task_id = NEW.id; END`,
	} {
		if _, err := s.db.ExecContext(ctx, ddl); err != nil {
			return err
		}
	}
	if hadPickups == 0 {
		// A database from before the history: the pools' past pickups are what board_task_last_pool remembers (a named pool's task that got an assignee), so they show at once. Once only: the table is new.
		if _, err := s.db.ExecContext(ctx, `INSERT INTO board_pool_pickups(pool_id, task_id, agent, picked_up_at)
			SELECT lp.pool_id, t.id, COALESCE(NULLIF(t.assigned_to, ''), NULLIF(t.completed_by, ''), ''), COALESCE(NULLIF(t.claimed_at, ''), t.created_at)
			FROM board_task_last_pool lp JOIN board_tasks t ON t.id = lp.task_id JOIN board_pools p ON p.id = lp.pool_id
			ORDER BY COALESCE(NULLIF(t.claimed_at, ''), t.created_at), t.id`); err != nil {
			return err
		}
	}
	return s.ensurePoolLaunchSchema(ctx)
}

func cleanPoolName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || len([]rune(name)) > maxPoolName || strings.EqualFold(name, TeamPoolName) {
		return "", ErrPoolName
	}
	return name, nil
}

// ensureTeamPool makes the board's built-in pool if it is not there yet.
func (s *Store) ensureTeamPool(ctx context.Context, board string) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_pools WHERE board_id = ? AND builtin = 1`, board); err != nil || n > 0 {
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO board_pools(board_id, name, builtin, created_at) VALUES (?, ?, 1, ?)`, board, TeamPoolName, nowUTC())
	return err
}

// ensureTeamPoolOfKnownBoard is ensureTeamPool for a read path: a board that has no member, task or goal (a name anyone can put in a URL) gets no row (Security's note on Pools 1). Its pools list is empty.
func (s *Store) ensureTeamPoolOfKnownBoard(ctx context.Context, board string) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT (SELECT COUNT(1) FROM board_subscribers WHERE project = ?) + (SELECT COUNT(1) FROM board_tasks WHERE board_id = ?) + (SELECT COUNT(1) FROM boards WHERE id = ?)`, board, board, board); err != nil || n == 0 {
		return err
	}
	return s.ensureTeamPool(ctx, board)
}

// ListPools lists a board's pools: Team first, then the others by name.
func (s *Store) ListPools(ctx context.Context, board string) ([]Pool, error) {
	if err := s.ensureTeamPoolOfKnownBoard(ctx, board); err != nil {
		return nil, err
	}
	var pools []Pool
	if err := s.db.SelectContext(ctx, &pools, `SELECT id, board_id, name, builtin, created_at, template, auto_launch FROM board_pools WHERE board_id = ? ORDER BY builtin DESC, name COLLATE NOCASE`, board); err != nil {
		return nil, err
	}
	for i := range pools {
		if err := s.fillPoolMembers(ctx, &pools[i]); err != nil {
			return nil, err
		}
	}
	return pools, nil
}

// GetPool reads one pool of a board.
func (s *Store) GetPool(ctx context.Context, board string, id int64) (*Pool, error) {
	if err := s.ensureTeamPoolOfKnownBoard(ctx, board); err != nil {
		return nil, err
	}
	return s.getPool(ctx, s.db, board, id)
}

func (s *Store) getPool(ctx context.Context, q sqlx.QueryerContext, board string, id int64) (*Pool, error) {
	var p Pool
	err := sqlx.GetContext(ctx, q, &p, `SELECT id, board_id, name, builtin, created_at, template, auto_launch FROM board_pools WHERE id = ? AND board_id = ?`, id, board)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrPoolNotFound
	}
	if err != nil {
		return nil, err
	}
	if err := s.fillPoolMembers(ctx, &p); err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *Store) fillPoolMembers(ctx context.Context, p *Pool) error {
	p.Members = []string{}
	if p.Builtin {
		subs, err := s.ListSubscribers(ctx, p.Board)
		if err != nil {
			return err
		}
		for _, sub := range subs {
			if !isOrchestrator(sub.SubscriberID, sub.JobTitle, sub.CanPeek) {
				p.Members = append(p.Members, sub.SubscriberID)
			}
		}
		return nil
	}
	return s.db.SelectContext(ctx, &p.Members, `SELECT subscriber_id FROM board_pool_members WHERE pool_id = ? ORDER BY subscriber_id COLLATE NOCASE`, p.ID)
}

// CreatePool makes an empty pool.
func (s *Store) CreatePool(ctx context.Context, board, name string) (*Pool, error) {
	name, err := cleanPoolName(name)
	if err != nil {
		return nil, err
	}
	if err := s.ensureTeamPool(ctx, board); err != nil {
		return nil, err
	}
	res, err := s.execEnsuringBoard(ctx, board, `INSERT INTO board_pools(board_id, name, builtin, created_at) VALUES (?, ?, 0, ?)`, board, name, nowUTC())
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return nil, ErrPoolName
		}
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.GetPool(ctx, board, id)
}

// RenamePool renames a pool; its members and tasks keep it.
func (s *Store) RenamePool(ctx context.Context, board string, id int64, name string) error {
	p, err := s.GetPool(ctx, board, id)
	if err != nil {
		return err
	}
	if p.Builtin {
		return ErrPoolBuiltin
	}
	name, err = cleanPoolName(name)
	if err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE board_pools SET name = ? WHERE id = ? AND board_id = ?`, name, id, board); err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return ErrPoolName
		}
		return err
	}
	return nil
}

// DeletePool deletes a pool, and takes it off its tasks.
func (s *Store) DeletePool(ctx context.Context, board string, id int64) error {
	p, err := s.GetPool(ctx, board, id)
	if err != nil {
		return err
	}
	if p.Builtin {
		return ErrPoolBuiltin
	}
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, q := range []string{
		`DELETE FROM board_task_pools WHERE pool_id = ?`,
		`DELETE FROM board_task_last_pool WHERE pool_id = ?`,
		`DELETE FROM board_pool_pickups WHERE pool_id = ?`,
		`DELETE FROM board_pool_members WHERE pool_id = ?`,
		`DELETE FROM board_pools WHERE id = ?`,
	} {
		if _, err := tx.ExecContext(ctx, q, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// AddPoolMember puts a member of the board in a pool, by its subscriber id; adding one that is there is a no-op.
func (s *Store) AddPoolMember(ctx context.Context, board string, id int64, member string) error {
	p, err := s.GetPool(ctx, board, id)
	if err != nil {
		return err
	}
	if p.Builtin {
		return ErrPoolBuiltin
	}
	var canonical string
	err = s.db.GetContext(ctx, &canonical, `SELECT subscriber_id FROM board_subscribers WHERE project = ? AND subscriber_id = ? COLLATE NOCASE ORDER BY is_active DESC LIMIT 1`, board, strings.TrimSpace(member))
	if errors.Is(err, sql.ErrNoRows) {
		return ErrPoolMember
	}
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `INSERT OR IGNORE INTO board_pool_members(pool_id, subscriber_id) VALUES (?, ?)`, id, canonical)
	return err
}

// RemovePoolMember takes a member out of a pool; one that is not in it is a no-op.
func (s *Store) RemovePoolMember(ctx context.Context, board string, id int64, member string) error {
	p, err := s.GetPool(ctx, board, id)
	if err != nil {
		return err
	}
	if p.Builtin {
		return ErrPoolBuiltin
	}
	_, err = s.db.ExecContext(ctx, `DELETE FROM board_pool_members WHERE pool_id = ? AND subscriber_id = ? COLLATE NOCASE`, id, strings.TrimSpace(member))
	return err
}

// SetTaskPool gives a task to a pool (nil takes it off). A task with an assignee takes none.
func (s *Store) SetTaskPool(ctx context.Context, board string, taskID int64, poolID *int64) error {
	var assignee sql.NullString
	if err := s.db.GetContext(ctx, &assignee, `SELECT assigned_to FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, board); errors.Is(err, sql.ErrNoRows) {
		return sql.ErrNoRows
	} else if err != nil {
		return err
	}
	if poolID == nil {
		if _, err := s.db.ExecContext(ctx, `DELETE FROM board_task_last_pool WHERE task_id = ?`, taskID); err != nil { // taken off its pool on purpose: a later release has no pool to go back to
			return err
		}
		_, err := s.db.ExecContext(ctx, `DELETE FROM board_task_pools WHERE task_id = ?`, taskID)
		return err
	}
	if _, err := s.GetPool(ctx, board, *poolID); err != nil {
		return err
	}
	if assignee.Valid && assignee.String != "" {
		return ErrPoolAndAssignee
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM board_task_last_pool WHERE task_id = ?`, taskID); err != nil { // the pool named now is the task's pool
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_task_pools(task_id, pool_id) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET pool_id = excluded.pool_id`, taskID, *poolID)
	return err
}

// setTaskPool sets a task's Pool and PoolID from the pool row read with the task: none for a task with an assignee.
func setTaskPool(t *Task, id sql.NullInt64, name sql.NullString) {
	t.Pool, t.PoolID = nil, nil
	if (t.AssignedTo != nil && *t.AssignedTo != "") || !id.Valid || !name.Valid {
		return
	}
	n, i := name.String, id.Int64
	t.Pool, t.PoolID = &n, &i
}

// TeamPoolID is the id of a board's built-in Team pool, made if it is not there yet: the pool a task with no assignee waits in. It writes, so a read path never calls it.
func (s *Store) TeamPoolID(ctx context.Context, board string) (int64, error) {
	if err := s.ensureTeamPool(ctx, board); err != nil {
		return 0, err
	}
	var id int64
	err := s.db.GetContext(ctx, &id, `SELECT id FROM board_pools WHERE board_id = ? AND builtin = 1`, board)
	return id, err
}

// PoolIDByName is the id of the board's pool of that name (any case), or ErrPoolNotFound.
func (s *Store) PoolIDByName(ctx context.Context, board, name string) (int64, error) {
	pools, err := s.ListPools(ctx, board)
	if err != nil {
		return 0, err
	}
	for _, p := range pools {
		if strings.EqualFold(p.Name, strings.TrimSpace(name)) {
			return p.ID, nil
		}
	}
	return 0, ErrPoolNotFound
}

// poolClosedToSQL is true for a task that waits in a named pool the subscriber (its one argument) is not a member of: only that pool's members are offered it or may claim it (#29022). The built-in Team pool is
// every agent of the team, so it closes a task to nobody.
const poolClosedToSQL = `EXISTS (SELECT 1 FROM board_task_pools tp JOIN board_pools p ON p.id = tp.pool_id WHERE tp.task_id = board_tasks.id AND p.builtin = 0
	AND NOT EXISTS (SELECT 1 FROM board_pool_members m WHERE m.pool_id = tp.pool_id AND m.subscriber_id = ? COLLATE NOCASE))`

// NotInPoolError refuses a claim, by its number, of a task that waits in a named pool the claimer is not a member of.
type NotInPoolError struct {
	TaskID int64
	Pool   string
}

func (e *NotInPoolError) Error() string {
	return fmt.Sprintf("task #%d waits in pool %s and you are not a member of it: a member of the pool takes it, or the Orchestrator assigns it to you (coral-board task reassign %d --to \"Name\")", e.TaskID, clitext.Clean(e.Pool), e.TaskID)
}

// LastPoolID is the named pool a task was in when it last got an assignee, when that pool is still a pool of the board: where a release puts it back.
func (s *Store) LastPoolID(ctx context.Context, board string, taskID int64) (int64, bool) {
	var id int64
	err := s.db.GetContext(ctx, &id, `SELECT lp.pool_id FROM board_task_last_pool lp JOIN board_pools p ON p.id = lp.pool_id AND p.board_id = ? WHERE lp.task_id = ?`, board, taskID)
	return id, err == nil && id > 0
}

// returnToLastPool puts a task that has just lost its assignee back in the named pool it came from, and notes who gave it up: the next routing pass passes that member over, so a release is not handed
// straight back. A task that came from no named pool is left as it is.
func (s *Store) returnToLastPool(ctx context.Context, board string, taskID int64, releasedBy string) error {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO board_task_pools(task_id, pool_id)
		SELECT lp.task_id, lp.pool_id FROM board_task_last_pool lp JOIN board_pools p ON p.id = lp.pool_id AND p.board_id = ?
		WHERE lp.task_id = ? AND EXISTS (SELECT 1 FROM board_tasks t WHERE t.id = lp.task_id AND t.board_id = ? AND COALESCE(t.assigned_to, '') = '')
		ON CONFLICT(task_id) DO NOTHING`, board, taskID, board); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `UPDATE board_task_last_pool SET released_by = ? WHERE task_id = ?`, strings.TrimSpace(releasedBy), taskID)
	return err
}
