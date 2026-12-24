// Package board provides the message board store and HTTP handlers.
// It uses a separate SQLite database from the main Coral store.
package board

import (
	"context"
	"database/sql"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/subgentic/coral/internal/testguard"

	"time"

	"github.com/subgentic/coral/internal/dbcrypt"
	"github.com/subgentic/coral/internal/safego"

	"github.com/jmoiron/sqlx"
	_ "modernc.org/sqlite"
)

// Store provides message board operations with its own SQLite database.
type Store struct {
	waitTold                sync.Map // "project\x00subscriber" -> int64: the newest message a typed wait-resolved notice told the agent of (wait_told.go, #28774)
	artifactsRevision       artifactRevisions
	messagesRevision        messageRevisions            // board_msgs_rev on the live feed (task #25540, message_revisions.go)
	people                  peopleKey                   // the install's secret for person keys (hub_people.go)
	inboxMoved              atomic.Pointer[func()]      // told after a write a person's Needs you shows at once (a question, an Operator wait, a proposal; inbox_signature.go)
	settingsMu              sync.Mutex                  // the settings changes waiting to be told to a team's Orchestrator (settings_notice.go)
	settingsPending         map[string]*settingsPending // by board
	routeMu                 sync.Mutex                  // one routing pass of pool tasks at a time (pool_route.go)
	activityMu              sync.Mutex                  // one writer of the Activity record's chain at a time (operator_actions.go)
	dbPath                  string                      // the board file's path (the disk the message search index is built on)
	lastRead                atomic.Int64                // when the board was last read (unix nanoseconds): the index check waits until nobody is reading (#13310)
	db                      *sqlx.DB
	readDB                  *sqlx.DB
	scopeSlots              chan struct{}                       // the read scopes holding a transaction (read_scope.go, #25663); nil: no separate reader pool
	sessionsDB              *sqlx.DB                            // optional reference to the main sessions DB for cross-DB queries
	artifactPrep            atomic.Pointer[TaskArtifactPrep]    // prefetch of several boards' scans for the counter (#26744)
	artifactCounter         atomic.Pointer[TaskArtifactCounter] // the exact artifact counts of a board's tasks (#8591), set by the server; none: the workflow's own
	completionCheckRunner   CompletionCheckRunner
	completionChecksEnabled bool
	unreadCounts            unreadCountCache
	goalLists               goalListCache      // the last ListGoals read of each filter (goals.go)
	deleted                 deletedBoards      // boards deleted since the server started (#12995)
	numbered                numberedCache      // each board's numbered agent names (#4598)
	taskStates              taskStatesCache    // each board's task states until a task changes (task_change_seq.go, #25662)
	readSets                readSetCache       // each member's read set between the dock's polls (#8525)
	autoAsleepTags          autoAsleepTagCache // each board's auto-asleep members with an unread tag, until its messages or their reads move (auto_asleep_mentions.go, task #26151)
	noMentionIndex          bool               // tests: read as before the mention index (#4465)
	mentionMu               sync.Mutex
	mentionIndexAnswers     atomic.Int64 // queries the mention index answered (tests check it is used)
	mentionIndexedTo        atomic.Int64 // the mention index's watermark, -1 until read (see mention_index.go)
	waitChanges             waitSignal
	waitDispatchMu          sync.Mutex     // protects timeout claims/cursor and short wait mutations
	waitTimeoutClaims       map[int64]bool // under waitDispatchMu: claimed until callback/receipt completes
	waitTimeoutCursor       int64          // under waitDispatchMu: failed old targets cannot starve later waits
	stmts                   *hotStmts      // the hot fixed queries, prepared (#4463); nil: unprepared
	msgIndex                atomic.Int32   // the message search index's state (message_fts.go): off, building, ready
	msgIndexStop            atomic.Pointer[context.CancelFunc]
	msgIndexCheckStop       atomic.Pointer[context.CancelFunc] // the check of a complete index after open (message_fts.go)
	bg                      sync.WaitGroup                     // the index's background goroutines (build, check, drop): Close waits for them, so none still holds the file when it returns (#15022)
	msgIndexAnswers         atomic.Int64                       // searches the index answered (tests check it is used)
	reviewLog               forReviewLog                       // the tag and untag events of "for review" for the Hub's feed (#15996)
}

func isInMemoryPath(dbPath string) bool {
	return dbPath == ":memory:" || strings.HasPrefix(dbPath, "file::memory:") || strings.Contains(dbPath, "mode=memory")
}

func (s *Store) reader() readQ {
	s.lastRead.Store(time.Now().UnixNano()) // the board is being read: the one-time index check waits for a quiet moment (message_fts.go, #13310)
	if s.readDB != nil {
		return readQ{DB: s.readDB, s: s} // read through the request's read scope when it has one (read_scope.go, #25663)
	}
	return readQ{DB: s.db, s: s}
}

// Reader returns the read-only connection pool for the board database.
func (s *Store) Reader() *sqlx.DB {
	return s.reader().DB
}

// Writer returns the board database's single writing connection: no write runs beside a statement on it. The integrity check confirms a
// problem the read pool reports on it before the dashboard says "damaged" (#10831).
func (s *Store) Writer() *sqlx.DB {
	return s.db
}

// ReaderStats returns statistics for the read pool (or writer pool if in-memory).
func (s *Store) ReaderStats() sql.DBStats {
	return s.reader().Stats()
}

// SetSessionsDB sets an optional reference to the main sessions database,
// enabling cross-DB queries for session_id resolution and cost tracking.
// Ping runs SELECT 1 on the board database: with its single connection it waits while a
// query or transaction holds it (the stall watchdog's probe, #3262).
func (s *Store) Ping(ctx context.Context) error {
	var one int
	return s.db.GetContext(ctx, &one, "SELECT 1")
}

// PingReader runs SELECT 1 through the read pool, which Ping (the writer) never touches: it waits while every reader connection is held, the wedge of 2026-12-22 that no probe saw (#28631).
func (s *Store) PingReader(ctx context.Context) error {
	var one int
	db := s.readDB // not reader(): that marks the board as read, and the index check waits for a quiet moment (#13310)
	if db == nil {
		db = s.db
	}
	return db.GetContext(ctx, &one, "SELECT 1")
}

// PoolStats are the writer's and the read pool's connection counts and waits (the runtime line and the stall dump, #29003). The reader is the writer when there is no separate one.
func (s *Store) PoolStats() (writer, reader sql.DBStats) {
	writer = s.db.Stats()
	reader = writer
	if s.readDB != nil {
		reader = s.readDB.Stats()
	}
	return writer, reader
}

func (s *Store) SetSessionsDB(db *sqlx.DB) {
	s.sessionsDB = db
}

// SetCompletionCheckRunner installs the trusted registered-check runner. A
// nil runner makes registered checks fail explicitly as unavailable.
// SetCompletionCheckRunner has no production caller: it is exported for tests in server/routes.
func (s *Store) SetCompletionCheckRunner(runner CompletionCheckRunner) {
	s.completionCheckRunner = runner
}

// SetCompletionChecksEnabled is trusted server configuration used by tests and
// an explicit future rollout. Callers cannot enable checks through task input.
// SetCompletionChecksEnabled has no production caller: it is exported for tests in server/routes.
func (s *Store) SetCompletionChecksEnabled(enabled bool) {
	s.completionChecksEnabled = enabled
}

// CompletionChecksEnabled has no production caller: it is exported for tests in server/routes.
func (s *Store) CompletionChecksEnabled() bool { return s.completionChecksEnabled }

// NewStoreWithKey opens the board database with SQLCipher when key is set.
func NewStoreWithKey(dbPath, key string) (*Store, error) {
	return newStore(dbPath, key, false)
}

// NewStorePrepared opens a board database file that is a copy of one this build already migrated (boardtest makes it): the schema step is not run again. It is for tests,
// which open hundreds of stores: parsing the whole schema each time was a third of a heavy test's CPU. A file that is not a copy of this build's migrated database must not be
// opened with it.
func NewStorePrepared(dbPath string) (*Store, error) {
	return newStore(dbPath, "", true)
}

func newStore(dbPath, key string, schemaDone bool) (*Store, error) {
	testguard.CheckDataPath(dbPath)
	if key == "" {
		if err := dbcrypt.RejectEncryptedFile(dbPath); err != nil {
			return nil, err
		}
	}
	if key != "" {
		if err := dbcrypt.RequireAvailable(); err != nil {
			return nil, err
		}
	}
	dir := filepath.Dir(dbPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return nil, fmt.Errorf("create board db directory: %w", err)
	}

	driver := "sqlite"
	// journal_size_limit (16 MiB): the WAL is truncated back after a checkpoint (#4142).
	dsn := dbPath + "?_pragma=busy_timeout(30000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=temp_store(MEMORY)&_pragma=cache_size(-8000)&_pragma=journal_size_limit(16777216)"
	if key != "" {
		// The SQLCipher driver's own DSN keys: it ignores _pragma_ ones (#3454).
		driver = dbcrypt.EncryptedDriver
		dsn = dbcrypt.EncryptedDSN(dbPath, key, dbcrypt.DSNOptions{ForeignKeys: false})
	}
	db, err := sqlx.Open(driver, dsn)
	if err != nil {
		return nil, fmt.Errorf("open board database: %w", err)
	}
	db.SetMaxOpenConns(1)

	s := &Store{dbPath: dbPath, db: db, completionCheckRunner: NewLocalRegisteredCheckRunner(os.Getenv("CORAL_CHECK_WORKDIR")), completionChecksEnabled: completionChecksEnabledFromEnv()}
	if !schemaDone {
		if err := s.ensureSchema(context.Background()); err != nil {
			db.Close()
			return nil, err
		}
	}
	if err := s.recoverTaskReadiness(context.Background()); err != nil {
		db.Close()
		return nil, fmt.Errorf("recover task readiness: %w", err)
	}

	if isInMemoryPath(dbPath) {
		s.readDB = db
		s.stmts = prepareHotStmts(context.Background(), s.reader().DB)
		s.stmts.prepareWriter(context.Background(), s.db)
		s.applyMessageSearchIndexSetting()
		return s, nil
	}

	readDSN := dbPath + "?_pragma=busy_timeout(30000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=temp_store(MEMORY)&_pragma=cache_size(-8000)&_pragma=query_only(1)"
	if key != "" {
		readDSN = dbcrypt.EncryptedDSN(dbPath, key, dbcrypt.DSNOptions{ReadOnly: true, ForeignKeys: false})
	}
	readDB, err := sqlx.Open(driver, readDSN)
	if err != nil {
		db.Close()
		return nil, fmt.Errorf("open board read database: %w", err)
	}
	readDB.SetMaxOpenConns(4)
	readDB.SetMaxIdleConns(4)
	s.readDB = readDB
	s.scopeSlots = make(chan struct{}, readScopeSlots) // one fewer than the reader connections (read_scope.go)
	s.stmts = prepareHotStmts(context.Background(), s.reader().DB)
	s.stmts.prepareWriter(context.Background(), s.db)
	s.applyMessageSearchIndexSetting()
	return s, nil
}

// Close closes the database connection.
// closeWaitsForIndex is how long Close waits for the index's goroutines to end after cancelling them.
var closeWaitsForIndex = 3 * time.Second

func (s *Store) Close() error {
	if stop := s.msgIndexStop.Swap(nil); stop != nil {
		(*stop)() // a build in progress ends
	}
	if stop := s.msgIndexCheckStop.Swap(nil); stop != nil {
		(*stop)() // so does a check
	}
	// Cancelled is not finished: a build or check in the middle of a statement still holds a connection, and so the file (on Windows a folder with the board in it then cannot be removed, #15022). Wait for them,
	// for a bounded time: a query ends promptly on its cancelled context, and a Close must never hang on one that does not.
	done := make(chan struct{})
	go func() { defer safego.Recover("board/store:close waits for the index"); s.bg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(closeWaitsForIndex):
	}
	// The prepared statements first: each holds its pool connections' statements.
	firstErr := s.stmts.close()
	if s.readDB != nil && s.readDB != s.db {
		if err := s.readDB.Close(); err != nil {
			firstErr = err
		}
	}
	if err := s.db.Close(); err != nil && firstErr == nil {
		firstErr = err
	}
	return firstErr
}

// EncryptionSelfTest exercises the board database through the real store path
// for packaged-binary verification without touching an operator home.
func (s *Store) EncryptionSelfTest(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS coral_encryption_self_test(value TEXT)`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM coral_encryption_self_test`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO coral_encryption_self_test(value) VALUES('board-ok')`); err != nil {
		return err
	}
	var value string
	if err := s.db.GetContext(ctx, &value, `SELECT value FROM coral_encryption_self_test`); err != nil {
		return err
	}
	if value != "board-ok" {
		return fmt.Errorf("board encryption self-test sentinel = %q", value)
	}
	return nil
}

// UseDatabase initializes the task engine on a caller-owned SQLite connection.
// Personal tasks use this engine in their own database, separate from team boards.
// The caller retains responsibility for closing db.
func UseDatabase(ctx context.Context, db *sqlx.DB) (*Store, error) {
	s := &Store{db: db, completionCheckRunner: NewLocalRegisteredCheckRunner(os.Getenv("CORAL_CHECK_WORKDIR")), completionChecksEnabled: completionChecksEnabledFromEnv()}
	if err := s.ensureSchema(ctx); err != nil {
		return nil, err
	}
	return s, nil
}

// UseDatabasePrepared is UseDatabase for a database that is a copy of one this build already migrated (store.OpenPrepared, tests only): the schema step is not run again.
func UseDatabasePrepared(db *sqlx.DB) *Store {
	return &Store{db: db, completionCheckRunner: NewLocalRegisteredCheckRunner(os.Getenv("CORAL_CHECK_WORKDIR")), completionChecksEnabled: completionChecksEnabledFromEnv()}
}

// UseReadDatabase gives a Store made by UseDatabase a read-only connection pool of its own (task #29008): its reads then run beside the one writer connection instead of queueing behind it.
// The caller owns db and closes it; a Store made by UseDatabase does not. A nil db keeps reads on the writer connection.
func (s *Store) UseReadDatabase(db *sqlx.DB) { s.readDB = db }

func (s *Store) RecoverTaskReadiness(ctx context.Context) error { return s.recoverTaskReadiness(ctx) }

func nowUTC() string {
	return timefmt.Now()
}

// ── Subscribers ──────────────────────────────────────────────────────

// ── Messages ─────────────────────────────────────────────────────────

// ── Groups ───────────────────────────────────────────────────────────

// ── Projects ─────────────────────────────────────────────────────────

// ── Tasks ───────────────────────────────────────────────────────────

// ── Task Dependencies ────────────────────────────────────────────

// HasMessages reports whether the board database holds any message (an established install has; a fresh folder does not).
func (s *Store) HasMessages(ctx context.Context) (bool, error) {
	var has bool
	err := s.reader().GetContext(ctx, &has, `SELECT EXISTS(SELECT 1 FROM board_messages)`)
	return has, err
}
