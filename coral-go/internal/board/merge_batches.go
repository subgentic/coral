package board

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"github.com/jmoiron/sqlx"
	"regexp"
	"strings"
)

// The durable merge-batch record (task #24581, goal #378): what git and the review rounds cannot say about the changes of a merge queue: the order they are to land in, the batch each was tested in (its tested head
// and run), and a change sent back out of the queue with the reason. Landing itself is never typed: it stays read from git. Keyed by queue id, never by a team.

// MergeBatchStates are the stages of a batch, in order: building, testing (a run is in flight), passed or failed, landed.
var MergeBatchStates = []string{"building", "testing", "passed", "failed", "landed"}

// MergeBatch is one batch of a queue.
type MergeBatch struct {
	ID         int64   `json:"id"`
	QueueID    int64   `json:"queue_id"`
	Number     int     `json:"number"` // 1, 2, 3 within the queue
	State      string  `json:"state"`
	TestedHead string  `json:"tested_head"`
	Run        string  `json:"run"`                 // the CI run id or link
	Release    string  `json:"release"`             // the release the batch is planned for ("v2.1.31"), "" when none is named: git tags still decide where a change really is
	Branch     string  `json:"branch"`              // the release's branch, named by a person or agent (or by the queue's own release_branch pattern), once for the release: every batch of the release reads it; "" when none
	BranchBy   string  `json:"branch_by,omitempty"` // who named the release's branch ("" when none, or filled in from the queue's own rule: then the queue's creator's rule, shown as the rule)
	Note       string  `json:"note"`
	CreatedBy  string  `json:"created_by"`
	CreatedAt  string  `json:"created_at"`
	UpdatedAt  string  `json:"updated_at"`
	TaskIDs    []int64 `json:"task_ids"`
}

// MergeEntry is what the record holds about one task in one queue.
type MergeEntry struct {
	QueueID    int64  `json:"queue_id"`
	TaskID     int64  `json:"task_id"`
	Board      string `json:"board"`
	Batch      int    `json:"batch"` // the batch's number; 0 when it is in none
	Place      int    `json:"place"`
	Base       string `json:"base"`
	SentBack   bool   `json:"sent_back"`
	Reason     string `json:"reason"`
	SentBackBy string `json:"sent_back_by"`
	SentBackAt string `json:"sent_back_at"`
	AddedBy    string `json:"added_by"`
	AddedAt    string `json:"added_at"`
}

// ErrMergeRecordInvalid wraps a refusal of what a caller sent; ErrMergeRecordMissing says a batch or task is not there.
var (
	ErrMergeRecordInvalid = errors.New("invalid merge record")
	ErrMergeRecordMissing = errors.New("merge record not found")
)

func invalidRecord(msg string) error { return fmt.Errorf("%w: %s", ErrMergeRecordInvalid, msg) }

var hexSHA = regexp.MustCompile(`^[0-9a-fA-F]{7,64}$`)

func (s *Store) initMergeBatches(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS merge_batches (
			id INTEGER PRIMARY KEY AUTOINCREMENT, queue_id INTEGER NOT NULL, number INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'building',
			tested_head TEXT NOT NULL DEFAULT '', run_ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (queue_id, number))`,
		`CREATE TABLE IF NOT EXISTS merge_entries (
			queue_id INTEGER NOT NULL, task_id INTEGER NOT NULL, board_id TEXT NOT NULL, batch_id INTEGER, position INTEGER NOT NULL DEFAULT 0, base TEXT NOT NULL DEFAULT '',
			sent_back INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', sent_back_by TEXT NOT NULL DEFAULT '', sent_back_at TEXT NOT NULL DEFAULT '',
			added_by TEXT NOT NULL DEFAULT '', added_at TEXT NOT NULL, PRIMARY KEY (queue_id, task_id))`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	// the planned release (#24671): a database from before has none, so the column is added once
	var have int
	if err := s.db.GetContext(ctx, &have, `SELECT COUNT(*) FROM pragma_table_info('merge_batches') WHERE name = 'release'`); err != nil {
		return err
	}
	if have == 0 {
		if _, err := s.db.ExecContext(ctx, `ALTER TABLE merge_batches ADD COLUMN release TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
	}
	// the release's branch is stored once per release (#24840), never worked out from a version or from the branches git has
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS merge_release_branches (queue_id INTEGER NOT NULL, release TEXT NOT NULL, branch TEXT NOT NULL, set_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, PRIMARY KEY (queue_id, release))`)
	if err != nil {
		return err
	}
	if err := s.initTaskReleases(ctx); err != nil {
		return err
	}
	return s.initMergeSteps(ctx)
}

var releaseRE = regexp.MustCompile(`^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-[A-Za-z0-9.]{1,32})?$`)

// cleanRelease is a planned release as stored: "" or vX.Y.Z with an optional pre-release suffix.
func cleanRelease(v string) (string, error) {
	v = strings.TrimSpace(v)
	if v != "" && !strings.HasPrefix(v, "v") {
		v = "v" + v
	}
	if v != "" && !releaseRE.MatchString(v) {
		return "", invalidRecord("the release is a version like v2.1.31")
	}
	return v, nil
}

// StartMergeBatch opens the next batch of queue queueID.
func (s *Store) StartMergeBatch(ctx context.Context, queueID int64, who, run, release string) (*MergeBatch, error) {
	release, rerr := cleanRelease(release)
	if rerr != nil {
		return nil, rerr
	}
	run = strings.TrimSpace(run)
	if !ValidLabel(run, 300) {
		return nil, invalidRecord("the run must be plain text of at most 300 characters")
	}
	if q, err := s.GetMergeQueue(ctx, queueID); err != nil {
		return nil, err
	} else if q == nil {
		return nil, fmt.Errorf("%w: no such merge queue", ErrMergeRecordMissing)
	}
	now := nowUTC()
	// one statement picks the number, so two batches started at once cannot share it
	res, err := s.db.ExecContext(ctx, `INSERT INTO merge_batches (queue_id, number, state, run_ref, release, created_by, created_at, updated_at)
		SELECT ?, COALESCE(MAX(number), 0) + 1, 'building', ?, ?, ?, ?, ? FROM merge_batches WHERE queue_id = ?`, queueID, run, release, who, now, now, queueID)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.batchByID(ctx, id)
}

func (s *Store) batchByID(ctx context.Context, id int64) (*MergeBatch, error) {
	bs, err := s.mergeBatches(ctx, `WHERE id = ?`, id)
	if err != nil || len(bs) == 0 {
		return nil, err
	}
	return &bs[0], nil
}

// MergeBatchesOf lists a queue's batches, oldest first, each with the tasks in it in order.
func (s *Store) MergeBatchesOf(ctx context.Context, queueID int64) ([]MergeBatch, error) {
	return s.mergeBatches(ctx, `WHERE queue_id = ?`, queueID)
}

func (s *Store) mergeBatches(ctx context.Context, where string, args ...any) ([]MergeBatch, error) {
	rows, err := s.reader().QueryxContext(ctx, `SELECT id, queue_id, number, state, tested_head, run_ref, release, COALESCE((SELECT r.branch FROM merge_release_branches r WHERE r.queue_id = merge_batches.queue_id AND r.release = merge_batches.release), ''), COALESCE((SELECT r.set_by FROM merge_release_branches r WHERE r.queue_id = merge_batches.queue_id AND r.release = merge_batches.release), ''), note, created_by, created_at, updated_at FROM merge_batches `+where+` ORDER BY queue_id, number`, args...)
	if err != nil {
		return nil, err
	}
	out := []MergeBatch{}
	for rows.Next() {
		var b MergeBatch
		if err := rows.Scan(&b.ID, &b.QueueID, &b.Number, &b.State, &b.TestedHead, &b.Run, &b.Release, &b.Branch, &b.BranchBy, &b.Note, &b.CreatedBy, &b.CreatedAt, &b.UpdatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		b.TaskIDs = []int64{}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	if len(out) == 0 {
		return out, nil
	}
	// the tasks of every batch in one read, in batch and position order (task #28924; it was one read per batch)
	at := make(map[int64]int, len(out))
	ids := make([]int64, len(out))
	for i := range out {
		at[out[i].ID] = i
		ids[i] = out[i].ID
	}
	for lo := 0; lo < len(ids); lo += askPrefetchChunk {
		q, args, err := sqlx.In(`SELECT batch_id, task_id FROM merge_entries WHERE batch_id IN (?) ORDER BY batch_id, position, task_id`, ids[lo:min(lo+askPrefetchChunk, len(ids))])
		if err != nil {
			return nil, err
		}
		trs, err := s.reader().QueryxContext(ctx, s.reader().Rebind(q), args...)
		if err != nil {
			return nil, err
		}
		for trs.Next() {
			var batch, t int64
			if err := trs.Scan(&batch, &t); err != nil {
				trs.Close()
				return nil, err
			}
			out[at[batch]].TaskIDs = append(out[at[batch]].TaskIDs, t)
		}
		err = trs.Err()
		trs.Close()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// batchOf finds batch number of a queue.
func (s *Store) batchOf(ctx context.Context, queueID int64, number int) (*MergeBatch, error) {
	bs, err := s.mergeBatches(ctx, `WHERE queue_id = ? AND number = ?`, queueID, number)
	if err != nil {
		return nil, err
	}
	if len(bs) == 0 {
		return nil, fmt.Errorf("%w: no batch %d in that queue", ErrMergeRecordMissing, number)
	}
	return &bs[0], nil
}

// MergeTaskBoard is the board a task is on (ErrMergeRecordMissing when there is none).
func (s *Store) MergeTaskBoard(ctx context.Context, taskID int64) (string, error) {
	return s.taskBoard(ctx, taskID)
}

// taskBoard is the board a task is on, or ErrMergeRecordMissing.
func (s *Store) taskBoard(ctx context.Context, taskID int64) (string, error) {
	var b string
	err := s.reader().QueryRowxContext(ctx, `SELECT board_id FROM board_tasks WHERE id = ?`, taskID).Scan(&b)
	if errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("%w: no task %d", ErrMergeRecordMissing, taskID)
	}
	return b, err
}

// AddToMergeBatch appends the tasks, in the order given, to batch number of a queue; each takes the next place of the queue. base, when set, is the commit the tasks were submitted on. A task already in the queue's
// record moves into this batch (and stops being sent back). A landed batch takes no more tasks.
func (s *Store) AddToMergeBatch(ctx context.Context, queueID int64, number int, taskIDs []int64, base, who string) (*MergeBatch, error) {
	base = strings.TrimSpace(base)
	if base != "" && !hexSHA.MatchString(base) {
		return nil, invalidRecord("the base must be a commit id (7 to 64 hex characters)")
	}
	if len(taskIDs) == 0 || len(taskIDs) > 200 {
		return nil, invalidRecord("name 1 to 200 tasks")
	}
	b, err := s.batchOf(ctx, queueID, number)
	if err != nil {
		return nil, err
	}
	if b.State == "landed" {
		return nil, invalidRecord("batch " + fmt.Sprint(number) + " has landed; start a new batch")
	}
	boards := make([]string, len(taskIDs))
	for i, t := range taskIDs {
		if boards[i], err = s.taskBoard(ctx, t); err != nil {
			return nil, err
		}
	}
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := nowUTC()
	for i, t := range taskIDs {
		if _, err := tx.ExecContext(ctx, `INSERT INTO merge_entries (queue_id, task_id, board_id, batch_id, position, base, added_by, added_at)
			VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM merge_entries WHERE queue_id = ?), ?, ?, ?)
			ON CONFLICT (queue_id, task_id) DO UPDATE SET batch_id = excluded.batch_id, position = excluded.position, base = CASE WHEN excluded.base = '' THEN merge_entries.base ELSE excluded.base END,
				sent_back = 0, reason = '', sent_back_by = '', sent_back_at = '', added_by = excluded.added_by, added_at = excluded.added_at`,
			queueID, t, boards[i], b.ID, queueID, base, who, now); err != nil {
			return nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE merge_batches SET updated_at = ? WHERE id = ?`, now, b.ID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.batchByID(ctx, b.ID)
}

// MergeBatchResult is what a run said about a batch; nil fields are left as they are.
type MergeBatchResult struct {
	Head, Run, Result, Note *string // Result is "testing", "pass" or "fail"
}

// SetMergeBatchResult records the tested head, the run and the result of batch number; "pass" and "fail" set the state passed and failed, "testing" says the run is in flight. A landed batch is final.
func (s *Store) SetMergeBatchResult(ctx context.Context, queueID int64, number int, p MergeBatchResult) (*MergeBatch, error) {
	b, err := s.batchOf(ctx, queueID, number)
	if err != nil {
		return nil, err
	}
	if b.State == "landed" {
		return nil, invalidRecord("batch " + fmt.Sprint(number) + " has landed")
	}
	if p.Head != nil {
		if h := strings.TrimSpace(*p.Head); h != "" && !hexSHA.MatchString(h) {
			return nil, invalidRecord("the tested head must be a commit id (7 to 64 hex characters)")
		} else {
			b.TestedHead = h
		}
	}
	if p.Run != nil {
		if r := strings.TrimSpace(*p.Run); !ValidLabel(r, 300) {
			return nil, invalidRecord("the run must be plain text of at most 300 characters")
		} else {
			b.Run = r
		}
	}
	if p.Note != nil {
		if n := strings.TrimSpace(*p.Note); !ValidLabel(n, 300) {
			return nil, invalidRecord("the note must be plain text of at most 300 characters")
		} else {
			b.Note = n
		}
	}
	if p.Result != nil {
		switch *p.Result {
		case "testing":
			b.State = "testing"
		case "pass":
			b.State = "passed"
		case "fail":
			b.State = "failed"
		default:
			return nil, invalidRecord("the result is testing, pass or fail")
		}
	}
	if b.State != "building" && b.TestedHead == "" {
		return nil, invalidRecord("a tested batch needs the head that was tested")
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE merge_batches SET state=?, tested_head=?, run_ref=?, note=?, updated_at=? WHERE id=?`, b.State, b.TestedHead, b.Run, b.Note, nowUTC(), b.ID); err != nil {
		return nil, err
	}
	return s.batchByID(ctx, b.ID)
}

// SetMergeBatchRelease names the release batch number is planned for ("" clears it). It is a plan, not a result, so a landed batch may still be given one: the change is on the branch and waits for its tag.
func (s *Store) SetMergeBatchRelease(ctx context.Context, queueID int64, number int, release string) (*MergeBatch, error) {
	release, err := cleanRelease(release)
	if err != nil {
		return nil, err
	}
	b, err := s.batchOf(ctx, queueID, number)
	if err != nil {
		return nil, err
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE merge_batches SET release=?, updated_at=? WHERE id=?`, release, nowUTC(), b.ID); err != nil {
		return nil, err
	}
	return s.batchByID(ctx, b.ID)
}

// MarkMergeBatchLanded closes batch number: only a passed batch lands.
func (s *Store) MarkMergeBatchLanded(ctx context.Context, queueID int64, number int) (*MergeBatch, error) {
	b, err := s.batchOf(ctx, queueID, number)
	if err != nil {
		return nil, err
	}
	if b.State != "passed" && b.State != "landed" {
		return nil, invalidRecord("batch " + fmt.Sprint(number) + " is " + b.State + "; only a passed batch lands")
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE merge_batches SET state='landed', updated_at=? WHERE id=?`, nowUTC(), b.ID); err != nil {
		return nil, err
	}
	return s.batchByID(ctx, b.ID)
}

// SendBackFromMerge records that a task was sent back out of the queue, with why, who and when; it leaves its batch.
func (s *Store) SendBackFromMerge(ctx context.Context, queueID, taskID int64, reason, who string) (*MergeEntry, error) {
	reason = strings.TrimSpace(reason)
	if reason == "" || !ValidLabel(reason, 500) {
		return nil, invalidRecord("say why: a plain reason of at most 500 characters")
	}
	if q, err := s.GetMergeQueue(ctx, queueID); err != nil {
		return nil, err
	} else if q == nil {
		return nil, fmt.Errorf("%w: no such merge queue", ErrMergeRecordMissing)
	}
	board, err := s.taskBoard(ctx, taskID)
	if err != nil {
		return nil, err
	}
	now := nowUTC()
	if _, err := s.db.ExecContext(ctx, `INSERT INTO merge_entries (queue_id, task_id, board_id, batch_id, position, sent_back, reason, sent_back_by, sent_back_at, added_by, added_at)
		VALUES (?, ?, ?, NULL, 0, 1, ?, ?, ?, ?, ?)
		ON CONFLICT (queue_id, task_id) DO UPDATE SET batch_id = NULL, position = 0, sent_back = 1, reason = excluded.reason, sent_back_by = excluded.sent_back_by, sent_back_at = excluded.sent_back_at`,
		queueID, taskID, board, reason, who, now, who, now); err != nil {
		return nil, err
	}
	es, err := s.MergeEntriesOf(ctx, queueID)
	for _, e := range es {
		if e.TaskID == taskID {
			return &e, err
		}
	}
	return nil, err
}

// OrderMergeTasks puts the named tasks first, in the order given, ahead of the others the record holds; a task not yet in the record gets an entry.
func (s *Store) OrderMergeTasks(ctx context.Context, queueID int64, taskIDs []int64, who string) error {
	if len(taskIDs) == 0 || len(taskIDs) > 200 {
		return invalidRecord("name 1 to 200 tasks")
	}
	boards := make([]string, len(taskIDs))
	var err error
	for i, t := range taskIDs {
		if boards[i], err = s.taskBoard(ctx, t); err != nil {
			return err
		}
	}
	return s.inTx(ctx, func(tx *sqlx.Tx) error {
		// the others keep their relative order, behind the named ones
		if _, err := tx.ExecContext(ctx, `UPDATE merge_entries SET position = position + ? WHERE queue_id = ? AND position > 0`, len(taskIDs), queueID); err != nil {
			return err
		}
		now := nowUTC()
		for i, t := range taskIDs {
			if _, err := tx.ExecContext(ctx, `INSERT INTO merge_entries (queue_id, task_id, board_id, position, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT (queue_id, task_id) DO UPDATE SET position = excluded.position`, queueID, t, boards[i], i+1, who, now); err != nil {
				return err
			}
		}

		return nil
	})
}

// MergeEntriesOf lists what the record holds about a queue's tasks, with the batch number of each.
func (s *Store) MergeEntriesOf(ctx context.Context, queueID int64) ([]MergeEntry, error) {
	rows, err := s.reader().QueryxContext(ctx, `SELECT e.queue_id, e.task_id, e.board_id, COALESCE(b.number, 0), e.position, e.base, e.sent_back, e.reason, e.sent_back_by, e.sent_back_at, e.added_by, e.added_at
		FROM merge_entries e LEFT JOIN merge_batches b ON b.id = e.batch_id WHERE e.queue_id = ? ORDER BY e.position, e.task_id`, queueID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []MergeEntry{}
	for rows.Next() {
		var e MergeEntry
		var sb int
		if err := rows.Scan(&e.QueueID, &e.TaskID, &e.Board, &e.Batch, &e.Place, &e.Base, &sb, &e.Reason, &e.SentBackBy, &e.SentBackAt, &e.AddedBy, &e.AddedAt); err != nil {
			return nil, err
		}
		e.SentBack = sb == 1
		out = append(out, e)
	}
	return out, rows.Err()
}

// MergeTaskBrief is what the Merges view shows of a task that is not approved (one sent back).
type MergeTaskBrief struct {
	Board, Title, Author, GoalTitle, CreatedBy string
	GoalID                                     int64
}

// MergeTaskBriefs reads the named tasks' titles, authors and goals.
func (s *Store) MergeTaskBriefs(ctx context.Context, ids []int64) (map[int64]MergeTaskBrief, error) {
	out := map[int64]MergeTaskBrief{}
	var tasks []Task
	for _, id := range ids {
		var b, title, createdBy string
		var goal *int64
		var data sql.NullString
		err := s.reader().QueryRowxContext(ctx, `SELECT t.board_id, t.title, t.goal_id, t.created_by, w.data FROM board_tasks t LEFT JOIN task_workflows w ON w.task_id = t.id WHERE t.id = ?`, id).Scan(&b, &title, &goal, &createdBy, &data)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		m := MergeTaskBrief{Board: b, Title: title, CreatedBy: createdBy}
		if goal != nil {
			m.GoalID = *goal
		}
		if data.Valid {
			if w, err := decodeWorkflow(data.String, true); err == nil {
				m.Author = w.OriginalAuthor
			}
		}
		out[id] = m
		tasks = append(tasks, Task{ID: id, BoardID: b, GoalID: goal})
	}
	if err := s.FillGoalTitles(ctx, tasks); err != nil {
		return out, nil
	}
	for _, t := range tasks {
		m := out[t.ID]
		m.GoalTitle = t.GoalTitle
		out[t.ID] = m
	}
	return out, nil
}

// ValidBranchName is a branch as a stage or a release may name it: a plain name git accepts, never an option or a pattern.
func ValidBranchName(b string) bool {
	return b != "" && ValidLabel(b, 120) && !strings.HasPrefix(b, "-") && !strings.HasSuffix(b, "/") && !strings.Contains(b, "..") && !strings.ContainsAny(b, " ~^:?*[\\@{")
}

// SetMergeReleaseBranch names the branch of release in queue queueID, once: every batch planned for the release reads it. An empty branch clears it. The caller says who.
func (s *Store) SetMergeReleaseBranch(ctx context.Context, queueID int64, release, branch, who string) error {
	release, err := cleanRelease(release)
	if err != nil {
		return err
	}
	branch = strings.TrimSpace(branch)
	if release == "" {
		return invalidRecord("a branch belongs to a release: name the release with --release")
	}
	if branch == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM merge_release_branches WHERE queue_id=? AND release=?`, queueID, release)
		return err
	}
	if !ValidBranchName(branch) {
		return invalidRecord("the branch is not a branch name")
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO merge_release_branches (queue_id, release, branch, set_by, updated_at) VALUES (?,?,?,?,?)
		ON CONFLICT(queue_id, release) DO UPDATE SET branch=excluded.branch, set_by=excluded.set_by, updated_at=excluded.updated_at`, queueID, release, branch, who, nowUTC())
	return err
}

// ReleaseBranchOf is the branch stored for release in queue queueID, "" when none was named.
func (s *Store) ReleaseBranchOf(ctx context.Context, queueID int64, release string) (string, error) {
	var b string
	err := s.reader().GetContext(ctx, &b, `SELECT branch FROM merge_release_branches WHERE queue_id=? AND release=?`, queueID, release)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return b, err
}

// GetMergeBatch is batch number of queue queueID with the branch of its release, or (nil, nil).
func (s *Store) GetMergeBatch(ctx context.Context, queueID int64, number int) (*MergeBatch, error) {
	bs, err := s.mergeBatches(ctx, `WHERE queue_id = ? AND number = ?`, queueID, number)
	if err != nil || len(bs) == 0 {
		return nil, err
	}
	return &bs[0], nil
}
