package board

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"regexp"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/sqlmarks"
)

// broadcastTagRE finds the tags that name everyone (@all and its spellings).
var broadcastTagRE = regexp.MustCompile(`(?i)(^|[^\p{L}\p{N}])@(all|notify-all|notify_all|notifyall)($|[^\p{L}\p{N}-])`)

// Asks (#7794, goal #21): a post that needs an answer from the members it @mentions, without being a task. `coral-board post --ask "@Name question"` marks the post as a question; it is
// open until each mentioned member has answered it. THE LINK, the simplest one that is reliable: a reply is a post of that member made after the question that either names it
// (`post --reply-to <message id>`, stored in board_replies) or @mentions the asker (the natural reply: "@Asker: yes, ..."). A reply that does neither is not seen as an answer, and the
// question stays open: that is the point of --reply-to. Everything here is read on demand from the two small tables and the board's messages: nothing is kept up to date by a job.

// ErrAskNobody refuses an ask that @mentions no member of the board (other than its asker): there is nobody to ask.
var ErrAskNobody = errors.New("an ask needs someone to ask: @mention at least one member of the board (not @all)")

// ErrReplyToUnknown refuses a reply_to that is no message of this board before the reply.
var ErrReplyToUnknown = errors.New("reply_to is not a message of this board")

// askMaxAge is how long a question counts as open for reminders and the health check: an older one is left alone (the people it was for have long since moved on).
const askMaxAge = 7 * 24 * time.Hour

// AskInfo is what a question message says about itself, filled where messages are read.
type AskInfo struct {
	OperatorDecision *OperatorDecision `json:"operator_decision,omitempty"`
	To               []string          `json:"to"`   // the members asked (subscriber ids)
	Open             []string          `json:"open"` // those who have not answered yet
	Answered         bool              `json:"answered"`
	// Round: the line the question was last reopened at (task #29726), absent while it never was. A typed answer sent with expected_round equal to it is for this round; a reopen moves it, so an answer written for an
	// earlier round is refused (409 stale_round) instead of landing in the new one.
	Round int64 `json:"round,omitempty"`
	// Closed: the ask was closed by hand (ask close, #11417) because it was answered elsewhere (in chat, in an artifact comment): nobody owes an answer, whoever has not replied. Who closed it and why.
	Closed     bool   `json:"closed,omitempty"`
	ClosedBy   string `json:"closed_by,omitempty"`
	ClosedNote string `json:"closed_note,omitempty"`
	// Withdrawn: the closing was the asker (or the board's orchestrator) taking the question back (ask withdraw, #13147): closed, nobody owes an answer, and it was NOT answered (task #25483:
	// the board's badge said Answered). Answered is false on a withdrawn question.
	Withdrawn bool `json:"withdrawn,omitempty"`
	// AnsweredVia: the answer is the reply to (or the closing of) this linked ask of the same question (post --same-as, #17738).
	AnsweredVia int64 `json:"answered_via,omitempty"`
	// Answer: the post that answered it, when one did (not a question closed by hand or by Coral): who and its first line (#25366).
	Answer *AskAnswer `json:"answer,omitempty"`
}

func (s *Store) ensureAsksSchema(ctx context.Context) error {
	for _, stmt := range []string{
		`CREATE TABLE IF NOT EXISTS board_asks (
			message_id INTEGER PRIMARY KEY,
			project    TEXT NOT NULL,
			asker      TEXT NOT NULL,
			asked      TEXT NOT NULL,
			created_at TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_asks_project ON board_asks(project, message_id)`,
		`CREATE TABLE IF NOT EXISTS board_replies (
			message_id INTEGER PRIMARY KEY,
			project    TEXT NOT NULL,
			reply_to   INTEGER NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_replies_to ON board_replies(project, reply_to)`,
		`CREATE TABLE IF NOT EXISTS board_ask_subjects (
			message_id INTEGER PRIMARY KEY,
			project    TEXT NOT NULL,
			goal_id    INTEGER NOT NULL DEFAULT 0,
			task_id    INTEGER NOT NULL DEFAULT 0,
			explicit   INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS board_ask_task_snapshots (
            message_id INTEGER PRIMARY KEY,
            project TEXT NOT NULL,
            task_id INTEGER NOT NULL,
            assignee TEXT NOT NULL
        )`,
		`CREATE TABLE IF NOT EXISTS board_opening_ask (
			project    TEXT PRIMARY KEY,
			message_id INTEGER NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS board_ask_closed (
			message_id INTEGER PRIMARY KEY,
			project    TEXT NOT NULL,
			closed_by  TEXT NOT NULL,
			note       TEXT NOT NULL,
			closed_at  TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS board_ask_reopened (
			message_id INTEGER PRIMARY KEY,
			project    TEXT NOT NULL,
			after_id   INTEGER NOT NULL,
			reopened_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS board_ask_buttons (
			id         INTEGER PRIMARY KEY AUTOINCREMENT,
			project    TEXT NOT NULL,
			message_id INTEGER NOT NULL,
			pos        INTEGER NOT NULL,
			label      TEXT NOT NULL,
			action     TEXT NOT NULL,
			arg        TEXT NOT NULL DEFAULT '',
			state      TEXT NOT NULL DEFAULT 'pending',
			created_at TEXT NOT NULL,
			used_at    TEXT NOT NULL DEFAULT '',
			reply_message_id INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_ask_buttons_msg ON board_ask_buttons(project, message_id)`,
		`CREATE TABLE IF NOT EXISTS board_ask_links (
			message_id INTEGER PRIMARY KEY,
			project    TEXT NOT NULL,
			root       INTEGER NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_ask_links_root ON board_ask_links(project, root)`,
	} {
		if _, err := s.db.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	if _, err := s.db.ExecContext(ctx, `ALTER TABLE board_ask_subjects ADD COLUMN explicit INTEGER NOT NULL DEFAULT 0`); err != nil && !strings.Contains(err.Error(), "duplicate column") {
		return err
	}
	return nil
}

// AskTargets are who a post would ask: every member other than the poster that the text explicitly @mentions, and the Operator when it @mentions them, a member of the board or not
// (the person is asked through Needs you, as a clash already is). @all names no one in particular and asks nobody.
func (s *Store) AskTargets(ctx context.Context, project, poster, content string) ([]string, error) {
	return s.askTargets(ctx, project, poster, content, false)
}

// AskTargetsAt is AskTargets counting only a real "@": a question with buttons asks the Operator alone, and a member written as "UI Reviewer:" or "Name —" in its text (which the board reads as a tag) is not asked (#12600).
func (s *Store) AskTargetsAt(ctx context.Context, project, poster, content string) ([]string, error) {
	return s.askTargets(ctx, project, poster, content, true)
}

func (s *Store) askTargets(ctx context.Context, project, poster, content string, atOnly bool) ([]string, error) {
	subs, err := s.ListSubscribers(ctx, project)
	if err != nil {
		return nil, err
	}
	content = broadcastTagRE.ReplaceAllString(content, " ") // @all is a tag every member answers to: it asks no one in particular
	names := s.numberedNames(ctx, s.reader(), project)      // a shorter member name is not read out of a longer one (#23859)
	var out []string
	for _, sub := range subs {
		if SameIdentity(sub.SubscriberID, poster) {
			continue
		}
		if containsTag(content, sub.SubscriberID, sub.JobTitle, atOnly, names) {
			out = append(out, sub.SubscriberID)
		}
	}
	if operatorTagRE.MatchString(content) && !SameIdentity(poster, OperatorName) && !hasIdentity(out, OperatorName) {
		out = append(out, OperatorName)
	}
	if len(out) == 0 {
		return nil, ErrAskNobody
	}
	return out, nil
}

var operatorTagRE = regexp.MustCompile(`(?i)(^|[^\p{L}\p{N}])@operator($|[^\p{L}\p{N}-])`)

// NotifiedBy is who a post reaches by its text (#11441): the members other than the poster it explicitly @mentions, "all" when it carries a broadcast tag (@all, @notify-all) and "Operator" when it @mentions the
// Operator. Empty when it names no one the board can tell: a mention of a name that is no member (an "@param" in the middle of a message passes the unknown-mention check) notifies nobody.
func (s *Store) NotifiedBy(ctx context.Context, project, poster, content string) []string {
	out := []string{}
	if names, err := s.AskTargets(ctx, project, poster, content); err == nil {
		out = append(out, names...)
	}
	if broadcastTagRE.MatchString(content) {
		out = append(out, "all")
	}
	if operatorTagRE.MatchString(content) && !SameIdentity(poster, OperatorName) && !hasIdentity(out, OperatorName) {
		out = append(out, OperatorName)
	}
	return out
}

// hasIdentity reports whether names holds who (SameIdentity).
func hasIdentity(names []string, who string) bool {
	for _, n := range names {
		if SameIdentity(n, who) {
			return true
		}
	}
	return false
}

// CheckReplyTo refuses a reply_to that is no message of the board (and no later than the reply can be: it must exist now).
func (s *Store) CheckReplyTo(ctx context.Context, project string, replyTo int64) error {
	var n int
	if err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM board_messages WHERE project = ? AND id = ?`, project, replyTo); err != nil {
		return err
	}
	if n == 0 {
		return ErrReplyToUnknown
	}
	return nil
}

// RecordAsk marks the posted message as a question to these members.
func (s *Store) RecordAsk(ctx context.Context, project string, msg *Message, asked []string) error {
	defer s.inboxChanged() // a new question shows in Needs you now (inbox_signature.go)
	b, _ := json.Marshal(asked)
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO board_asks (message_id, project, asker, asked, created_at) VALUES (?, ?, ?, ?, ?)`, msg.ID, project, msg.SubscriberID, string(b), msg.CreatedAt)
	return err
}

// AskSubject is the goal and the task a question is about (#12164): 0 for none.
type AskSubject struct {
	GoalID           int64
	TaskID           int64
	MayNoLongerApply string
	TaskInReview     bool // the linked task is waiting in review (#15078): the Inbox offers Approve and Request changes
}

// RecordAskSubject keeps the goal and the task a question (a message recorded with RecordAsk) is about. The caller has checked that both are of the board; nothing is kept for a message that is not a question of
// this board, nor for two zeros. explicit is true when the asker named the task or goal with --task/--goal; false when inferred from the asker's claimed task (#17338).
func (s *Store) RecordAskSubject(ctx context.Context, project string, messageID, goalID, taskID int64, explicit bool) error {
	defer s.inboxChanged()
	if goalID <= 0 && taskID <= 0 {
		return nil
	}
	expl := 0
	if explicit {
		expl = 1
	}
	return s.inTx(ctx, func(tx *sqlx.Tx) error {
		var err error
		if _, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO board_ask_subjects (message_id, project, goal_id, task_id, explicit)
	        SELECT message_id, project, ?, ?, ? FROM board_asks WHERE message_id = ? AND project = ?`, max(goalID, 0), max(taskID, 0), expl, messageID, project); err != nil {
			return err
		}
		// Only the explicitly linked task on this board, and only when the question exists.
		// Keep the first assignee snapshot for that link; a repeated recording must not erase a reassignment.
		if taskID > 0 {
			_, err = tx.ExecContext(ctx, `INSERT INTO board_ask_task_snapshots (message_id, project, task_id, assignee)
	            SELECT a.message_id, a.project, t.id, COALESCE(t.assigned_to,'') FROM board_ask_subjects a
	            JOIN board_tasks t ON t.board_id = a.project AND t.id = a.task_id
	            WHERE a.project = ? AND a.message_id = ? AND a.task_id = ?
	            ON CONFLICT(message_id) DO UPDATE SET task_id=excluded.task_id, assignee=excluded.assignee
	            WHERE board_ask_task_snapshots.project=excluded.project AND board_ask_task_snapshots.task_id<>excluded.task_id`, project, messageID, taskID)
			if err != nil {
				return err
			}
		}

		return nil
	})
}

// ClaimedTaskOf is the one task member has claimed and is working on (in progress) on the board, and the goal it belongs to (0 for none): the default subject of a question the member asks (#12164). ok is false when
// the member has no such task or more than one, so nothing is guessed.
func (s *Store) ClaimedTaskOf(ctx context.Context, project, member string) (taskID, goalID int64, ok bool, err error) {
	var rows []struct {
		ID     int64  `db:"id"`
		GoalID *int64 `db:"goal_id"`
	}
	if err = s.reader().SelectContext(ctx, &rows, `SELECT id, goal_id FROM board_tasks WHERE board_id = ? AND assigned_to = ? COLLATE NOCASE AND status = 'in_progress' LIMIT 2`, project, member); err != nil {
		return 0, 0, false, err
	}
	if len(rows) != 1 {
		return 0, 0, false, nil
	}
	if rows[0].GoalID != nil {
		goalID = *rows[0].GoalID
	}
	return rows[0].ID, goalID, true, nil
}

// AskSubjectsOf reads the subjects of the questions with these message ids on the board: a question that has none is not in the answer.
func (s *Store) AskSubjectsOf(ctx context.Context, project string, ids []int64) (map[int64]AskSubject, error) {
	out := map[int64]AskSubject{}
	if len(ids) == 0 {
		return out, nil
	}
	args := []any{project}
	in := ""
	for i, id := range ids {
		if i > 0 {
			in += ","
		}
		in += "?"
		args = append(args, id)
	}
	var rows []struct {
		MessageID        int64  `db:"message_id"`
		GoalID           int64  `db:"goal_id"`
		TaskID           int64  `db:"task_id"`
		MayNoLongerApply string `db:"may_no_longer_apply"`
		InReview         bool   `db:"in_review"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT a.message_id, a.goal_id, a.task_id,
        CASE WHEN t.status IN ('completed','skipped','cancelled') THEN 'task_completed'
        WHEN t.id IS NOT NULL AND snap.message_id IS NOT NULL AND LOWER(TRIM(snap.assignee))<>LOWER(TRIM(COALESCE(t.assigned_to,''))) THEN 'task_reassigned'
        ELSE '' END AS may_no_longer_apply,
        COALESCE(t.status = 'review_pending', 0) AS in_review
        FROM board_ask_subjects a
        LEFT JOIN board_tasks t ON t.board_id=a.project AND t.id=a.task_id
        LEFT JOIN board_ask_task_snapshots snap ON snap.project=a.project AND snap.message_id=a.message_id AND snap.task_id=a.task_id
        WHERE a.project = ? AND a.message_id IN (`+in+`)`, args...); err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.MessageID] = AskSubject{GoalID: r.GoalID, TaskID: r.TaskID, MayNoLongerApply: r.MayNoLongerApply, TaskInReview: r.InReview}
	}
	return out, nil
}

// RecordReply links the posted message as a reply to another.
func (s *Store) RecordReply(ctx context.Context, project string, msgID, replyTo int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO board_replies (message_id, project, reply_to) VALUES (?, ?, ?)`, msgID, project, replyTo)
	return err
}

// floor is the id after which a reply counts as an answer.
func (a askRow) floor() int64 {
	if a.Floor > a.MessageID {
		return a.Floor
	}
	return a.MessageID
}

type askRow struct {
	Floor     int64  `db:"-"` // replies count only from messages after this id: the question's own id, or the newest message when the Operator reopened it (ReopenAskAnswer)
	MessageID int64  `db:"message_id"`
	Asker     string `db:"asker"`
	Asked     string `db:"asked"`
	CreatedAt string `db:"created_at"`
}

// answeredBy reports whether member has answered the question: a post of theirs after it that is a reply to it (reply_to), or @mentions the asker (a post that replies to another message answers only that one: #12490). Neither read has a cap: the reply is one EXISTS
// query, and the mention reads the member's posts that contain the asker's name in pages until one really tags the asker, however many posts the member made before answering (#7845).
func (s *Store) answeredBy(ctx context.Context, project string, a askRow, member string, subs map[string]Subscriber) (bool, error) {
	id, err := s.answerOf(ctx, project, a, member, subs)
	return id > 0, err
}

// answerOf is the post that answers a for member (the first, by the same rule as answeredBy), or 0 when there is none: what the question's "answered by" line names (#25366).
func (s *Store) answerOf(ctx context.Context, project string, a askRow, member string, subs map[string]Subscriber) (int64, error) {
	var replied int64
	if err := s.reader().GetContext(ctx, &replied, `SELECT COALESCE(MIN(m.id), 0) FROM board_messages m JOIN board_replies r ON r.message_id = m.id
		WHERE m.project = ? AND m.id > ? AND `+askSenderSQL+` = ? AND COALESCE(m.is_system, 0) = 0 AND COALESCE(m.no_answer, 0) = 0 AND r.reply_to = ?`, project, a.floor(), member, a.MessageID); err != nil {
		return 0, err
	}
	if replied > 0 {
		return replied, nil
	}
	title := subs[strings.ToLower(a.Asker)].JobTitle
	last := a.floor()
	for {
		var posts []struct {
			ID      int64  `db:"id"`
			Content string `db:"content"`
		}
		// The substring narrows the posts to those that may tag the asker; the word-boundary test below decides.
		if err := s.reader().SelectContext(ctx, &posts, `SELECT id, content FROM board_messages
			WHERE project = ? AND id > ? AND subscriber_id = ? AND COALESCE(is_system, 0) = 0 AND COALESCE(no_answer, 0) = 0
			  AND (instr(lower(content), lower('@' || ?)) > 0 OR (? != '' AND instr(lower(content), lower('@' || ?)) > 0))
			  AND NOT EXISTS (SELECT 1 FROM board_replies r WHERE r.message_id = board_messages.id AND r.reply_to != ?)
			ORDER BY id LIMIT 200`, project, last, member, a.Asker, title, title, a.MessageID); err != nil {
			return 0, err
		}
		if len(posts) == 0 {
			return 0, nil // no post to read the names for (a question nobody has posted toward: the common case of a long backlog, task #25541)
		}
		names := s.numberedNames(ctx, s.reader(), project)
		for _, p := range posts {
			if containsExplicitTag(p.Content, a.Asker, title, names) {
				return p.ID, nil
			}
		}
		if len(posts) < 200 {
			return 0, nil
		}
		last = posts[len(posts)-1].ID
	}
}

func (s *Store) subscriberIndex(ctx context.Context, project string) (map[string]Subscriber, error) {
	subs, err := s.ListSubscribers(ctx, project)
	if err != nil {
		return nil, err
	}
	out := make(map[string]Subscriber, len(subs))
	for _, sub := range subs {
		out[strings.ToLower(sub.SubscriberID)] = sub
	}
	return out, nil
}

// fillAsks sets Ask and ReplyTo on the messages that are a question or a reply: one query for the page's ids, and per question the answers of the members asked.
func (s *Store) fillAsks(ctx context.Context, project string, msgs []Message) error {
	if len(msgs) == 0 {
		return nil
	}
	defer s.fillOperatorDecisions(ctx, project, msgs)
	for i := range msgs { // how to answer a message from another board (#9054): from the message's own envelope, no query
		msgs[i].ReplyWith = CrossReplyLine(msgs[i].External, msgs[i].ID)
	}
	ids := make([]any, 0, len(msgs)+1)
	ids = append(ids, project)
	for _, m := range msgs {
		ids = append(ids, m.ID)
	}
	in := sqlmarks.Marks(len(msgs))
	var asks []askRow
	if err := s.reader().SelectContext(ctx, &asks, `SELECT message_id, asker, asked, created_at FROM board_asks WHERE project = ? AND message_id IN (`+in+`)`, ids...); err != nil {
		return err
	}
	var replies []struct {
		MessageID int64 `db:"message_id"`
		ReplyTo   int64 `db:"reply_to"`
	}
	if err := s.reader().SelectContext(ctx, &replies, `SELECT message_id, reply_to FROM board_replies WHERE project = ? AND message_id IN (`+in+`)`, ids...); err != nil {
		return err
	}
	if len(asks) == 0 && len(replies) == 0 {
		return nil
	}
	askBy := map[int64]askRow{}
	for _, a := range asks {
		askBy[a.MessageID] = a
	}
	replyBy := map[int64]int64{}
	for _, r := range replies {
		replyBy[r.MessageID] = r.ReplyTo
	}
	var subs map[string]Subscriber
	for i := range msgs {
		if to, ok := replyBy[msgs[i].ID]; ok {
			t := to
			msgs[i].ReplyTo = &t
		}
		a, ok := askBy[msgs[i].ID]
		if !ok {
			continue
		}
		if subs == nil {
			var err error
			if subs, err = s.subscriberIndex(ctx, project); err != nil {
				return err
			}
		}
		info, err := s.askInfo(ctx, project, a, subs)
		if err != nil {
			return err
		}
		msgs[i].Ask = info
	}
	return nil
}

// askInfo is a question's state: its own, and for a linked one (#17738) answered or closed when any ask of its group is.
func (s *Store) askInfo(ctx context.Context, project string, a askRow, subs map[string]Subscriber) (*AskInfo, error) {
	info, err := s.ownAskInfo(ctx, project, a, subs)
	if err != nil || info.Answered || info.Closed {
		return info, err
	}
	group, err := s.AskGroupOf(ctx, project, a.MessageID)
	if err != nil || len(group) == 0 {
		return info, err
	}
	ids := make([]int64, len(group))
	for i, g := range group {
		ids[i] = g.ID
	}
	q, args, err := sqlx.In(`SELECT message_id, asker, asked, created_at FROM board_asks WHERE project = ? AND message_id IN (?) ORDER BY message_id`, project, ids) // one read for the group, not one per member
	if err != nil {
		return info, err
	}
	var rows []askRow
	if err := s.reader().SelectContext(ctx, &rows, s.reader().Rebind(q), args...); err != nil {
		return info, err
	}
	for _, row := range rows {
		g := LinkedAsk{ID: row.MessageID}
		other, err := s.ownAskInfo(ctx, project, row, subs)
		if err != nil {
			return nil, err
		}
		if other.Answered || other.Closed {
			info.Answered, info.Open, info.AnsweredVia = other.Answered, []string{}, g.ID
			info.Closed, info.ClosedBy, info.ClosedNote, info.Withdrawn = other.Closed, other.ClosedBy, other.ClosedNote, other.Withdrawn
			return info, nil
		}
	}
	return info, nil
}

func (s *Store) ownAskInfo(ctx context.Context, project string, a askRow, subs map[string]Subscriber) (*AskInfo, error) {
	return s.ownAskInfoPre(ctx, project, a, subs, nil)
}

// ownAskInfoPre is ownAskInfo with what a list of questions read for all of them at once (pre, nil for none): the answer is the same, without one read per question for each of them (task #25541).
func (s *Store) ownAskInfoPre(ctx context.Context, project string, a askRow, subs map[string]Subscriber, pre *askPrefetch) (*AskInfo, error) {
	var to []string
	_ = json.Unmarshal([]byte(a.Asked), &to)
	info := &AskInfo{To: to, Open: []string{}}
	var closed struct {
		By   string `db:"closed_by"`
		Note string `db:"note"`
	}
	if pre != nil {
		if c, ok := pre.closed[a.MessageID]; ok {
			info.Closed, info.ClosedBy, info.ClosedNote = true, c.By, c.Note
			info.Withdrawn = IsWithdrawnNote(c.By, c.Note)
			info.Answered = !info.Withdrawn // a question taken back was not answered (task #25483)
			return info, nil
		}
		if after, ok := pre.reopened[a.MessageID]; ok {
			a.Floor = after
		}
	} else {
		if err := s.reader().GetContext(ctx, &closed, `SELECT closed_by, note FROM board_ask_closed WHERE project = ? AND message_id = ?`, project, a.MessageID); err == nil {
			info.Closed, info.ClosedBy, info.ClosedNote = true, closed.By, closed.Note
			info.Withdrawn = IsWithdrawnNote(closed.By, closed.Note)
			info.Answered = !info.Withdrawn // a question taken back was not answered (task #25483)
			return info, nil
		}
		var after int64
		if err := s.reader().GetContext(ctx, &after, `SELECT after_id FROM board_ask_reopened WHERE project = ? AND message_id = ?`, project, a.MessageID); err == nil {
			a.Floor = after // the Operator reopened it: what was answered before then does not count
		}
	}
	var last int64
	for _, m := range to {
		var id int64
		var err error
		if pre != nil {
			id, err = s.answerOfPre(ctx, project, a, m, subs, pre)
		} else {
			id, err = s.answerOf(ctx, project, a, m, subs)
		}
		if err != nil {
			return nil, err
		}
		if id == 0 {
			info.Open = append(info.Open, m)
		} else if id > last {
			last = id
		}
	}
	info.Round = a.Floor
	if len(info.Open) > 0 && a.Floor == 0 { // an ask the Operator reopened stays open
		var reason string
		var err error
		if pre != nil {
			reason = pre.taskClosure[a.MessageID]
		} else {
			reason, err = s.askClosedBy(ctx, project, a)
		}
		if err != nil {
			return nil, err
		}
		if reason != "" { // nobody owes an answer any more (#16617): the Inbox no longer lists it and the reminders skip it
			info.Open, info.Closed, info.ClosedBy, info.ClosedNote = []string{}, true, "Coral", reason
		}
	}
	info.Answered = len(info.Open) == 0
	// OpenAsksOf only needs the open recipients, never the answer preview.
	if pre == nil && info.Answered && !info.Closed && last > 0 {
		info.Answer = s.askAnswer(ctx, project, last)
	}
	return info, nil
}

// AskAnswer is the post that answered a question (the latest, when it asked several members): who wrote it, the opaque key of the person when one did (never a name), and its first line, so the question can
// say "answered by <byline>: <line>" without the dashboard working out which post answered it (#25366).
type AskAnswer struct {
	MessageID int64  `json:"message_id"`
	From      string `json:"from"`
	Person    string `json:"person,omitempty"`
	Text      string `json:"text,omitempty"`
}

// askAnswerTextMax: the first line of the answer is kept to this many characters.
const askAnswerTextMax = 160

func (s *Store) askAnswer(ctx context.Context, project string, id int64) *AskAnswer {
	var m Message
	if err := s.reader().GetContext(ctx, &m, `SELECT id, project, subscriber_id, content, origin, hub_user, via_link, via_hub_user FROM board_messages WHERE project = ? AND id = ?`, project, id); err != nil {
		return nil // the answer still counts; the line just does not name it
	}
	return &AskAnswer{MessageID: m.ID, From: m.SubscriberID, Person: s.personOf(ctx, &m), Text: firstLine(m.Content, askAnswerTextMax)}
}

// firstLine is text's first non-empty line, cut to max characters with an ellipsis.
func firstLine(text string, max int) string {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if r := []rune(line); len(r) > max {
			return strings.TrimSpace(string(r[:max])) + "…"
		}
		return line
	}
	return ""
}

const askPostedAgain = "The asker posted on this task again."

const askTaskCompleted = "The task was completed after this was asked."

// askClosedBy says (in words) why an unanswered question posted on a task (post --ask --task N) no longer needs an answer, or "" when it does: the task was completed after the question (its review is decided), or the
// asker posted on the same task again after it (the later post says what is now true, so the old question is stale). A question on no task is closed only by an answer (#16617).
func (s *Store) askClosedBy(ctx context.Context, project string, a askRow) (string, error) {
	var taskID sql.NullInt64
	if err := s.reader().GetContext(ctx, &taskID, `SELECT task_id FROM board_messages WHERE project = ? AND id = ?`, project, a.MessageID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", nil
		}
		return "", err
	}
	if !taskID.Valid {
		return "", nil
	}
	var again bool
	if err := s.reader().GetContext(ctx, &again, `SELECT EXISTS(SELECT 1 FROM board_messages WHERE project = ? AND task_id = ? AND subscriber_id = ? AND id > ? AND COALESCE(is_system, 0) = 0)`, project, taskID.Int64, a.Asker, a.MessageID); err != nil {
		return "", err
	}
	if again {
		return askPostedAgain, nil
	}
	var decided bool
	if err := s.reader().GetContext(ctx, &decided, `SELECT EXISTS(SELECT 1 FROM board_tasks WHERE board_id = ? AND id = ? AND completed_at IS NOT NULL AND completed_at > ?)`, project, taskID.Int64, a.CreatedAt); err != nil {
		return "", err
	}
	if decided {
		return askTaskCompleted, nil
	}
	return "", nil
}

// AskUpdate is a question the reader already holds, with its state now: a new post may have answered it (#8200).
type AskUpdate struct {
	ID  int64    `json:"id"`
	Ask *AskInfo `json:"ask"`
}

// askUpdateScan is how many of the board's newest questions older than the page are checked for an answer in it.
const askUpdateScan = 200

// AskUpdates are the questions older than afterID (the newest message the reader already holds) that a post in msgs could have answered: those
// that ask one of the posters of msgs, with their state as of now (the same rule as a question's own ask field: who still owes an answer). The
// reader replaces the ask of those messages with it, so it never works out "answered" itself. A question that asks none of the posters is not
// listed; one listed may be unchanged. Questions that are in msgs carry their state already.
func (s *Store) AskUpdates(ctx context.Context, project string, afterID int64, msgs []Message) ([]AskUpdate, error) {
	if len(msgs) == 0 || afterID <= 0 {
		return nil, nil
	}
	posters := map[string]bool{}
	for _, m := range msgs {
		posters[strings.ToLower(m.SubscriberID)] = true
	}
	var asks []askRow
	if err := s.reader().SelectContext(ctx, &asks, `SELECT message_id, asker, asked, created_at FROM board_asks WHERE project = ? AND message_id <= ? ORDER BY message_id DESC LIMIT ?`, project, afterID, askUpdateScan); err != nil {
		return nil, err
	}
	var subs map[string]Subscriber
	var out []AskUpdate
	for i := len(asks) - 1; i >= 0; i-- { // oldest first
		a := asks[i]
		var to []string
		_ = json.Unmarshal([]byte(a.Asked), &to)
		hit := false
		for _, m := range to {
			if posters[strings.ToLower(m)] {
				hit = true
				break
			}
		}
		if !hit {
			continue
		}
		if subs == nil {
			var err error
			if subs, err = s.subscriberIndex(ctx, project); err != nil {
				return nil, err
			}
		}
		info, err := s.askInfo(ctx, project, a, subs)
		if err != nil {
			return nil, err
		}
		out = append(out, AskUpdate{ID: a.MessageID, Ask: info})
	}
	return out, nil
}

// OpenAsk is one member who has not answered a question.
type OpenAsk struct {
	MessageID int64
	Asker     string
	Member    string
	Content   string
	At        time.Time
}

// OpenAsks are the unanswered questions of the board asked less than askMaxAge ago, one row per member still owing, oldest first. A member who has left the board is not asked.
func (s *Store) OpenAsks(ctx context.Context, project string, now time.Time) ([]OpenAsk, error) {
	s.sweepAuth(ctx, project, now) // an expired authorization request leaves Needs you with its card (#30498)
	var asks []askRow
	if err := s.reader().SelectContext(ctx, &asks, `SELECT message_id, asker, asked, created_at FROM board_asks WHERE project = ? AND created_at > ? ORDER BY message_id`, project, now.Add(-askMaxAge).UTC().Format(timefmt.Layout)); err != nil {
		return nil, err
	}
	if len(asks) == 0 {
		return nil, nil
	}
	subs, err := s.subscriberIndex(ctx, project)
	if err != nil {
		return nil, err
	}
	var out []OpenAsk
	for _, a := range asks {
		info, err := s.askInfo(ctx, project, a, subs)
		if err != nil {
			return nil, err
		}
		var content string
		_ = s.reader().GetContext(ctx, &content, `SELECT content FROM board_messages WHERE project = ? AND id = ?`, project, a.MessageID)
		at, _ := time.Parse(time.RFC3339, a.CreatedAt)
		for _, m := range info.Open {
			if _, member := subs[strings.ToLower(m)]; !member {
				continue
			}
			out = append(out, OpenAsk{MessageID: a.MessageID, Asker: a.Asker, Member: m, Content: content, At: at})
		}
	}
	return out, nil
}

// withAsks fills the asks of msgs after a read, passing the read's own error through.
func (s *Store) withAsks(ctx context.Context, project string, msgs []Message, err error) ([]Message, error) {
	if err != nil {
		return msgs, err
	}
	if ferr := s.fillAsks(ctx, project, msgs); ferr != nil {
		return nil, fmt.Errorf("asks: %w", ferr)
	}
	s.fillPersons(ctx, msgs)
	return msgs, nil
}

// OpenAsksOf are the unanswered questions of the board asked less than askMaxAge ago that are still owed by member (oldest first), whether or not that member is subscribed to the board: the
// Operator reads the board without being a member of it until their first post (#11417), and a question to them must show all the same. Each row is one question: Member is the one named.
func (s *Store) OpenAsksOf(ctx context.Context, project, member string, now time.Time) ([]OpenAsk, error) {
	s.sweepAuth(ctx, project, now)
	var asks []askRow
	if err := s.reader().SelectContext(ctx, &asks, `SELECT message_id, asker, asked, created_at FROM board_asks WHERE project = ? AND created_at > ? ORDER BY message_id`, project, now.Add(-askMaxAge).UTC().Format(timefmt.Layout)); err != nil {
		return nil, err
	}
	if len(asks) == 0 {
		return nil, nil
	}
	subs, err := s.subscriberIndex(ctx, project)
	if err != nil {
		return nil, err
	}
	var out []OpenAsk
	var named []askRow // the questions that name member: the only ones read further
	for _, a := range asks {
		var to []string
		_ = json.Unmarshal([]byte(a.Asked), &to)
		for _, m := range to {
			if strings.EqualFold(m, member) {
				named = append(named, a)
				break
			}
		}
	}
	if len(named) == 0 {
		return nil, nil
	}
	all, roots, err := s.withAskGroups(ctx, project, named)
	if err != nil {
		return nil, err
	}
	pre, err := s.prefetchAsks(ctx, project, all)
	if err != nil {
		return nil, err
	}
	infos := make(map[int64]*AskInfo, len(all))
	resolved := map[int64]bool{}
	for _, a := range all {
		info, err := s.ownAskInfoPre(ctx, project, a, subs, pre)
		if err != nil {
			return nil, err
		}
		infos[a.MessageID] = info
		if info.Answered || info.Closed {
			resolved[a.MessageID] = true
			if root, ok := roots[a.MessageID]; ok {
				resolved[root] = true
			}
		}
	}
	for _, a := range named {
		root, ok := roots[a.MessageID]
		if !ok {
			root = a.MessageID
		}
		if resolved[root] {
			continue
		}
		info := infos[a.MessageID]
		for _, m := range info.Open {
			if !strings.EqualFold(m, member) {
				continue
			}
			content := pre.content[a.MessageID]
			at, _ := time.Parse(time.RFC3339, a.CreatedAt)
			out = append(out, OpenAsk{MessageID: a.MessageID, Asker: a.Asker, Member: m, Content: content, At: at})
		}
	}
	return out, nil
}

// ErrAskUnknown: no question of the board has that message id.
var ErrAskUnknown = errors.New("no question of this board has that message id")

// WithdrawnNote is the close note of a withdrawn question (ask withdraw, #13147): who took it back, and why when they said. The server writes it from the verified caller, never from the body.
func WithdrawnNote(by, reason string) string {
	note := "withdrawn by " + by
	if reason != "" {
		note += ": " + reason
	}
	return note
}

// IsWithdrawnNote is whether a closing (by, note) is a withdraw: the note WithdrawnNote wrote for that same closer. Closings written before task #25483 carry the same note, so they read as withdrawn too.
func IsWithdrawnNote(by, note string) bool {
	head := "withdrawn by " + by
	return by != "" && (note == head || strings.HasPrefix(note, head+": "))
}

// MaxAskCloseNote is the most of a close note kept.
const MaxAskCloseNote = 300

// AskAsker is who asked the question message id of the board; ErrAskUnknown when there is none.
func (s *Store) AskAsker(ctx context.Context, project string, messageID int64) (string, error) {
	var asker string
	if err := s.reader().GetContext(ctx, &asker, `SELECT asker FROM board_asks WHERE project = ? AND message_id = ?`, project, messageID); err != nil {
		return "", ErrAskUnknown
	}
	return asker, nil
}

// CloseAsk closes a question by hand: it was answered somewhere the board did not see (chat, an artifact comment), and only the Operator's own reply on the board used to close one, so it stayed open and the
// health check repeated it (#11417). Nobody owes an answer afterwards. Closing a closed question again keeps the first closing. The caller has decided who may close it.
func (s *Store) CloseAsk(ctx context.Context, project string, messageID int64, by, note string) error {
	if _, err := s.AskAsker(ctx, project, messageID); err != nil {
		return err
	}
	note = strings.TrimSpace(note)
	if r := []rune(note); len(r) > MaxAskCloseNote {
		note = string(r[:MaxAskCloseNote])
	}
	_, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO board_ask_closed (message_id, project, closed_by, note, closed_at) VALUES (?, ?, ?, ?, ?)`, messageID, project, by, note, nowUTC())
	if err == nil && by != AuthCloser { // closing the question of an authorization request ends the request (#30181)
		_, err = s.WithdrawAuthRequestsOfAsk(ctx, project, messageID)
	}
	return err
}

// CloseAsksOfFinishedTasks closes every open question whose task has finished (completed, skipped or cancelled), for all teams at once: it leaves Needs you instead of waiting there with "May no longer apply" (#18714).
// It returns how many it closed. The closing is the same row CloseAsk writes, by Coral and with a fixed note, so Undo and the history read it as they read the Operator's own.
func (s *Store) CloseAsksOfFinishedTasks(ctx context.Context) (int64, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO board_ask_closed (message_id, project, closed_by, note, closed_at)
		SELECT a.message_id, a.project, 'Coral', 'Its task finished', ? FROM board_ask_subjects a
		JOIN board_tasks t ON t.board_id = a.project AND t.id = a.task_id
		WHERE a.task_id > 0 AND t.status IN ('completed','skipped','cancelled')
		AND a.message_id NOT IN (SELECT message_id FROM board_ask_closed)`, nowUTC())
	if err != nil {
		return 0, err
	}
	s.withdrawAuthOfClosedAsks(ctx)
	return res.RowsAffected()
}

// ReopenAsk undoes CloseAsk (#11552): the Operator's Ignore of a question has an Undo. It reports whether a closing was removed; an open question is left as it is. It does not touch an answer: a question the
// Operator replied to stays answered.
func (s *Store) ReopenAsk(ctx context.Context, project string, messageID int64) (bool, error) {
	if _, err := s.AskAsker(ctx, project, messageID); err != nil {
		return false, err
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM board_ask_closed WHERE project = ? AND message_id = ?`, project, messageID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// ReopenAskAnswer puts an ANSWERED question back to unanswered (#15792, the Activity thread's Reopen question): the replies already on the board stay (the thread is kept), but only a reply made after this
// counts as an answer, so the question is open again, in the Operator's Needs you. An ignored question is opened by ReopenAsk; this does both. Reopening twice moves the line to now.
func (s *Store) ReopenAskAnswer(ctx context.Context, project string, messageID int64) error {
	if _, err := s.AskAsker(ctx, project, messageID); err != nil {
		return err
	}
	var newest int64
	if err := s.db.GetContext(ctx, &newest, `SELECT COALESCE(MAX(id), 0) FROM board_messages WHERE project = ?`, project); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO board_ask_reopened (message_id, project, after_id, reopened_at) VALUES (?, ?, ?, ?)`, messageID, project, newest, nowUTC())
	return err
}

// OpenDuplicateAsk is the id of an earlier question of asker's on the board with exactly this text that nobody has answered or closed yet, 0 for none (#16135). An agent that ran
// post --ask again (its output was cut, so it thought the post failed) put the Operator's Needs you twice with one question; the route answers with the first one instead. Only a
// question young enough to still count as open (askMaxAge) is looked at, and the text must match whole.
func (s *Store) OpenDuplicateAsk(ctx context.Context, project, asker, content string, now time.Time) (int64, error) {
	var asks []askRow
	if err := s.reader().SelectContext(ctx, &asks, `SELECT a.message_id, a.asker, a.asked, a.created_at FROM board_asks a JOIN board_messages m ON m.project = a.project AND m.id = a.message_id
        WHERE a.project = ? AND a.created_at > ? AND lower(a.asker) = lower(?) AND m.content = ? ORDER BY a.message_id DESC`,
		project, now.Add(-askMaxAge).UTC().Format(timefmt.Layout), asker, content); err != nil {
		return 0, err
	}
	if len(asks) == 0 {
		return 0, nil
	}
	subs, err := s.subscriberIndex(ctx, project)
	if err != nil {
		return 0, err
	}
	for _, a := range asks {
		info, err := s.askInfo(ctx, project, a, subs)
		if err != nil {
			return 0, err
		}
		if !info.Answered && !info.Closed {
			return a.MessageID, nil
		}
	}
	return 0, nil
}

// CloseOvertakenAsks closes every open ask linked to the given task or goal (#17338):
// when a task completes or a goal is created, the questions about it are overtaken by events.
func (s *Store) CloseOvertakenAsks(ctx context.Context, project string, taskID, goalID int64, note string) (int, error) {
	if taskID == 0 && goalID == 0 {
		return 0, nil
	}
	var cond string
	var args []any
	if taskID > 0 && goalID > 0 {
		cond = "(task_id = ? OR goal_id = ?)"
		args = append(args, taskID, goalID)
	} else if taskID > 0 {
		cond = "task_id = ?"
		args = append(args, taskID)
	} else {
		cond = "goal_id = ?"
		args = append(args, goalID)
	}
	args = append(args, project)
	var ids []int64
	if err := s.reader().SelectContext(ctx, &ids,
		`SELECT a.message_id FROM board_ask_subjects a
		 WHERE a.`+cond+` AND a.project = ? AND a.explicit = 1
		 AND a.message_id NOT IN (SELECT message_id FROM board_ask_closed WHERE project = a.project)`,
		args...); err != nil {
		return 0, err
	}
	n := 0
	for _, id := range ids {
		if err := s.CloseAsk(ctx, project, id, "system", note); err == nil {
			n++
		}
	}
	return n, nil
}

// MarkOpeningAsk marks the posted question as the board's opening question (#19170): the first question the board has, put to the Operator while the board has no goal ("What should the team build?"). It reports
// whether it marked it. Only the board's Orchestrator asks it (an agent's first question, "Dark mode or light?", is not the opening one), and any other question is never marked, so closing the opening one can
// never close another (#19196).
func (s *Store) MarkOpeningAsk(ctx context.Context, project string, messageID int64, asker string, asked []string) (bool, error) {
	if orch, err := s.TeamOrchestrator(ctx, project); err != nil || strings.TrimSpace(orch) == "" || !SameIdentity(orch, asker) {
		return false, nil
	}
	toOperator := false
	for _, a := range asked {
		if IsOperatorName(a) {
			toOperator = true
		}
	}
	if !toOperator {
		return false, nil
	}
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO board_opening_ask (project, message_id)
		SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM board_asks WHERE project = ? AND message_id < ?)
		  AND NOT EXISTS (SELECT 1 FROM board_goals WHERE board_id = ?)`, project, messageID, project, messageID, project)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// CloseOpeningAsk closes the board's marked opening question, with a note naming the goal, when goal is the first the board has (#19170): creating it is the Operator's answer. It reports whether it closed one. A
// board's second goal, a question that was not marked and one already closed are left as they are.
func (s *Store) CloseOpeningAsk(ctx context.Context, project string, goal *Goal) (bool, error) {
	if goal == nil {
		return false, nil
	}
	var goals int
	if err := s.reader().GetContext(ctx, &goals, `SELECT COUNT(*) FROM board_goals WHERE board_id = ?`, project); err != nil {
		return false, err
	}
	if goals != 1 {
		return false, nil
	}
	var id int64
	if err := s.reader().GetContext(ctx, &id, `SELECT o.message_id FROM board_opening_ask o WHERE o.project = ?
		AND o.message_id NOT IN (SELECT message_id FROM board_ask_closed WHERE project = o.project)`, project); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	if err := s.CloseAsk(ctx, project, id, "system", fmt.Sprintf("The team's first goal was created by %s: goal #%d, %s", goal.CreatedBy, goal.ID, goal.Title)); err != nil {
		return false, err
	}
	return true, nil
}

// withAskGroups includes the other asks that can resolve one of the named
// questions, even older ones or ones addressed to a different member.
// As in AskGroupOf, a group consists of its root and the ids pointing at it.
func (s *Store) withAskGroups(ctx context.Context, project string, named []askRow) ([]askRow, map[int64]int64, error) {
	var links []struct {
		ID   int64 `db:"message_id"`
		Root int64 `db:"root"`
	}
	if err := s.reader().SelectContext(ctx, &links, `SELECT message_id, root FROM board_ask_links WHERE project = ?`, project); err != nil {
		return nil, nil, err
	}
	roots := make(map[int64]int64, len(links))
	for _, l := range links {
		roots[l.ID] = l.Root
	}
	if len(links) == 0 {
		return named, roots, nil
	}
	want := map[int64]bool{}
	for _, a := range named {
		root, ok := roots[a.MessageID]
		if !ok {
			root = a.MessageID
		}
		want[root] = true
	}
	extra := map[int64]bool{}
	for _, l := range links {
		if want[l.Root] {
			extra[l.ID] = true
			extra[l.Root] = true
		}
	}
	for _, a := range named {
		delete(extra, a.MessageID)
	}
	var ids []int64
	for id := range extra {
		ids = append(ids, id)
	}
	all := named
	for lo := 0; lo < len(ids); lo += askPrefetchChunk {
		var rows []askRow
		if err := s.inSelect(ctx, &rows, `SELECT message_id, asker, asked, created_at FROM board_asks WHERE project = ? AND message_id IN (?)`, project, ids[lo:min(lo+askPrefetchChunk, len(ids))]); err != nil {
			return nil, nil, err
		}
		all = append(all, rows...)
	}
	return all, roots, nil
}

// askPrefetch holds the board-scoped reads for OpenAsksOf.
type askPrefetch struct {
	closed      map[int64]struct{ By, Note string }
	reopened    map[int64]int64
	taskClosure map[int64]string
	content     map[int64]string
	replies     map[int64][]askReply    // by the question: the posts that reply to it
	posts       map[string]*memberPosts // by member, read when first needed: their posts that could tag an asker
	names       map[string]bool         // the project's numbered names, read when first needed
	namesOK     bool
	minFloor    int64 // the lowest id any question's replies count from
}

type askReply struct {
	By string
	ID int64
}

type memberPosts struct {
	posts   []memberPost
	replyTo map[int64][]int64 // by post: what it replies to
}

type memberPost struct {
	ID      int64
	Content string
	Lower   string // content in ASCII lower case: what SQLite's lower() makes of it
}

const askPrefetchChunk = 500 // ids to a read, well inside SQLite's limit on parameters

func (s *Store) prefetchAsks(ctx context.Context, project string, asks []askRow) (*askPrefetch, error) {
	pre := &askPrefetch{replies: map[int64][]askReply{}, posts: map[string]*memberPosts{}, closed: map[int64]struct{ By, Note string }{}, reopened: map[int64]int64{}, taskClosure: map[int64]string{}, content: map[int64]string{}}
	ids := make([]int64, 0, len(asks))
	for _, a := range asks {
		ids = append(ids, a.MessageID)
		if pre.minFloor == 0 || a.floor() < pre.minFloor {
			pre.minFloor = a.floor()
		}
	}
	for lo := 0; lo < len(ids); lo += askPrefetchChunk {
		chunk := ids[lo:min(lo+askPrefetchChunk, len(ids))]
		var closed []struct {
			ID   int64  `db:"message_id"`
			By   string `db:"closed_by"`
			Note string `db:"note"`
		}
		if err := s.inSelect(ctx, &closed, `SELECT message_id, closed_by, note FROM board_ask_closed WHERE project = ? AND message_id IN (?)`, project, chunk); err != nil {
			return nil, err
		}
		for _, c := range closed {
			pre.closed[c.ID] = struct{ By, Note string }{c.By, c.Note}
		}
		var reopened []struct {
			ID    int64 `db:"message_id"`
			After int64 `db:"after_id"`
		}
		if err := s.inSelect(ctx, &reopened, `SELECT message_id, after_id FROM board_ask_reopened WHERE project = ? AND message_id IN (?)`, project, chunk); err != nil {
			return nil, err
		}
		for _, r := range reopened {
			pre.reopened[r.ID] = r.After
		}
		// Match askClosedBy while reading the message. The later-post test
		// uses the (project, task_id, id) index and takes precedence.
		var msgs []struct {
			ID      int64  `db:"id"`
			Content string `db:"content"`
			Again   bool   `db:"again"`
			Decided bool   `db:"decided"`
		}
		if err := s.inSelect(ctx, &msgs, `SELECT m.id, m.content,
			m.task_id IS NOT NULL AND EXISTS (SELECT 1 FROM board_messages x
				WHERE x.project=m.project AND x.task_id=m.task_id AND x.subscriber_id=a.asker
				AND x.id>m.id AND COALESCE(x.is_system,0)=0) AS again,
			EXISTS (SELECT 1 FROM board_tasks t WHERE t.board_id=m.project AND t.id=m.task_id
				AND t.completed_at>a.created_at) AS decided
			FROM board_messages m JOIN board_asks a ON a.project=m.project AND a.message_id=m.id
			WHERE m.project = ? AND m.id IN (?)`, project, chunk); err != nil {
			return nil, err
		}
		for _, m := range msgs {
			pre.content[m.ID] = m.Content
			if m.Again {
				pre.taskClosure[m.ID] = askPostedAgain
			} else if m.Decided {
				pre.taskClosure[m.ID] = askTaskCompleted
			}
		}
		var reps []struct {
			To int64  `db:"reply_to"`
			By string `db:"subscriber_id"`
			ID int64  `db:"id"`
		}
		repsQ, repsArgs, err := sqlx.In(askRepliesSQL, project, project, chunk)
		if err != nil {
			return nil, err
		}
		if err := s.reader().SelectContext(ctx, &reps, s.reader().Rebind(repsQ), repsArgs...); err != nil {
			return nil, err
		}
		for _, r := range reps {
			pre.replies[r.To] = append(pre.replies[r.To], askReply{By: r.By, ID: r.ID})
		}
	}
	return pre, nil
}

// askRepliesSQL reads the replies to a chunk of questions. r.project = ? matters: without it the planner, told by sqlite_stat1 that a board has a few hundred messages, scans every message of a big board once the list holds 10 or more ids (about 95 ms on a 300k-message board, 1.5 ms with it; task #26722).
const askRepliesSQL = `SELECT r.reply_to AS reply_to, ` + askSenderSQL + ` AS subscriber_id, m.id AS id FROM board_messages m JOIN board_replies r ON r.message_id = m.id
			WHERE m.project = ? AND r.project = ? AND r.reply_to IN (?) AND COALESCE(m.is_system, 0) = 0 AND COALESCE(m.no_answer, 0) = 0`

// inSelect runs a read with one IN (?) list.
func (s *Store) inSelect(ctx context.Context, dest any, query, project string, ids []int64) error {
	q, args, err := sqlx.In(query, project, ids)
	if err != nil {
		return err
	}
	return s.reader().SelectContext(ctx, dest, s.reader().Rebind(q), args...)
}

func sqlLower(s string) string {
	for i := 0; i < len(s); i++ {
		if c := s[i]; c >= 'A' && c <= 'Z' {
			b := []byte(s)
			for j := i; j < len(b); j++ {
				if b[j] >= 'A' && b[j] <= 'Z' {
					b[j] += 'a' - 'A'
				}
			}
			return string(b)
		}
	}
	return s
}

// postsOf are the posts of member that could tag an asker (they hold an "@"), after the lowest id any question counts from, with what each replies to; read once for the list.
func (s *Store) postsOf(ctx context.Context, project, member string, pre *askPrefetch) (*memberPosts, error) {
	if mp, ok := pre.posts[member]; ok {
		return mp, nil
	}
	mp := &memberPosts{replyTo: map[int64][]int64{}}
	var rows []struct {
		ID      int64  `db:"id"`
		Content string `db:"content"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT id, content FROM board_messages
		WHERE project = ? AND id > ? AND subscriber_id = ? AND COALESCE(is_system, 0) = 0 AND COALESCE(no_answer, 0) = 0 AND instr(content, '@') > 0 ORDER BY id`, project, pre.minFloor, member); err != nil {
		return nil, err
	}
	ids := make([]int64, 0, len(rows))
	for _, r := range rows {
		mp.posts = append(mp.posts, memberPost{ID: r.ID, Content: r.Content, Lower: sqlLower(r.Content)})
		ids = append(ids, r.ID)
	}
	for lo := 0; lo < len(ids); lo += askPrefetchChunk {
		var reps []struct {
			ID int64 `db:"message_id"`
			To int64 `db:"reply_to"`
		}
		q, args, err := sqlx.In(`SELECT message_id, reply_to FROM board_replies WHERE message_id IN (?)`, ids[lo:min(lo+askPrefetchChunk, len(ids))])
		if err != nil {
			return nil, err
		}
		if err := s.reader().SelectContext(ctx, &reps, s.reader().Rebind(q), args...); err != nil {
			return nil, err
		}
		for _, r := range reps {
			mp.replyTo[r.ID] = append(mp.replyTo[r.ID], r.To)
		}
	}
	pre.posts[member] = mp
	return mp, nil
}

// answerOfPre is answerOf for a list of questions, with the reads made once for all of them (pre): the same answer (the first reply of member after the floor, else the first post of theirs that tags the asker and does
// not answer another message).
func (s *Store) answerOfPre(ctx context.Context, project string, a askRow, member string, subs map[string]Subscriber, pre *askPrefetch) (int64, error) {
	var replied int64
	for _, r := range pre.replies[a.MessageID] {
		if r.By == member && r.ID > a.floor() && (replied == 0 || r.ID < replied) {
			replied = r.ID
		}
	}
	if replied > 0 {
		return replied, nil
	}
	mp, err := s.postsOf(ctx, project, member, pre)
	if err != nil {
		return 0, err
	}
	title := subs[strings.ToLower(a.Asker)].JobTitle
	at, titleAt := sqlLower("@"+a.Asker), sqlLower("@"+title)
	for _, p := range mp.posts {
		if p.ID <= a.floor() {
			continue
		}
		if !strings.Contains(p.Lower, at) && !(title != "" && strings.Contains(p.Lower, titleAt)) {
			continue
		}
		other := false
		for _, to := range mp.replyTo[p.ID] {
			if to != a.MessageID {
				other = true
			}
		}
		if other {
			continue
		}
		if !pre.namesOK {
			pre.names, pre.namesOK = s.numberedNames(ctx, s.reader(), project), true
		}
		if containsExplicitTag(p.Content, a.Asker, title, pre.names) {
			return p.ID, nil
		}
	}
	return 0, nil
}

// askSenderSQL is who a reply counts as, for a question (m a message, r its board_replies row): its sender, except that a server collaborator's recorded answer (a decision of kind ask, provenance
// hub_collaborator, for this very question) counts as the Operator's. Through Coral Hub it is posted by the collaborator's Hub user, never as the Operator, so matching the sender alone left the
// question open in every read for ever (task #28835, Hub #488). The decision stays a collaborator's: verified_operator is false. A question that is an owner-only signoff never counts a collaborator's reply: the playbook's operator.approve question (kept in task_operator_asks, so it holds whatever
// the task's status is now or becomes, task #28838) and a question about a task in review.
const askSenderSQL = `(CASE WHEN EXISTS (SELECT 1 FROM operator_decision_messages dm JOIN operator_decisions d ON d.id = dm.decision_id
			WHERE dm.message_id = m.id AND d.board_id = m.project AND d.kind = 'ask' AND d.provenance = 'hub_collaborator' AND d.subject = CAST(r.reply_to AS TEXT))
	THEN 'Operator' ELSE m.subscriber_id END)`
