package board

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// The steps a move can need (Queues slice 7, task #24842): a hold a mover puts on one item, and the Operator's OK for a batch at a stage. Neither moves anything: the view shows them under "Waiting on", and the
// landing agent reads them before it acts. A stage is still reached only when its check says so.

// MergeHold is a mover's hold on one item of a queue, with the reason.
type MergeHold struct {
	TaskID int64  `json:"task_id"`
	Reason string `json:"reason"`
	By     string `json:"by"`
	At     string `json:"at"`
}

// MergeStageOK is the Operator's yes (or no) for one batch at one stage. Basis names exactly what was asked about (the batch's changes by commit): change the batch and an OK given before no longer counts.
type MergeStageOK struct {
	Batch      int    `json:"batch" db:"batch"`
	Stage      string `json:"stage" db:"stage"`
	State      string `json:"state" db:"state"` // asked, ok or denied
	Basis      string `json:"basis" db:"basis"`
	AskBoard   string `json:"ask_board,omitempty" db:"ask_board"`
	AskID      int64  `json:"ask_id,omitempty" db:"ask_id"`
	AskedBy    string `json:"asked_by" db:"asked_by"`
	AskedAt    string `json:"asked_at" db:"asked_at"`
	AnsweredAt string `json:"answered_at,omitempty" db:"answered_at"`
}

// Stage OK states.
const (
	StageOKAsked  = "asked"
	StageOKGiven  = "ok"
	StageOKDenied = "denied"
)

func (s *Store) initMergeSteps(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS merge_holds (queue_id INTEGER NOT NULL, task_id INTEGER NOT NULL, reason TEXT NOT NULL, held_by TEXT NOT NULL DEFAULT '', held_at TEXT NOT NULL, PRIMARY KEY (queue_id, task_id))`,
		`CREATE TABLE IF NOT EXISTS merge_stage_oks (queue_id INTEGER NOT NULL, batch INTEGER NOT NULL, stage TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL DEFAULT '', ask_board TEXT NOT NULL DEFAULT '', ask_id INTEGER NOT NULL DEFAULT 0,
			asked_by TEXT NOT NULL DEFAULT '', asked_at TEXT NOT NULL, answered_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (queue_id, batch, stage))`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

// HoldMergeItem puts one item on hold; holding it again changes the reason.
func (s *Store) HoldMergeItem(ctx context.Context, queueID, taskID int64, reason, who string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" || !ValidLabel(reason, 200) {
		return invalidRecord("a hold needs a reason: plain text of at most 200 characters")
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO merge_holds (queue_id, task_id, reason, held_by, held_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (queue_id, task_id) DO UPDATE SET reason = excluded.reason, held_by = excluded.held_by, held_at = excluded.held_at`, queueID, taskID, reason, who, nowUTC())
	return err
}

// ReleaseMergeItem lifts a hold; it says whether there was one.
func (s *Store) ReleaseMergeItem(ctx context.Context, queueID, taskID int64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM merge_holds WHERE queue_id = ? AND task_id = ?`, queueID, taskID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// MergeHolds reads the holds of a queue by task.
func (s *Store) MergeHolds(ctx context.Context, queueID int64) (map[int64]MergeHold, error) {
	var rows []struct {
		TaskID int64  `db:"task_id"`
		Reason string `db:"reason"`
		By     string `db:"held_by"`
		At     string `db:"held_at"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT task_id, reason, held_by, held_at FROM merge_holds WHERE queue_id = ?`, queueID); err != nil {
		return nil, err
	}
	out := make(map[int64]MergeHold, len(rows))
	for _, r := range rows {
		out[r.TaskID] = MergeHold{TaskID: r.TaskID, Reason: r.Reason, By: r.By, At: r.At}
	}
	return out, nil
}

// AskStageOK records that a mover asked for the Operator's OK on a batch at a stage. Asking again replaces the earlier record: it is pending again.
func (s *Store) AskStageOK(ctx context.Context, queueID int64, ok MergeStageOK) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO merge_stage_oks (queue_id, batch, stage, state, basis, ask_board, ask_id, asked_by, asked_at, answered_at) VALUES (?, ?, ?, 'asked', ?, ?, ?, ?, ?, '')
		ON CONFLICT (queue_id, batch, stage) DO UPDATE SET state = 'asked', basis = excluded.basis, ask_board = excluded.ask_board, ask_id = excluded.ask_id, asked_by = excluded.asked_by, asked_at = excluded.asked_at, answered_at = ''`,
		queueID, ok.Batch, ok.Stage, ok.Basis, ok.AskBoard, ok.AskID, ok.AskedBy, nowUTC())
	return err
}

// ErrStageOKGone says the question was replaced or is not there: the click answers nothing.
var ErrStageOKGone = errors.New("that OK question is no longer the current one")

// AnswerStageOK stores the Operator's answer, only to the question that is still the current one (same asking message and basis).
func (s *Store) AnswerStageOK(ctx context.Context, queueID int64, batch int, stage, basis string, askID int64, given bool) error {
	state := StageOKDenied
	if given {
		state = StageOKGiven
	}
	res, err := s.db.ExecContext(ctx, `UPDATE merge_stage_oks SET state = ?, answered_at = ? WHERE queue_id = ? AND batch = ? AND stage = ? AND basis = ? AND ask_id = ? AND state = 'asked'`, state, nowUTC(), queueID, batch, stage, basis, askID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrStageOKGone
	}
	return nil
}

// MergeStageOKs reads the OK records of a queue.
func (s *Store) MergeStageOKs(ctx context.Context, queueID int64) ([]MergeStageOK, error) {
	var out []MergeStageOK
	err := s.reader().SelectContext(ctx, &out, `SELECT batch, stage, state, basis, ask_board, ask_id, asked_by, asked_at, answered_at FROM merge_stage_oks WHERE queue_id = ? ORDER BY batch, stage`, queueID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return out, err
}
