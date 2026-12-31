package board

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/sqlmarks"
)

// The Activity record (#12064, #12069): one row each time the Operator acts on something in Needs you. It is a record for the Operator, NOT a tamper-proof audit trail: any program that runs as the
// Operator's user can edit the database file. So each row carries the SHA-256 of the row before it and of its own fields, and a head row remembers the last one: an edited or removed row, or rows cut off the
// end, show as a break (VerifyActivity) and the page says "the record was changed outside Coral". That detects tampering; it does not prevent it. Rows are only added here; the only thing that removes
// one is the daily trim by age or count (TrimActivity), which logs how many went. A deleted team's rows stay: a record of what happened is not part of the board.

const (
	// ActivityMaxRows and ActivityMaxAge bound the record: a year or 50,000 rows, whichever is less.
	ActivityMaxRows = 50000
	ActivityMaxAge  = 365 * 24 * time.Hour
	// ActivityNoteCap is the most characters of the Operator's note or chosen option that is kept.
	ActivityNoteCap = 200
	// activityTextCap bounds an item's title (text an agent wrote).
	activityTextCap = 120
	// activityAskerCap bounds the asker's name on an ask's row.
	activityAskerCap = 80
	// activityAskCap bounds the question an agent put to the Operator with a file, kept on the file's row (#19828): the same length the question is stored at.
	activityAskCap = MaxReviewQuestionRunes
	// ActivityMaxLimit is the most rows one read returns (a larger limit is cut to it); the answer says whether more exist.
	ActivityMaxLimit = 200
	// activityTimeFormat is a row's time (kept in milliseconds, not timefmt.Layout: Coral Hub reads it with the same layout and merges computers' records on it; #25671): UTC with milliseconds, fixed width, so it sorts as text and a merge of several computers' records can order by (time, id).
	activityTimeFormat = "2006-01-02T15:04:05.000Z"
)

// The actions that are recorded.
const (
	ActApprove    = "approve"
	ActChanges    = "changes"
	ActDeny       = "deny"
	ActIgnore     = "ignore"
	ActSupersede  = "supersede"
	ActUnignore   = "unignore"
	ActSave       = "save"
	ActUnsave     = "unsave"
	ActUndone     = "undone" // a decision that was rolled back because the agent could not be told
	ActAnswer     = "answer"
	ActDismiss    = "dismiss"
	ActGoalDone   = "goal_close"
	ActProposal   = "proposal"
	ActMarkRead   = "mark_read"
	ActGoalReview = "goal_review"
	// ActSendReview and ActUnsendReview: the Operator sent a file for review from the Artifacts tab, or took it out again (#13231).
	ActSendReview   = "send_review"
	ActUnsendReview = "unsend_review"
	// ActHubUpdateCheck and ActHubUpdateRelaunch: Coral Hub's owner had this computer check for an update, or relaunch into one it staged (#13340, #13258). The row names the Hub user.
	ActHubUpdateCheck    = "hub_update_check"
	ActHubUpdateRelaunch = "hub_update_relaunch"
	// The rest of what the Operator does in the Inbox and the task pages (#13609): every click that changes something is a row. A task action's item is the task (kind "task"), and an agent
	// action's item is the agent's session name (kind "agent").
	ActTaskCreate   = "task_create"
	ActTaskComplete = "task_complete"
	ActTaskCancel   = "task_cancel"
	ActTaskPublish  = "task_publish"
	ActTaskEdit     = "task_edit"     // the words, the owner, the priority or the goal of a task
	ActTaskRemind   = "task_remind"   // a nudge, a reminder, or stopping one
	ActTaskPark     = "task_park"     // park, put back, or release a task
	ActTaskReply    = "task_reply"    // the Operator's words on a task
	ActAuthApprove  = "auth_approve"  // the Operator (or a server collaborator) approved a worker's scoped authorization request (task #30181)
	ActAuthDeny     = "auth_deny"     // ... denied one
	ActAuthNotify   = "auth_notify"   // Coral typed the fixed decision line into the worker's terminal (setting auth_request_notify, default off)
	ActAuthConsume  = "auth_consume"  // the worker used one item of an approved request: its own report, not enforcement
	ActPromptAnswer = "prompt_answer" // an answer that is neither: a question's option or a typed answer; the note is the option's label
	ActPromptAllow  = "prompt_allow"  // a permission prompt answered Yes (once or always); the note is the option's label, which says which
	ActPromptReject = "prompt_reject" // a permission prompt answered No; the note is the option's label
	ActWaitDismiss  = "wait_dismiss"
	ActWaitSend     = "wait_send"
	ActMessage      = "message" // a message the Operator posted to a team's board
	// Slice 2 (#13609): the rest of the Inbox, Files, Saved and Chats clicks.
	ActMarkUnread  = "mark_unread" // with ActMarkRead: the explicit Mark read and Mark unread buttons (opening a file marks it read by itself: not a click)
	ActFileTags    = "file_tags"   // the tag editor of a file
	ActFileStar    = "file_star"
	ActFileUnstar  = "file_unstar"
	ActFileKeep    = "file_keep"
	ActFileRelease = "file_release"
	// ActPreviewTrust and ActPreviewUntrust: the owner turned scripts on for one version of an HTML file in the viewer, or off again (#14730).
	ActPreviewTrust   = "preview_trust"
	ActPreviewUntrust = "preview_untrust"
	ActFileDelete     = "file_delete"
	ActFileShare      = "file_share"     // a file shared with an agent
	ActFileEditSend   = "file_edit_send" // the Operator sent a saved edit of a file, as a diff, to agents (#13802)
	ActFileEdit       = "file_edit"      // a Markdown file saved from the dashboard's editor as a new version (#13757)
	ActSavedAdd       = "saved_add"
	ActSavedUpdate    = "saved_update" // Done or Reopen on a saved message
	ActSavedRemove    = "saved_remove"
	ActChatFlag       = "chat_flag" // star or archive of a chat
	ActChatSend       = "chat_send" // the chat composer's Send to an agent
	ActRunSeen        = "run_seen"  // a failed run opened or dismissed
	ActAgentsRecord   = "agents_record"
	ActKeepFullAccess = "keep_full_access" // the Operator turned "keep Full access when this agent restarts" on or off for a Codex agent; the note says which (#14061)
	ActGoalCreate     = "goal_create"
	ActGoalEdit       = "goal_edit" // a goal's words, or Reopen
	ActGoalDriver     = "goal_driver"
	ActGoalMove       = "goal_move"
	ActGoalRequestAdd = "goal_request_accept"
	ActGoalRequestNo  = "goal_request_decline"
	ActFileComment    = "file_comment"  // the person commented on a file (the note is the comment, redacted and cut) (#17360)
	ActFileReply      = "file_reply"    // an agent answered in a file's comment thread; asker is the agent (#17360)
	ActFileReview     = "file_review"   // an agent put a file in Needs you for review; asker is the agent, the note is its question (#17174)
	ActFileVersion    = "file_version"  // an agent uploaded a new version of a file; asker is the agent, the note says which version (#17360)
	ActInboxHide      = "inbox_hide"    // Dismiss or Not yet on a goal-looks-done row, a welcome item's Dismiss: kept in settings
	ActAgentSleep     = "agent_sleep"   // the Operator put one agent to sleep (#16972); the item is the agent
	ActAgentWake      = "agent_wake"    // the Operator woke one agent (#16972)
	ActWorktreeKept   = "worktree_kept" // an archive asked for the worker's own worktree to go and it was kept (#21468); the item is the agent, the note says why, the asker is the agent that archived it
	ActLinkKeyMake    = "link_key_make" // a request key for a self-hosted Hub was made at this computer (#20959); the item is the key id, the title its name, the note who made it, never the key
	ActLinkKeyRevoke  = "link_key_revoke"
	ActCollabAction   = "collab_action"  // a server collaborator launched, ended or deleted something, or pinned a folder (#28585); the kind says which of those, the title names it, the actor is "collab:<id>"
	ActSettingChange  = "setting_change" // the Operator saved settings (#16972); the note names the settings, never their values
)

// ActivityMeta is what a handler knows about the action, set on the context so the store's own transaction can write the row: the actor and source come from the verified request, never the body.
type ActivityMeta struct {
	Actor   string // "local", or "hub:" and an opaque label of the Hub account
	Source  string // "local" or "hub", from the request's own provenance
	Hint    string // "phone" or "": what the page said about itself, shown as reported by the page
	Surface string // "inbox", "chat" or "": which part of the page the action was taken in, as the page said (a closed list; anything else is nothing)
	Note    string // already cleaned, redacted and cut by the caller ("" when the redactor refused)
	Title   string // the item's title as text (cleaned and cut here)
	// TaskID is the task a file's upload says it is linked to, which only the handler knows (the board store does not hold uploads): kept on a file row only when the team has that task, and its goal comes
	// from the task (#14421). Any other kind of row ignores it.
	TaskID int64
	Asker  string // on a row about an ask: who asked (cleaned and cut here); the Title is the ask's line (#14422)
	Ask    string // on a file's decision: the question the agent asked with the file, as the person saw it (cleaned and cut here, #19828); empty when it asked none
	// Command is the request a permission prompt drew, as its card showed it (#22144): already redacted by the caller, kept only on a prompt_allow or prompt_reject row, cleaned and cut here to
	// activityCommandCap (CommandCut then says so). Empty when the request was not read whole, or the redactor refused it.
	Command string
}

type activityKey struct{}

// WithActivity says an action on this context is the Operator's, so a store write that is one of the recorded actions also records it, in its own transaction.
func WithActivity(ctx context.Context, m ActivityMeta) context.Context {
	return context.WithValue(ctx, activityKey{}, m)
}

func activityOf(ctx context.Context) (ActivityMeta, bool) {
	m, ok := ctx.Value(activityKey{}).(ActivityMeta)
	return m, ok
}

// OperatorAction is one row of the record.
type OperatorAction struct {
	ID       int64  `db:"id" json:"id"`
	At       string `db:"at" json:"at"`
	Actor    string `db:"actor" json:"actor"`
	Action   string `db:"action" json:"action"`
	ItemKind string `db:"item_kind" json:"item_kind"` // file, question, goal, proposal, message
	ItemID   string `db:"item_id" json:"item_id"`
	Version  string `db:"version" json:"version,omitempty"` // a file: the digest of the exact version acted on
	Team     string `db:"team" json:"team"`
	Source   string `db:"source" json:"source"`
	Hint     string `db:"hint" json:"hint,omitempty"`
	Surface  string `db:"surface" json:"surface,omitempty"` // what the page said it was (inbox or chat), like Hint: a page-reported word from a closed list, never text
	Title    string `db:"title" json:"title,omitempty"`
	Note     string `db:"note" json:"note,omitempty"`
	// GoalID and TaskID are the goal and task the row was about, saved when it was written (#14421): nil for a row with none, and for every row from before they existed (never guessed afterwards). Both are
	// inside the row's hash when either is set; a row with neither hashes as it always did.
	GoalID *int64 `db:"goal_id" json:"goal_id,omitempty"`
	TaskID *int64 `db:"task_id" json:"task_id,omitempty"`
	// Asker is who asked, on a row about an ask: the row's Title is then the ask's own line, and this keeps the asker readable beside it (#14422). Empty on every other row and on every row made before it.
	Asker string `db:"asker" json:"asker,omitempty"`
	// Ask is the question the agent put to the Operator with a file, kept when the Operator decides on it (#19828): written only on a new row, never filled in afterwards. Empty on every other row and on every row made before it.
	Ask string `db:"ask" json:"ask,omitempty"`
	// Command and CommandCut: the command an agent asked to run, on an answered permission prompt's row (#22144, Security's design call): redacted before it is stored and hashed, at most
	// activityCommandCap runes ("…" and CommandCut when it was longer). Read only by the person's own Activity list (and the chain check); empty on every other row and every row made before it.
	Command    string `db:"command" json:"command,omitempty"`
	CommandCut bool   `db:"command_cut" json:"command_cut,omitempty"`
	PrevHash   string `db:"prev_hash" json:"-"`
	Hash       string `db:"hash" json:"-"`
}

func (s *Store) ensureOperatorActionsSchema(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS operator_actions (
		id        INTEGER PRIMARY KEY AUTOINCREMENT,
		at        TEXT NOT NULL,
		actor     TEXT NOT NULL,
		action    TEXT NOT NULL,
		item_kind TEXT NOT NULL,
		item_id   TEXT NOT NULL,
		version   TEXT NOT NULL DEFAULT '',
		team      TEXT NOT NULL,
		source    TEXT NOT NULL,
		hint      TEXT NOT NULL DEFAULT '',
		surface   TEXT NOT NULL DEFAULT '',
		title     TEXT NOT NULL DEFAULT '',
		note      TEXT NOT NULL DEFAULT '',
		prev_hash TEXT NOT NULL,
		hash      TEXT NOT NULL
	)`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_operator_actions_team ON operator_actions(team, id)`); err != nil {
		return err
	}
	// the goal and task of a row (#14421): nullable, so an old row stays empty. No index: the record is cut at ActivityMaxRows (50,000) and a filter by goal or task reads it whole.
	for _, col := range []string{"goal_id", "task_id"} {
		if _, err := s.db.ExecContext(ctx, `ALTER TABLE operator_actions ADD COLUMN `+col+` INTEGER`); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			return err
		}
	}
	// who asked, on a row about an ask (#14422): added to a record that has none; an old row keeps '' and its hash (the field joins the hash only when it has text)
	if _, err := s.db.ExecContext(ctx, `ALTER TABLE operator_actions ADD COLUMN asker TEXT NOT NULL DEFAULT ''`); err != nil && !strings.Contains(err.Error(), "duplicate column") {
		return err
	}
	// the question a file was sent with, on a file's decision (#19828): added to a record that has none; an old row keeps '' and its hash (the field joins the hash only when it has text)
	if _, err := s.db.ExecContext(ctx, `ALTER TABLE operator_actions ADD COLUMN ask TEXT NOT NULL DEFAULT ''`); err != nil && !strings.Contains(err.Error(), "duplicate column") {
		return err
	}
	for _, ddl := range []string{`ALTER TABLE operator_actions ADD COLUMN command TEXT NOT NULL DEFAULT ''`, `ALTER TABLE operator_actions ADD COLUMN command_cut INTEGER NOT NULL DEFAULT 0`} { // #22144
		if _, err := s.db.ExecContext(ctx, ddl); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			return err
		}
	}
	// the thread reads (#14440, Security's INFO 4) filter this record by team and goal or task, and count by task for a page of summaries: indexed, so a thread never reads the whole record
	for _, idx := range []string{
		`CREATE INDEX IF NOT EXISTS idx_operator_actions_team_goal ON operator_actions(team, goal_id)`,
		`CREATE INDEX IF NOT EXISTS idx_operator_actions_team_task ON operator_actions(team, task_id)`,
	} {
		if _, err := s.db.ExecContext(ctx, idx); err != nil {
			return err
		}
	}
	// this record's own id, made once and never derived from anything else (not the telemetry id): the Hub pairs it with a row's id, which is unique only within one computer's record
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS operator_actions_record (one INTEGER PRIMARY KEY CHECK (one = 1), record_id TEXT NOT NULL)`); err != nil {
		return err
	}
	var rid [16]byte
	if _, err := rand.Read(rid[:]); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO operator_actions_record (one, record_id) VALUES (1, ?)`, hex.EncodeToString(rid[:])); err != nil {
		return err
	}
	// the head: the id and hash of the newest row ever added (so rows cut off the end show), and the id and previous hash of the oldest kept row (the anchor: rows cut off the front show), which only a trim moves
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS operator_actions_head (
		one       INTEGER PRIMARY KEY CHECK (one = 1),
		last_id   INTEGER NOT NULL,
		last_hash TEXT NOT NULL,
		first_id        INTEGER NOT NULL,
		first_prev_hash TEXT NOT NULL
	)`)
	return err
}

// activityText is text that an agent wrote or the Operator typed, made safe to store and to show: control, zero-width and reordering characters gone, runs of space one, cut to n characters.
func activityText(s string, n int) string {
	var b strings.Builder
	space := false
	for _, r := range s {
		switch {
		case unicode.Is(unicode.Cf, r), unicode.Is(unicode.Zl, r), unicode.Is(unicode.Zp, r), unicode.IsControl(r) && !unicode.IsSpace(r):
			continue // every format character (zero-width, bidi marks and overrides, the tag block), the line and paragraph separators, and control characters are dropped
		case unicode.IsSpace(r):
			space = true
			continue
		}
		if space && b.Len() > 0 {
			b.WriteByte(' ')
		}
		space = false
		b.WriteRune(r)
	}
	out := []rune(b.String())
	if len(out) > n {
		out = out[:n]
	}
	return string(out)
}

// activityCommandCap bounds the command kept on an answered permission prompt's row (#22144, Security's design call).
const activityCommandCap = 500

// activityCommand cleans a command for its row and cuts it to activityCommandCap runes, the last one "…" when it was longer (cut is then true).
func activityCommand(cmd string) (string, bool) {
	full := []rune(activityText(cmd, 4*activityCommandCap))
	if len(full) <= activityCommandCap {
		return string(full), false
	}
	return string(full[:activityCommandCap-1]) + "…", true
}

// activityHash chains a row: the SHA-256 of the previous hash and of every field of this row, each length-prefixed so no two rows hash alike by moving a character between fields.
func activityHash(prev string, a OperatorAction) string {
	h := sha256.New()
	fields := []string{prev, a.At, a.Actor, a.Action, a.ItemKind, a.ItemID, a.Version, a.Team, a.Source, a.Hint, a.Surface, a.Title, a.Note}
	if a.Asker != "" { // a row made before the field (or one with no asker) hashes as it always did, so the record's chain still verifies (#14422)
		fields = append(fields, "asker", a.Asker)
	}
	if a.Ask != "" { // the same for the question (#19828): a row with none hashes exactly as before the column, so no old row's hash changes
		fields = append(fields, "ask", a.Ask)
	}
	if a.Command != "" { // and for the command (#22144): the redacted text is what is hashed; a row with none hashes as before
		fields = append(fields, "command", a.Command, "command_cut", strconv.FormatBool(a.CommandCut))
	}
	for _, f := range fields {
		fmt.Fprintf(h, "%d:%s|", len(f), f)
	}
	if a.GoalID != nil || a.TaskID != nil { // a row with a thread hashes it too; one with none hashes exactly as before the columns, so no old row's hash changes (#14421)
		for _, f := range []string{threadIDText(a.GoalID), threadIDText(a.TaskID)} {
			fmt.Fprintf(h, "%d:%s|", len(f), f)
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

func threadIDText(p *int64) string {
	if p == nil {
		return ""
	}
	return strconv.FormatInt(*p, 10)
}

type activityExec interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	GetContext(ctx context.Context, dest any, query string, args ...any) error
}

// appendActivity adds one row to the chain through q (a transaction, when the action is a write in this database: then the row exists exactly when the action happened). The caller holds s.activityMu.
func appendActivity(ctx context.Context, q activityExec, now time.Time, m ActivityMeta, action, kind, item, version, team string) error {
	_, err := appendActivityRow(ctx, q, now, m, action, kind, item, version, team)
	return err
}

// appendActivityRow is appendActivity that also says the new row's id.
func appendActivityRow(ctx context.Context, q activityExec, now time.Time, m ActivityMeta, action, kind, item, version, team string) (int64, error) {
	var head struct {
		LastID   int64  `db:"last_id"`
		LastHash string `db:"last_hash"`
	}
	if err := q.GetContext(ctx, &head, `SELECT last_id, last_hash FROM operator_actions_head WHERE one = 1`); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	source := m.Source
	if source != "hub" {
		source = "local"
	}
	hint := ""
	if m.Hint == "phone" {
		hint = "phone"
	}
	surface := ValidSurface(m.Surface)
	goal, task := resolveThread(ctx, q, m, kind, item, team)
	a := OperatorAction{At: now.UTC().Format(activityTimeFormat), Actor: m.Actor, Action: action, ItemKind: kind, ItemID: item, Version: version, Team: team, Source: source, Hint: hint, Surface: surface,
		Title: activityText(m.Title, activityTextCap), Note: activityText(m.Note, ActivityNoteCap), GoalID: goal, TaskID: task, Asker: activityText(m.Asker, activityAskerCap), Ask: activityText(m.Ask, activityAskCap), PrevHash: head.LastHash}
	if a.Actor == "" {
		a.Actor = "local"
	}
	if action == ActPromptAllow || action == ActPromptReject { // a command is kept on an answered permission prompt's row only (#22144)
		a.Command, a.CommandCut = activityCommand(m.Command)
	}
	a.Hash = activityHash(a.PrevHash, a)
	// the row and the head are one step: a failure between them leaves neither (a savepoint inside the caller's transaction), so the chain never shows a break the action did not cause
	if _, err := q.ExecContext(ctx, `SAVEPOINT activity_row`); err != nil {
		return 0, err
	}
	fail := func(err error) error {
		_, _ = q.ExecContext(ctx, `ROLLBACK TO activity_row`)
		_, _ = q.ExecContext(ctx, `RELEASE activity_row`)
		return err
	}
	res, err := q.ExecContext(ctx, `INSERT INTO operator_actions (at, actor, action, item_kind, item_id, version, team, source, hint, surface, title, note, asker, ask, command, command_cut, goal_id, task_id, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		a.At, a.Actor, a.Action, a.ItemKind, a.ItemID, a.Version, a.Team, a.Source, a.Hint, a.Surface, a.Title, a.Note, a.Asker, a.Ask, a.Command, a.CommandCut, a.GoalID, a.TaskID, a.PrevHash, a.Hash)
	if err != nil {
		return 0, fail(err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, fail(err)
	}
	// the anchor is set by the first row ever and moved only by TrimActivity
	if _, err := q.ExecContext(ctx, `INSERT INTO operator_actions_head (one, last_id, last_hash, first_id, first_prev_hash) VALUES (1, ?, ?, ?, ?) ON CONFLICT(one) DO UPDATE SET last_id = excluded.last_id, last_hash = excluded.last_hash`, id, a.Hash, id, a.PrevHash); err != nil {
		return 0, fail(err)
	}
	_, err = q.ExecContext(ctx, `RELEASE activity_row`)
	return id, err
}

// resolveThread is the goal and task a row is about, found in the same transaction the row is written in (#14421), or nil for each when there is none or this team does not have it. Only the kinds that
// have a thread say one: an ask (its subject, board_ask_subjects), a task action (the task, and its goal), a goal action (the goal) and a file (the task its handler named, and that task's goal). A prompt, a
// wait and a plain team message have none, and a task or goal id is kept only when it is this team's own: ids are never carried across teams or guessed.
func resolveThread(ctx context.Context, q activityExec, m ActivityMeta, kind, item, team string) (goal, task *int64) {
	if team == "" {
		return nil, nil
	}
	var goalID, taskID int64
	switch kind {
	case "question":
		if id, err := strconv.ParseInt(item, 10, 64); err == nil && id > 0 {
			var sj struct {
				GoalID int64 `db:"goal_id"`
				TaskID int64 `db:"task_id"`
			}
			if err := q.GetContext(ctx, &sj, `SELECT goal_id, task_id FROM board_ask_subjects WHERE message_id = ? AND project = ?`, id, team); err == nil {
				goalID, taskID = sj.GoalID, sj.TaskID
			}
		}
	case "task":
		if id, err := strconv.ParseInt(item, 10, 64); err == nil && id > 0 {
			taskID = id
		}
	case "goal":
		if id, err := strconv.ParseInt(item, 10, 64); err == nil && id > 0 {
			goalID = id
		}
	case "file":
		taskID = m.TaskID
	default:
		return nil, nil
	}
	if taskID > 0 { // the team must have the task; a goal the row did not name is the task's
		var g sql.NullInt64
		if err := q.GetContext(ctx, &g, `SELECT goal_id FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, team); err != nil {
			taskID = 0
		} else if goalID == 0 && g.Valid {
			goalID = g.Int64
		}
	}
	if goalID > 0 { // and the goal
		var one int64
		if err := q.GetContext(ctx, &one, `SELECT id FROM board_goals WHERE id = ? AND board_id = ?`, goalID, team); err != nil {
			goalID = 0
		}
	}
	if goalID > 0 {
		goal = &goalID
	}
	if taskID > 0 {
		task = &taskID
	}
	return goal, task
}

// recordInTx writes the row for ctx's action in tx when the context says the Operator acted. A failure to write it is the transaction's failure only for a board write the row must match; the caller decides.
func (s *Store) recordInTx(ctx context.Context, tx *sqlx.Tx, now time.Time, action, kind, item, version, team string) error {
	m, ok := activityOf(ctx)
	if !ok {
		return nil
	}
	return appendActivity(ctx, tx, now, m, action, kind, item, version, team)
}

// RecordActivity adds a row for an action that is not a write in this database's own transaction (best effort: a crash between the action and its row can lose one row). It never returns an error that
// should stop the Operator's action: the failure is logged and returned for a test.
func (s *Store) RecordActivity(ctx context.Context, m ActivityMeta, action, kind, item, version, team string) error {
	return s.recordActivityBy(ctx, m, action, kind, item, version, team, "")
}

// ActorActivity is the kind of record_actors row that says who made an Activity row (task #29947): Ref is the row's id, the board its team. It is written with the row, in the same transaction, for the rows whose
// maker the Team tab names (a message sent to an agent, a post on a team's board, a reply on a task); a row from before it has none.
const ActorActivity = "activity"

// RecordActivityBy is RecordActivity that also keeps who made the row, as the person the request's context says (a stamped Hub request is that Hub person, "Operator" at this computer is the local person; see actorFields):
// pass actor "Operator" for an action at this computer and "hub" for a request the connector stamped. An actor that is no person keeps nothing.
func (s *Store) RecordActivityBy(ctx context.Context, m ActivityMeta, action, kind, item, version, team, actor string) error {
	return s.recordActivityBy(ctx, m, action, kind, item, version, team, actor)
}

func (s *Store) recordActivityBy(ctx context.Context, m ActivityMeta, action, kind, item, version, team, actor string) error {
	s.activityMu.Lock()
	defer s.activityMu.Unlock()
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		slog.Warn("[activity] row not recorded", "action", action, "error", err)
		return err
	}
	defer tx.Rollback()
	id, err := appendActivityRow(ctx, tx, time.Now(), m, action, kind, item, version, team)
	if err != nil {
		slog.Warn("[activity] row not recorded", "action", action, "error", err)
		return err
	}
	if actor != "" && id > 0 {
		if err := noteActor(ctx, tx, team, ActorActivity, strconv.FormatInt(id, 10), "", actor); err != nil { // the maker is part of the row's own transaction: both or neither
			slog.Warn("[activity] row not recorded", "action", action, "error", err)
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		slog.Warn("[activity] row not recorded", "action", action, "error", err)
		return err
	}
	return nil
}

// ActivityCheck is what VerifyActivity found.
type ActivityCheck struct {
	Rows     int    `json:"rows"`
	Intact   bool   `json:"intact"`
	FirstBad int64  `json:"first_bad,omitempty"` // the id of the first row that does not match (0 when the break is rows missing from an end)
	Reason   string `json:"reason,omitempty"`    // "edited", "removed" or "cut_off"
	// Note is what the check can and cannot say, kept here so the page and the release text cannot say more than it does: the chain has no secret, so a program that can write the database can re-hash every row
	// and the head and leave no break.
	Note string `json:"note"`
}

// ActivityCheckNote is the sentence the page shows with the check.
const ActivityCheckNote = "Edits made outside Coral are shown unless the whole record was rewritten."

// VerifyActivity walks the chain from the oldest kept row, compares that row with the head's anchor (rows cut off the front), and the last row with the head's last (rows cut off the end). The rows a trim
// removed are not checked: the trim moved the anchor.
func (s *Store) VerifyActivity(ctx context.Context) (ActivityCheck, error) {
	rows := []OperatorAction{}
	if err := s.db.SelectContext(ctx, &rows, `SELECT id, at, actor, action, item_kind, item_id, version, team, source, hint, surface, title, note, asker, ask, command, command_cut, goal_id, task_id, prev_hash, hash FROM operator_actions ORDER BY id`); err != nil {
		return ActivityCheck{}, err
	}
	var head struct {
		LastID        int64  `db:"last_id"`
		LastHash      string `db:"last_hash"`
		FirstID       int64  `db:"first_id"`
		FirstPrevHash string `db:"first_prev_hash"`
	}
	haveHead := true
	if err := s.db.GetContext(ctx, &head, `SELECT last_id, last_hash, first_id, first_prev_hash FROM operator_actions_head WHERE one = 1`); err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			return ActivityCheck{}, err
		}
		haveHead = false
	}
	broken := func(first int64, reason string) (ActivityCheck, error) {
		return ActivityCheck{Rows: len(rows), FirstBad: first, Reason: reason, Note: ActivityCheckNote}, nil
	}
	for i, a := range rows {
		if activityHash(a.PrevHash, a) != a.Hash {
			return broken(a.ID, "edited")
		}
		if i > 0 && a.PrevHash != rows[i-1].Hash {
			return broken(a.ID, "removed")
		}
	}
	switch {
	case !haveHead && len(rows) > 0:
		return broken(0, "cut_off")
	case !haveHead:
		// nothing was ever recorded
	case len(rows) == 0 && head.FirstID <= head.LastID:
		return broken(0, "cut_off") // rows were there and are not (a trim leaves the anchor past the last row when it removes them all)
	case len(rows) > 0 && (rows[0].ID != head.FirstID || rows[0].PrevHash != head.FirstPrevHash):
		return broken(rows[0].ID, "removed") // the oldest rows were cut off by something other than the trim
	case len(rows) > 0 && (rows[len(rows)-1].ID != head.LastID || rows[len(rows)-1].Hash != head.LastHash):
		return broken(0, "cut_off")
	}
	return ActivityCheck{Rows: len(rows), Intact: true, Note: ActivityCheckNote}, nil
}

// ActivityFilter narrows a list.
type ActivityFilter struct {
	Team, Action string
	Actor        string // only this actor's rows (a team's owner reads their own rows alone: the Operator's choice, #12070)
	// OwnerOf (#21435): on a personal computer the Hub's owner reads only their own rows: these actors exactly, and the actors that start with one of the prefixes (the agent files' "agent:"). Empty: no such filter.
	Actors        []string
	ActorPrefixes []string
	BeforeID      int64  // rows older than this id (the next page)
	BeforeAt      string // with BeforeID: rows older than this (time, id), the cursor a merge of several computers' records pages by
	After, Before string // the calendar's days as UTC time text (calday.Window): at >= After and at < Before ("" is open); task #25812
	Limit         int
	GoalID        int64 // only the rows about this goal (0: any); a row from before the columns has none and is never matched (#14421)
	TaskID        int64 // only the rows about this task (0: any)
	// Actions and NotActions (task #26037): only rows whose action is one of Actions (nil: any; empty but not nil: none), and never one of NotActions. The Activity folder's
	// Decision filter, its Important view and the chat_send rows it never draws are said here, so its Calendar counts them in SQL and not row by row.
	Actions, NotActions []string
}

// ActivityRecordID is this computer's record's own id (see operator_actions_record).
func (s *Store) ActivityRecordID(ctx context.Context) (string, error) {
	var id string
	err := s.reader().GetContext(ctx, &id, `SELECT record_id FROM operator_actions_record WHERE one = 1`)
	return id, err
}

// ListActivity is the newest rows first, a page at a time.
func (s *Store) ListActivity(ctx context.Context, f ActivityFilter) ([]OperatorAction, error) {
	rows, _, err := s.ActivityPage(ctx, f)
	return rows, err
}

// activityActorsClause is the SQL and arguments of the Actors / ActorPrefixes filter (" AND (...)"), or "" when neither is set. A prefix is matched by its length and bytes, never as a pattern.
func activityActorsClause(f ActivityFilter) (string, []any) {
	if len(f.Actors) == 0 && len(f.ActorPrefixes) == 0 {
		return "", nil
	}
	var parts []string
	var args []any
	if len(f.Actors) > 0 {
		parts = append(parts, `actor IN (`+sqlmarks.Marks(len(f.Actors))+`)`)
		for _, a := range f.Actors {
			args = append(args, a)
		}
	}
	for _, p := range f.ActorPrefixes {
		parts = append(parts, `substr(actor, 1, ?) = ?`)
		args = append(args, len([]rune(p)), p)
	}
	return ` AND (` + strings.Join(parts, ` OR `) + `)`, args
}

// CountActivityWhere is how many rows the filter's actor clause lets through (the check's count for a reader who sees only part of the record).
func (s *Store) CountActivityWhere(ctx context.Context, f ActivityFilter) (int, error) {
	c, a := activityActorsClause(f)
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM operator_actions WHERE 1 = 1`+c, a...)
	return n, err
}

// activityWhere is the filter's conditions (each starts with AND, after a WHERE 1 = 1), with their arguments: the list and the calendar's per-day counts read the same rows.
func activityWhere(f ActivityFilter) (string, []any) {
	var q string
	var args []any
	if f.Team != "" {
		q += ` AND team = ?`
		args = append(args, f.Team)
	}
	if f.Action != "" {
		q += ` AND action = ?`
		args = append(args, f.Action)
	}
	if f.Actor != "" {
		q += ` AND actor = ?`
		args = append(args, f.Actor)
	}
	if c, a := activityActorsClause(f); c != "" {
		q += c
		args = append(args, a...)
	}
	if f.GoalID > 0 {
		q += ` AND goal_id = ?`
		args = append(args, f.GoalID)
	}
	if f.TaskID > 0 {
		q += ` AND task_id = ?`
		args = append(args, f.TaskID)
	}
	if f.Actions != nil {
		if len(f.Actions) == 0 {
			q += ` AND 0`
		} else {
			q += ` AND action IN (?` + strings.Repeat(`, ?`, len(f.Actions)-1) + `)`
			for _, a := range f.Actions {
				args = append(args, a)
			}
		}
	}
	if len(f.NotActions) > 0 {
		q += ` AND action NOT IN (?` + strings.Repeat(`, ?`, len(f.NotActions)-1) + `)`
		for _, a := range f.NotActions {
			args = append(args, a)
		}
	}
	if f.After != "" {
		q += ` AND at >= ?`
		args = append(args, f.After)
	}
	if f.Before != "" {
		q += ` AND at < ?`
		args = append(args, f.Before)
	}
	return q, args
}

// ActivityDayCounts is how many rows the filter matches on each day: one GROUP BY of dayExpr (a SQL expression of at with its arguments,
// calday.Month.SQLDay) over the rows the list reads, the filter's After and Before holding it to the month (task #25812).
func (s *Store) ActivityDayCounts(ctx context.Context, f ActivityFilter, dayExpr string, dayArgs []any) (map[string]int, error) {
	where, args := activityWhere(f)
	var rows []struct {
		D *string `db:"d"`
		N int     `db:"n"`
	}
	q := `SELECT ` + dayExpr + ` AS d, COUNT(*) AS n FROM operator_actions WHERE 1 = 1` + where + ` GROUP BY d`
	if err := s.reader().SelectContext(ctx, &rows, q, append(append([]any{}, dayArgs...), args...)...); err != nil {
		return nil, err
	}
	days := map[string]int{}
	for _, r := range rows {
		if r.D != nil {
			days[*r.D] = r.N
		}
	}
	return days, nil
}

// ActivityPage is ListActivity and whether more rows exist past the page (it reads one more than the limit). The limit is at most ActivityMaxLimit and 50 when not given; the order is (time, id) newest
// first, and a cursor (BeforeAt with BeforeID) pages by that pair.
func (s *Store) ActivityPage(ctx context.Context, f ActivityFilter) ([]OperatorAction, bool, error) {
	where, args := activityWhere(f)
	q := `SELECT id, at, actor, action, item_kind, item_id, version, team, source, hint, surface, title, note, asker, ask, command, command_cut, goal_id, task_id FROM operator_actions WHERE 1 = 1` + where
	switch {
	case f.BeforeID > 0 && f.BeforeAt != "":
		q += ` AND (at < ? OR (at = ? AND id < ?))`
		args = append(args, f.BeforeAt, f.BeforeAt, f.BeforeID)
	case f.BeforeID > 0:
		q += ` AND id < ?`
		args = append(args, f.BeforeID)
	}
	if f.Limit <= 0 {
		f.Limit = 50
	}
	if f.Limit > ActivityMaxLimit {
		f.Limit = ActivityMaxLimit
	}
	q += ` ORDER BY at DESC, id DESC LIMIT ?`
	args = append(args, f.Limit+1)
	out := []OperatorAction{}
	if err := s.db.SelectContext(ctx, &out, q, args...); err != nil {
		return nil, false, err
	}
	more := len(out) > f.Limit
	if more {
		out = out[:f.Limit]
	}
	return out, more, nil
}

// TrimActivity removes rows older than ActivityMaxAge, then the oldest beyond ActivityMaxRows, and answers how many went (the caller logs the number: no content, so a gap is explained). Only the oldest
// rows can go, so the chain from the oldest kept row on is whole, and the head's anchor moves to that row (past the last row when all went): nothing else moves it.
func (s *Store) TrimActivity(ctx context.Context, now time.Time) (int, error) {
	s.activityMu.Lock()
	defer s.activityMu.Unlock()
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	cut := now.Add(-ActivityMaxAge).UTC().Format(activityTimeFormat)
	res, err := tx.ExecContext(ctx, `DELETE FROM operator_actions WHERE at < ? AND id <= COALESCE((SELECT MAX(id) FROM operator_actions WHERE at < ?), 0)`, cut, cut)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	res, err = tx.ExecContext(ctx, `DELETE FROM operator_actions WHERE id <= (SELECT id FROM operator_actions ORDER BY id DESC LIMIT 1 OFFSET ?)`, ActivityMaxRows)
	if err != nil {
		return 0, err
	}
	m, _ := res.RowsAffected()
	if n+m == 0 {
		return 0, nil
	}
	var first struct {
		ID       int64  `db:"id"`
		PrevHash string `db:"prev_hash"`
	}
	if err := tx.GetContext(ctx, &first, `SELECT id, prev_hash FROM operator_actions ORDER BY id LIMIT 1`); err == nil {
		_, err = tx.ExecContext(ctx, `UPDATE operator_actions_head SET first_id = ?, first_prev_hash = ? WHERE one = 1`, first.ID, first.PrevHash)
		if err != nil {
			return 0, err
		}
	} else if errors.Is(err, sql.ErrNoRows) {
		if _, err := tx.ExecContext(ctx, `UPDATE operator_actions_head SET first_id = last_id + 1, first_prev_hash = last_hash WHERE one = 1`); err != nil {
			return 0, err
		}
	} else {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return int(n + m), nil
}

// noteActivity writes the row of an action in its own transaction. A row that cannot be written is logged and the action stands: the record never blocks the Operator.
func (s *Store) noteActivity(ctx context.Context, tx *sqlx.Tx, now time.Time, action, kind, item, version, team string) {
	if action == "" {
		return
	}
	if err := s.recordInTx(ctx, tx, now, action, kind, item, version, team); err != nil {
		slog.Warn("[activity] row not recorded", "action", action, "error", err)
	}
}

// CountActivityBy is how many rows one actor has in the record.
func (s *Store) CountActivityBy(ctx context.Context, actor string) (int, error) {
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM operator_actions WHERE actor = ?`, actor)
	return n, err
}

// The surfaces an action can be taken in, as the page says (the Operator's Inbox versus an agent's chat or terminal, #12158). The page sends one of these words in a header on the person-only routes it calls; the server
// keeps it only if it is on this list, and anything else is nothing. It is what the page said, and is shown as that: it cannot carry anything but one of two words.
const (
	SurfaceInbox = "inbox"
	SurfaceChat  = "chat"
)

// ValidSurface is s when it is a surface, else "" (nothing).
func ValidSurface(s string) string {
	if s == SurfaceInbox || s == SurfaceChat {
		return s
	}
	return ""
}
