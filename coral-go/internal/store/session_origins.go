package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"github.com/jmoiron/sqlx"
)

// The kinds of automated session (task #26579). A session with none of these is the person's own work.
const (
	OriginJob      = "job"      // a scheduled job's run
	OriginOneshot  = "oneshot"  // a run started through the API (the __oneshot__ sentinel job)
	OriginWorkflow = "workflow" // a workflow's agent step
)

// automatedSessionSQL is the test "this session is an automated run" on a session id expression: a row in session_origins.
func automatedSessionSQL(id string) string {
	return "EXISTS (SELECT 1 FROM session_origins so WHERE so.session_id = " + id + ")"
}

// SetSessionOrigin records that sessionID was started by an automated run. It never replaces an earlier answer: the first launch decides.
func (s *SessionStore) SetSessionOrigin(ctx context.Context, sessionID, origin, runRef string) error {
	if sessionID == "" || origin == "" {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO session_origins(session_id, origin, run_ref, created_at) VALUES (?, ?, ?, ?)`,
		sessionID, origin, runRef, time.Now().UTC().Format(time.RFC3339))
	return err
}

// SessionOrigin is the origin and run of a session, "" when it is the person's own.
func (s *SessionStore) SessionOrigin(ctx context.Context, sessionID string) (origin, runRef string, err error) {
	var row struct {
		Origin string `db:"origin"`
		RunRef string `db:"run_ref"`
	}
	if err = s.db.GetContext(ctx, &row, `SELECT origin, run_ref FROM session_origins WHERE session_id = ?`, sessionID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", "", nil
		}
		return "", "", err
	}
	return row.Origin, row.RunRef, nil
}

// CountAutomatedSessions is how many chats the list would show with the same filters if automated runs were shown, minus those it shows: the number hidden.
func (s *SessionStore) CountAutomatedSessions(ctx context.Context, params SessionListParams) (int, error) {
	params.ExcludeAutomated = false
	q := sessionListQuery(params)
	q.where += map[bool]string{true: " AND ", false: " WHERE "}[q.where != ""] + automatedSessionSQL("si.session_id")
	if q.names != nil {
		// the name part of a search is read separately; both parts count
		n := *q.names
		n.where += " AND " + automatedSessionSQL("si.session_id")
		a, err := s.countSessions(ctx, n)
		if err != nil {
			return 0, err
		}
		b, err := s.countSessions(ctx, q)
		return a + b, err
	}
	return s.countSessions(ctx, q)
}

// BackfillSessionOrigins classifies sessions that ran before the origin was recorded, from what each kind left: a scheduled run's session_id (a job, or a oneshot when the run's
// job is the __oneshot__ sentinel), a workflow run's steps (session_id in step_results), and any other session launched as a job (live_sessions.is_job). Idempotent: it adds rows and
// never changes one, so it can run at every start. A failure is the caller's to warn about.
func (s *SessionStore) BackfillSessionOrigins(ctx context.Context) (int, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	total := 0
	runCursor, wfCursor := s.originCursor(ctx, originRunCursorKey), s.originCursor(ctx, originWorkflowCursorKey)
	exec := func(query string, args ...any) error {
		res, err := s.db.ExecContext(ctx, query, args...)
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		total += int(n)
		return nil
	}
	if err := exec(`INSERT OR IGNORE INTO session_origins(session_id, origin, run_ref, created_at)
		SELECT r.session_id, CASE WHEN j.name = '__oneshot__' THEN 'oneshot' ELSE 'job' END, CAST(r.id AS TEXT), ?
		FROM scheduled_runs r LEFT JOIN scheduled_jobs j ON j.id = r.job_id
		WHERE r.session_id IS NOT NULL AND r.session_id != '' AND r.id > ?`, now, runCursor); err != nil {
		return total, fmt.Errorf("scheduled runs: %w", err)
	}
	var newestRun int64
	_ = s.db.GetContext(ctx, &newestRun, `SELECT COALESCE(MAX(id), 0) FROM scheduled_runs`)
	var newestWorkflow int64 // read before the rows below are open: the store may have one connection, and a second query would wait for it
	_ = s.db.GetContext(ctx, &newestWorkflow, `SELECT COALESCE(MAX(id), 0) FROM workflow_runs`)
	rows, err := s.db.QueryContext(ctx, `SELECT id, step_results FROM workflow_runs WHERE id > ? AND step_results LIKE '%session_id%'`, wfCursor)
	if err != nil {
		return total, fmt.Errorf("workflow runs: %w", err)
	}
	type step struct {
		SessionID string `json:"session_id"`
	}
	var found [][2]string
	for rows.Next() {
		var id int64
		var raw string
		if rows.Scan(&id, &raw) != nil {
			continue
		}
		var steps []step
		if json.Unmarshal([]byte(raw), &steps) != nil {
			slog.Warn("[origins] a workflow run's step results could not be read", "run", id)
			continue
		}
		for _, st := range steps {
			if st.SessionID != "" {
				found = append(found, [2]string{st.SessionID, fmt.Sprint(id)})
			}
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return total, fmt.Errorf("workflow runs: %w", err)
	}
	rows.Close()
	for _, f := range found {
		if err := exec(`INSERT OR IGNORE INTO session_origins(session_id, origin, run_ref, created_at) VALUES (?, 'workflow', ?, ?)`, f[0], f[1], now); err != nil {
			return total, fmt.Errorf("workflow session: %w", err)
		}
	}
	if err := exec(`INSERT OR IGNORE INTO session_origins(session_id, origin, run_ref, created_at)
		SELECT session_id, 'job', '', ? FROM live_sessions WHERE is_job = 1`, now); err != nil {
		return total, fmt.Errorf("job sessions: %w", err)
	}
	// Mark what was read, so the next start reads only newer runs (#26606). A run launched after this read records its own origin at launch. A workflow run still going may add sessions
	// yet, so the marker stops short of the oldest one that is.
	var unfinished int64
	if err := s.db.GetContext(ctx, &unfinished, `SELECT COALESCE(MIN(id), 0) FROM workflow_runs WHERE status IN ('pending', 'running')`); err == nil && unfinished > 0 && unfinished-1 < newestWorkflow {
		newestWorkflow = unfinished - 1
	}
	s.setOriginCursor(ctx, originRunCursorKey, newestRun)
	s.setOriginCursor(ctx, originWorkflowCursorKey, newestWorkflow)
	return total, nil
}

const (
	originRunCursorKey      = "session_origins_run_cursor"
	originWorkflowCursorKey = "session_origins_workflow_cursor"
)

// originCursor is the last run id the backfill read, 0 when it has not read any (or the marker is unreadable: it then reads everything, as before).
func (s *SessionStore) originCursor(ctx context.Context, key string) int64 {
	var v int64
	_ = s.db.GetContext(ctx, &v, `SELECT CAST(value AS INTEGER) FROM store_meta WHERE key = ?`, key)
	return v
}

func (s *SessionStore) setOriginCursor(ctx context.Context, key string, v int64) {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO store_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, strconv.FormatInt(v, 10)); err != nil {
		slog.Warn("[origins] the backfill marker could not be saved: the next start reads the runs again", "err", err)
	}
}

// AutomatedAmong is which of the sessions an automated run started: agent search can leave them out on request (task #26579).
func (s *SessionStore) AutomatedAmong(ctx context.Context, ids []string) (map[string]bool, error) {
	out := map[string]bool{}
	for start := 0; start < len(ids); start += 500 {
		chunk := ids[start:min(start+500, len(ids))]
		query, args, err := sqlx.In(`SELECT session_id FROM session_origins WHERE session_id IN (?)`, chunk)
		if err != nil {
			return nil, err
		}
		var found []string
		if err := s.db.SelectContext(ctx, &found, s.db.Rebind(query), args...); err != nil {
			return nil, err
		}
		for _, id := range found {
			out[id] = true
		}
	}
	return out, nil
}
