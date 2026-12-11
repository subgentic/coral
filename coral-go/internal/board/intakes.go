package board

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"log/slog"
	"strings"

	"github.com/google/uuid"
)

// An intake is one ask posted to POST /api/intake (goal #382, task #24680): which playbook took it, the team and goal it started, and the callback_url it named (kept for the close-out, which a later
// slice sends; nothing calls it yet). The same (source, id) posted twice is one intake: the second post is answered with the first.

// Intake states: a row is "starting" from its reservation until the team and goal are recorded, then "started".
const (
	IntakeStarting = "starting"
	IntakeStarted  = "started"
	// IntakeNoPlaybook is an ask no playbook took (task #24794): kept so Automations > Asks lists it, with no team, goal or secret. Posting the same ask again once a playbook takes it replaces the row.
	IntakeNoPlaybook = "no_playbook"
)

// Intake is one row.
type Intake struct {
	ID           string `db:"id" json:"id"`
	Source       string `db:"source" json:"source"`
	ExtID        string `db:"ext_id" json:"ext_id"`
	Title        string `db:"title" json:"title"`
	Playbook     string `db:"playbook" json:"playbook"`
	PlaybookHash string `db:"playbook_hash" json:"playbook_hash"`
	BoardID      string `db:"board_id" json:"board_id"`
	GoalID       int64  `db:"goal_id" json:"goal_id"`
	CallbackURL  string `db:"callback_url" json:"callback_url"`
	// Link is the ask's own page (http or https only, checked when it was posted) and Labels its labels as a JSON array: what the ask's page shows (task #24794). Both are data, drawn as text.
	Link   string `db:"link" json:"link,omitempty"`
	Labels string `db:"labels" json:"-"`
	// PostedWith is how the ask came: "api_key" (this Coral's API key) or "dashboard" (the Operator's own sign-in); the ask's page says it.
	PostedWith string `db:"posted_with" json:"posted_with,omitempty"`
	// PlaybookFile is the file that took the ask; Rules the task rules it asked for (JSON, PlaybookRules), kept as they were when the ask came so a later edit of the file never changes a running ask.
	PlaybookFile string `db:"playbook_file" json:"playbook_file,omitempty"`
	Rules        string `db:"rules" json:"-"`
	// Secret signs the callback (HMAC-SHA256): made with the intake, told to the poster once in the reply that started the team, never in any list or read (#24682).
	Secret string `db:"secret" json:"-"`
	// The close-out (slice 1c): ClosedAt is when the goal closed; each step is done once, and NeedsYouAt and SleptAt say when. The callback is tried a few times with backoff: CallbackState is "", "retry", "sent" or
	// "failed", CallbackNextAt when the next try is due, CallbackError a short reason that never carries the secret.
	ClosedAt         string `db:"closed_at" json:"closed_at,omitempty"`
	NeedsYouAt       string `db:"needs_you_at" json:"needs_you_at,omitempty"`
	SleptAt          string `db:"slept_at" json:"slept_at,omitempty"`
	CallbackState    string `db:"callback_state" json:"callback_state,omitempty"`
	CallbackAttempts int    `db:"callback_attempts" json:"callback_attempts,omitempty"`
	CallbackNextAt   string `db:"callback_next_at" json:"callback_next_at,omitempty"`
	CallbackError    string `db:"callback_error" json:"callback_error,omitempty"`
	State            string `db:"state" json:"state"`
	CreatedBy        string `db:"created_by" json:"created_by"`
	CreatedAt        string `db:"created_at" json:"created_at"`
	UpdatedAt        string `db:"updated_at" json:"updated_at"`
}

// ErrIntakeExists says the (source, id) was posted before; the existing row comes with it.
const intakeCols = "id, source, ext_id, title, playbook, playbook_hash, playbook_file, rules, secret, closed_at, needs_you_at, slept_at, callback_state, callback_attempts, callback_next_at, callback_error, link, labels, posted_with, board_id, goal_id, callback_url, state, created_by, created_at, updated_at"

var ErrIntakeExists = errors.New("intake already posted")

func (s *Store) initIntakes(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS board_intakes (
			id TEXT PRIMARY KEY, source TEXT NOT NULL, ext_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', playbook TEXT NOT NULL, playbook_hash TEXT NOT NULL DEFAULT '',
			board_id TEXT NOT NULL DEFAULT '', goal_id INTEGER NOT NULL DEFAULT 0, callback_url TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'starting',
			created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		// An ask that names an id is one ask: the unique index is what makes two posts at once start one team.
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_board_intakes_ext ON board_intakes (source, ext_id) WHERE ext_id != ''`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	// Columns slice 1b added: a database that has the table without them gets them (old rows: no file, no rules, so no rule is checked on their goals).
	for _, ddl := range []string{`ALTER TABLE board_intakes ADD COLUMN playbook_file TEXT NOT NULL DEFAULT ''`, `ALTER TABLE board_intakes ADD COLUMN rules TEXT NOT NULL DEFAULT ''`,
		// Slice 1c (#24682): a row from before has no secret and is never closed out (its goal's close was not marked).
		`ALTER TABLE board_intakes ADD COLUMN secret TEXT NOT NULL DEFAULT ''`, `ALTER TABLE board_intakes ADD COLUMN closed_at TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE board_intakes ADD COLUMN needs_you_at TEXT NOT NULL DEFAULT ''`, `ALTER TABLE board_intakes ADD COLUMN slept_at TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE board_intakes ADD COLUMN callback_state TEXT NOT NULL DEFAULT ''`, `ALTER TABLE board_intakes ADD COLUMN callback_attempts INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE board_intakes ADD COLUMN callback_next_at TEXT NOT NULL DEFAULT ''`, `ALTER TABLE board_intakes ADD COLUMN callback_error TEXT NOT NULL DEFAULT ''`,
		// The ask's page (task #24794): its link and labels. Rows from before have neither.
		`ALTER TABLE board_intakes ADD COLUMN link TEXT NOT NULL DEFAULT ''`, `ALTER TABLE board_intakes ADD COLUMN labels TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE board_intakes ADD COLUMN posted_with TEXT NOT NULL DEFAULT ''`} {
		if _, err := s.db.ExecContext(ctx, ddl); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			return err
		}
	}
	return s.initRuleWarnings(ctx)
}

// ReserveIntake records an ask before its team starts. When the ask names an id that is already recorded it returns that row with ErrIntakeExists, and starts nothing.
func (s *Store) ReserveIntake(ctx context.Context, in Intake) (*Intake, error) {
	in.ID = "in-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	in.Secret = newIntakeSecret()
	in.State = IntakeStarting
	now := nowUTC()
	in.CreatedAt, in.UpdatedAt = now, now
	err := s.insertIntake(ctx, in)
	if err != nil && in.ExtID != "" && strings.Contains(err.Error(), "UNIQUE") {
		// An earlier post of this ask that no playbook took gives its place: a playbook takes it now (task #24794).
		if res, derr := s.db.ExecContext(ctx, `DELETE FROM board_intakes WHERE source = ? AND ext_id = ? AND state = ?`, in.Source, in.ExtID, IntakeNoPlaybook); derr == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				err = s.insertIntake(ctx, in)
			}
		}
	}
	if err != nil {
		if in.ExtID != "" && strings.Contains(err.Error(), "UNIQUE") {
			if old, gerr := s.IntakeByExt(ctx, in.Source, in.ExtID); gerr == nil && old != nil {
				return old, ErrIntakeExists
			}
		}
		return nil, err
	}
	return &in, nil
}

func (s *Store) insertIntake(ctx context.Context, in Intake) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_intakes (id, source, ext_id, title, playbook, playbook_hash, playbook_file, rules, secret, link, labels, posted_with, callback_url, state, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.ID, in.Source, in.ExtID, in.Title, in.Playbook, in.PlaybookHash, in.PlaybookFile, in.Rules, in.Secret, in.Link, in.Labels, in.PostedWith, in.CallbackURL, in.State, in.CreatedBy, in.CreatedAt, in.UpdatedAt)
	return err
}

// RecordNoPlaybookIntake keeps an ask that no playbook took (task #24794), so Automations > Asks lists it: no team, no goal, no secret, no callback. The same ask posted again (the same source and id) is one row,
// its title and time refreshed; an ask that already has a team keeps its row and nothing is recorded.
func (s *Store) RecordNoPlaybookIntake(ctx context.Context, in Intake) (*Intake, error) {
	if in.ExtID != "" {
		old, err := s.IntakeByExt(ctx, in.Source, in.ExtID)
		if err != nil {
			return nil, err
		}
		if old != nil {
			if old.State != IntakeNoPlaybook {
				return old, nil
			}
			now := nowUTC()
			if _, err := s.db.ExecContext(ctx, `UPDATE board_intakes SET title = ?, link = ?, labels = ?, posted_with = ?, created_by = ?, created_at = ?, updated_at = ? WHERE id = ? AND state = ?`,
				in.Title, in.Link, in.Labels, in.PostedWith, in.CreatedBy, now, now, old.ID, IntakeNoPlaybook); err != nil {
				return nil, err
			}
			return s.GetIntake(ctx, old.ID)
		}
	}
	in.ID = "in-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	in.Secret, in.CallbackURL, in.Playbook, in.PlaybookHash, in.PlaybookFile, in.Rules = "", "", "", "", "", ""
	in.State = IntakeNoPlaybook
	now := nowUTC()
	in.CreatedAt, in.UpdatedAt = now, now
	if err := s.insertIntake(ctx, in); err != nil {
		return nil, err
	}
	return &in, nil
}

// ListIntakes are the asks, newest first, at most limit.
func (s *Store) ListIntakes(ctx context.Context, limit int) ([]Intake, error) {
	if limit <= 0 || limit > 500 {
		limit = 500
	}
	out := []Intake{}
	err := s.reader().SelectContext(ctx, &out, `SELECT `+intakeCols+` FROM board_intakes WHERE state != ? ORDER BY created_at DESC, id DESC LIMIT ?`, IntakeStarting, limit)
	return out, err
}

// RetryIntakeCallback sends a failed callback again (the ask's "Send again", task #24794): the tries start over and the close-out pass sends it on its next round. Only a callback that failed is reset, so a
// second press, or a press while a try is due, changes nothing (changed false).
func (s *Store) RetryIntakeCallback(ctx context.Context, id string) (changed bool, err error) {
	res, err := s.db.ExecContext(ctx, `UPDATE board_intakes SET callback_state = '', callback_attempts = 0, callback_next_at = '', callback_error = '', updated_at = ? WHERE id = ? AND state = ? AND callback_url != '' AND callback_state = 'failed'`,
		nowUTC(), id, IntakeStarted)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

// IntakeByExt is the intake of this source and id, nil when none.
func (s *Store) IntakeByExt(ctx context.Context, source, extID string) (*Intake, error) {
	var in Intake
	err := s.reader().GetContext(ctx, &in, `SELECT `+intakeCols+` FROM board_intakes WHERE source = ? AND ext_id = ?`, source, extID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &in, err
}

// GetIntake is the intake with this id, nil when none.
func (s *Store) GetIntake(ctx context.Context, id string) (*Intake, error) {
	var in Intake
	err := s.reader().GetContext(ctx, &in, `SELECT `+intakeCols+` FROM board_intakes WHERE id = ?`, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &in, err
}

// GoalHasOpenIntake is whether an ask that started this goal is still running (state started, its goal not yet closed): the goal's close-out is then the point of the team, and the goal's driver is told
// the close command when the last task completes (task #25819).
func (s *Store) GoalHasOpenIntake(ctx context.Context, boardID string, goalID int64) (bool, error) {
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM board_intakes WHERE board_id = ? AND goal_id = ? AND state = ? AND closed_at = ''`, boardID, goalID, IntakeStarted)
	return n > 0, err
}

// FinishIntake records the team and goal an ask started.
func (s *Store) FinishIntake(ctx context.Context, id, boardID string, goalID int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE board_intakes SET board_id = ?, goal_id = ?, state = ?, updated_at = ? WHERE id = ?`, boardID, goalID, IntakeStarted, nowUTC(), id)
	return err
}

// DropIntake takes back a reservation whose team did not start, so the same ask can be posted again.
func (s *Store) DropIntake(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM board_intakes WHERE id = ? AND state = ?`, id, IntakeStarting)
	return err
}

// DeleteIntake removes the row of an ask whose team was started and then taken back (its launch failed after the goal was made, #25124), so the same ask can be posted again.
func (s *Store) DeleteIntake(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM board_intakes WHERE id = ?`, id)
	return err
}

// PostIntakeNote puts a line on the board of the team an ask started, as Coral's own sender: which playbook file took the ask and the rules that apply. The caller has cleaned it and defused every part that came
// from a file or from the ask (DefuseMentions), so it names no member; it is stored as given.
func (s *Store) PostIntakeNote(ctx context.Context, project, text string) {
	if _, err := s.PostSystemDefusedMessage(ctx, project, "Coral", text, nil); err != nil {
		slog.Warn("[intake] the note on the team's board was not posted", "board", project, "error", err)
	}
}

func newIntakeSecret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic("no randomness for an intake secret: " + err.Error())
	}
	return hex.EncodeToString(b)
}

// Close-out steps. Each is taken once: ClaimCloseoutStep sets the step's time only if it was empty, so two passes (or a pass and a restart) never do a step twice; a step that fails gives its claim back.
const (
	StepNeedsYou = "needs_you_at"
	StepSleep    = "slept_at"
)

// PendingCloseouts are the intakes whose goal closed and that still have a step to do: the summary to Needs you, the team's sleep, or a callback that is due (state "" or "retry", next try not in the future).
func (s *Store) PendingCloseouts(ctx context.Context, now string) ([]Intake, error) {
	var out []Intake
	err := s.reader().SelectContext(ctx, &out, `SELECT `+intakeCols+` FROM board_intakes WHERE state = ? AND closed_at != '' AND (
		needs_you_at = '' OR slept_at = '' OR (callback_url != '' AND callback_state IN ('', 'retry') AND callback_next_at <= ?)) ORDER BY closed_at, id LIMIT 50`, IntakeStarted, now)
	return out, err
}

// ClaimCloseoutStep takes a step of a close-out: true when this caller is the one to do it.
func (s *Store) ClaimCloseoutStep(ctx context.Context, id, step string) (bool, error) {
	if step != StepNeedsYou && step != StepSleep {
		return false, errors.New("unknown close-out step")
	}
	res, err := s.db.ExecContext(ctx, `UPDATE board_intakes SET `+step+` = ?, updated_at = ? WHERE id = ? AND `+step+` = ''`, nowUTC(), nowUTC(), id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

// ReleaseCloseoutStep gives a claimed step back after it failed, so the next pass tries it again.
func (s *Store) ReleaseCloseoutStep(ctx context.Context, id, step string) {
	if step == StepNeedsYou || step == StepSleep {
		_, _ = s.db.ExecContext(ctx, `UPDATE board_intakes SET `+step+` = '', updated_at = ? WHERE id = ?`, nowUTC(), id)
	}
}

// RecordCallbackAttempt keeps the outcome of a callback try: state "sent", "retry" (with the time of the next try) or "failed" (no more tries). The reason is a short plain sentence: never the secret, never the
// response body.
func (s *Store) RecordCallbackAttempt(ctx context.Context, id, state, nextAt, reason string) error {
	if len(reason) > 300 {
		reason = reason[:300]
	}
	_, err := s.db.ExecContext(ctx, `UPDATE board_intakes SET callback_state = ?, callback_attempts = callback_attempts + 1, callback_next_at = ?, callback_error = ?, updated_at = ? WHERE id = ?`, state, nextAt, reason, nowUTC(), id)
	return err
}
