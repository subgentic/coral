package board

import (
	"context"
	"time"

	"github.com/jmoiron/sqlx"
)

// OperatorWaitsByProject expires due waits just as ExpiredOperatorQuestions
// does, then reads both the questions to keep and the ones still waiting.
// Only the live projects supplied by the caller may be changed.
func (s *Store) OperatorWaitsByProject(ctx context.Context, projects []string) (active, expired map[string][]RegisteredWait, err error) {
	active, expired = map[string][]RegisteredWait{}, map[string][]RegisteredWait{}
	if len(projects) == 0 {
		return active, expired, nil
	}
	now := nowUTC()
	q, args, err := sqlx.In(`UPDATE board_waits SET status='expired', resolved_at=? WHERE project IN (?) AND status='active' AND expires_at<=?`, now, projects, now)
	if err != nil {
		return nil, nil, err
	}
	res, err := s.db.ExecContext(ctx, q, args...)
	if err != nil {
		return nil, nil, err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		s.waitChanges.signal()
	}
	q, args, err = sqlx.In(`SELECT id, project, subscriber_id, session_name, wait_type, target_id, reason, status, created_at, resolved_at, expires_at
 FROM board_waits WHERE project IN (?) AND wait_type=? AND
 (status='active' OR (status='expired' AND TRIM(reason)!='' AND question_kept_at IS NULL)) ORDER BY id`, projects, WaitOperator)
	if err != nil {
		return nil, nil, err
	}
	var rows []RegisteredWait
	if err := s.reader().SelectContext(ctx, &rows, q, args...); err != nil {
		return nil, nil, err
	}
	at := time.Now().UTC()
	for _, w := range rows {
		if w.Status == "expired" {
			expired[w.Project] = append(expired[w.Project], w)
			continue
		}
		if end, e := time.Parse(time.RFC3339, w.ExpiresAt); e == nil && at.After(end) {
			continue
		}
		active[w.Project] = append(active[w.Project], w)
	}
	return active, expired, nil
}

// PendingProposalsByProject reads just the fields displayed by Needs you,
// retaining ListProposals' first 500 per board without a separate count.
func (s *Store) PendingProposalsByProject(ctx context.Context, projects []string) (map[string][]Proposal, error) {
	out := map[string][]Proposal{}
	if len(projects) == 0 {
		return out, nil
	}
	q, args, err := sqlx.In(`SELECT id, board_id, title, proposer, created_at FROM (
 SELECT id, board_id, title, proposer, created_at, row_number() OVER (PARTITION BY board_id ORDER BY id) AS rn
 FROM board_proposals WHERE board_id IN (?) AND state=?
 ) WHERE rn<=500 ORDER BY id`, projects, ProposalPending)
	if err != nil {
		return nil, err
	}
	var rows []Proposal
	if err := s.reader().SelectContext(ctx, &rows, q, args...); err != nil {
		return nil, err
	}
	for _, p := range rows {
		out[p.Board] = append(out[p.Board], p)
	}
	return out, nil
}
