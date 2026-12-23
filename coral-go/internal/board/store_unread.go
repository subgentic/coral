// Unread counts and states, and the unread checks (moved out of store.go, #4998; no behaviour change).

package board

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/jmoiron/sqlx"
)

// UnreadState is the startup notification baseline for one active session.
// LatestID identifies the newest message currently eligible for that
// subscriber, allowing the notifier to distinguish a later same-count batch.
type UnreadState struct {
	Count    int
	LatestID int64
}

// The review notice (#14104): "@<orchestrator> [Task #N in review] ..." is posted by Coral Task Queue (task submit-review) to tell the orchestrator a task waits for it. An orchestrator's plain read returns it,
// so it counts as unread for that orchestrator and nudges it, even in a quiet team where nothing else is unread (a waiting orchestrator was never woken), whatever receive mode it is in. It is the ONLY queue
// line that does: health lines, reminders, park notices, assignments and a notice that names someone else stay out, so the queue's other chatter never floods an agent with nudges.
const reviewNoticeMarker = " in review] "

// reviewNoticeCond is the SQL condition that content column col is the review notice to subscriberID: it begins "@<subscriber> [Task #", and the marker " in review] " follows the task number at once (digits
// only between), so a queue line that merely mentions it later does not count. It returns the condition and its five arguments.
func reviewNoticeCond(col, subscriberID string) (string, []any) {
	prefix := "@" + subscriberID + " [Task #"
	n := utf8.RuneCountInString(prefix)
	rest := "substr(" + col + ", ?)"
	cond := "substr(" + col + ", 1, ?) = ? AND instr(" + rest + ", '" + reviewNoticeMarker + "') > 1 AND substr(" + rest + ", 1, instr(" + rest + ", '" + reviewNoticeMarker + "') - 1) NOT GLOB '*[^0-9]*'"
	return cond, []any{n, prefix, n + 1, n + 1, n + 1}
}

// noticeReachFilter is the SQL condition, ANDed into a reader's unread selection, that Coral's notices about an agent (#19608: "[Coral] X put Y to sleep", "woke", "stopped", "restarted", "[Task #N claimed by Y]",
// a task assigned) are mail only for the agent a line tags: a notice from Coral or the task queue reaches a reader only when its text tags that reader (its id or job title, @all or @notify-all). The actor and every
// other agent, a receive-all orchestrator included, get nothing; the board view and read --all still list them. sender and col are the message's sender and content columns.
func noticeReachFilter(sender, col, subscriberID, jobTitle string) (string, []any) {
	cond := " AND (" + sender + " NOT IN ('" + CoralSender + "', 'Coral Task Queue') OR instr(lower(" + col + "), lower(?)) > 0 OR instr(lower(" + col + "), '@all') > 0 OR instr(lower(" + col + "), '@notify-all') > 0"
	args := []any{"@" + subscriberID}
	if jobTitle != "" && jobTitle != subscriberID {
		cond += " OR instr(lower(" + col + "), lower(?)) > 0"
		args = append(args, "@"+jobTitle)
	}
	return cond + ")", args
}

// orchestratorQueueFilter is the sender filter of an orchestrator's unread selection: every sender but Coral Task Queue, whose review notice naming the orchestrator is counted. col and sender are the
// message's content and sender columns (m.content, m.subscriber_id in the latest-id query); it returns the filter and its arguments.
func orchestratorQueueFilter(sender, col, subscriberID string) (string, []any) {
	cond, args := reviewNoticeCond(col, subscriberID)
	return " AND (" + sender + " NOT IN ('Coral Task Queue') OR (" + cond + "))", args
}

// countReviewNotices is how many review notices to this orchestrator are unread above lastReadID.
func (s *Store) countReviewNotices(ctx context.Context, project, subscriberID string, lastReadID int64) (int, error) {
	cond, cargs := reviewNoticeCond("content", subscriberID)
	args := append([]any{project, lastReadID}, cargs...)
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM board_messages WHERE project = ? AND id > ? AND subscriber_id = 'Coral Task Queue' AND COALESCE(skip_notify, 0) = 0 AND `+cond, args...)
	return n, err
}

func (s *Store) CheckUnread(ctx context.Context, project, subscriberID string) (int, error) {
	var sub struct {
		LastReadID  int64  `db:"last_read_id"`
		JobTitle    string `db:"job_title"`
		ReceiveMode string `db:"receive_mode"`
		CanPeek     int    `db:"can_peek"`
	}
	err := s.reader().GetContext(ctx, &sub,
		"SELECT last_read_id, job_title, receive_mode, can_peek FROM board_subscribers WHERE project = ? AND subscriber_id = ?",
		project, subscriberID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			s.unreadCounts.forget(project, subscriberID)
		}
		return 0, nil
	}

	receiveMode := sub.ReceiveMode
	if receiveMode == "" {
		receiveMode = "mentions"
	}

	if receiveMode == "none" {
		return 0, nil
	}

	// System senders post audit messages that should not trigger notifications;
	// internal skip_notify system posts also stay out of the unread wakeup queue (task #28339).
	systemFilter := " AND subscriber_id NOT IN ('Coral Task Queue') AND COALESCE(skip_notify, 0) = 0"

	// What is counted is what the member's next plain read returns (ReadMessages), so it is nudged only when there is something to read: an orchestrator's read returns every unread message, any
	// other member's the ones that tag it, whatever its mode says it receives (the operator, #7757: "prevent notifications when there is nothing to read").
	if receiveMode == "all" && isOrchestrator(subscriberID, sub.JobTitle, sub.CanPeek) {
		// Coral's own notice to one agent (CoralSender, #3636) counts only for the agent it
		// names: never a fan-out to every subscriber that reads everything.
		var count int
		filter, fargs := orchestratorQueueFilter("subscriber_id", "content", subscriberID)
		qargs := append([]any{project, sub.LastReadID, subscriberID}, fargs...)
		qargs = append(qargs, "@"+sub.JobTitle)
		err := s.reader().GetContext(ctx, &count,
			`SELECT COUNT(*) FROM board_messages WHERE project = ? AND id > ? AND subscriber_id != ? AND COALESCE(skip_notify, 0) = 0`+filter+
				` AND (subscriber_id != '`+CoralSender+`' OR instr(content, ?) > 0)`, qargs...)
		return count, err
	}

	// Every other member, a group mode included (a plain read does not filter on groups), is counted the messages that tag it.
	if isOrchestrator(subscriberID, sub.JobTitle, sub.CanPeek) { // an orchestrator in mentions mode: its plain read returns every message, so the review notice that names it is unread too (#14104)
		mentions, err := s.countMentionsUnreadFor(ctx, project, subscriberID, sub.JobTitle, sub.LastReadID, systemFilter)
		if err != nil {
			return mentions, err
		}
		notices, err := s.countReviewNotices(ctx, project, subscriberID, sub.LastReadID)
		return mentions + notices, err
	}
	return s.countMentionsUnreadFor(ctx, project, subscriberID, sub.JobTitle, sub.LastReadID, systemFilter)
}

// countMentionsUnreadFor is the count of the messages that tag the subscriber above lastReadID (a mentions-mode member's unread count).
func (s *Store) countMentionsUnreadFor(ctx context.Context, project, subscriberID, jobTitle string, lastReadID int64, systemFilter string) (int, error) {
	terms := mentionTerms(subscriberID, jobTitle)
	// Convert terms to SQL LIKE patterns (% wildcard matches any substring)
	whereClauses := make([]string, len(terms))
	args := []any{subscriberID}
	for i, t := range terms {
		whereClauses[i] = "content LIKE ? COLLATE NOCASE"
		args = append(args, "%"+t+"%")
	}
	filter := "subscriber_id != ?" + systemFilter + " AND (" + strings.Join(whereClauses, " OR ") + ")"
	// The same count from the mention index when it can answer (#4483): the sender filter alone in SQL
	// plus the index's candidates; countMentionsUnread falls back to filter (the OR of LIKE) otherwise.
	return s.countMentionsUnread(ctx, project, subscriberID, jobTitle, lastReadID, filter, args,
		&mentionIndexCount{terms: terms, senderArgs: []any{subscriberID}})
}

// LatestUnreadMessageID returns the newest message eligible for a subscriber's
// current receive mode without advancing its cursor. It lets delivery code
// distinguish a new one-message batch from the previous one-message batch.
func (s *Store) LatestUnreadMessageID(ctx context.Context, project, subscriberID string) (int64, error) {
	var sub struct {
		LastReadID  int64  `db:"last_read_id"`
		JobTitle    string `db:"job_title"`
		ReceiveMode string `db:"receive_mode"`
		CanPeek     int    `db:"can_peek"`
	}
	if err := s.reader().GetContext(ctx, &sub, "SELECT last_read_id, job_title, receive_mode, can_peek FROM board_subscribers WHERE project=? AND subscriber_id=?", project, subscriberID); err != nil {
		return 0, nil
	}
	if sub.ReceiveMode == "none" {
		return 0, nil
	}
	args := []interface{}{project, sub.LastReadID, subscriberID}
	where := "m.project=? AND m.id>? AND m.subscriber_id!=? AND m.subscriber_id!='Coral Task Queue' AND COALESCE(m.skip_notify, 0) = 0"
	if isOrchestrator(subscriberID, sub.JobTitle, sub.CanPeek) { // its plain read returns the review notice that names it, so that notice is a latest message too (#14104)
		filter, fargs := orchestratorQueueFilter("m.subscriber_id", "m.content", subscriberID)
		where = "m.project=? AND m.id>? AND m.subscriber_id!=? AND COALESCE(m.skip_notify, 0) = 0" + filter
		args = append(args, fargs...)
		nf, nargs := noticeReachFilter("m.subscriber_id", "m.content", subscriberID, sub.JobTitle)
		where += nf
		args = append(args, nargs...)
	}
	if !isOrchestrator(subscriberID, sub.JobTitle, sub.CanPeek) { // the selection of a plain read: tagged messages, whatever the mode
		args[1] = max(sub.LastReadID, s.unreadFloor(ctx, project)) // within the unread window (#3875)
		return s.confirmedMention(ctx, project, subscriberID, sub.JobTitle, where, args, args[1].(int64), true)
	}
	var latest int64
	err := s.reader().GetContext(ctx, &latest, "SELECT COALESCE(MAX(m.id),0) FROM board_messages m WHERE "+where, args...)
	return latest, err
}

// HasUnreadHealthMessage reports whether the subscriber has an unread message
// emitted by the health monitor. Sender identity is authoritative so ordinary
// worker text cannot be classified as health.
func (s *Store) HasUnreadHealthMessage(ctx context.Context, project, subscriberID string) (bool, error) {
	return s.hasUnreadSenderMessage(ctx, project, subscriberID, "Coral Health Monitor", false, 0)
}

// HasUnreadNonHealthMessage reports whether an eligible unread message was
// posted by anyone other than the health monitor. It lets worker sessions with
// receive-all mode retain ordinary notifications without being nudged solely
// for an Orchestrator health backlog.
// HasUnreadMention reports whether an unread message (from someone else, not the task queue)
// tags the subscriber: its id or job title, a numbered name of its own, @all or @notify-all,
// by containsExplicitTag, the rule the notifier and the reads use (#3578: the gate types a
// mention in mid-turn and holds a routine nudge until the turn ends). Its receive mode doesn't
// matter: an agent that receives everything is still mentioned by a message that tags it.
func (s *Store) HasUnreadMention(ctx context.Context, project, subscriberID string) (bool, error) {
	return s.hasUnreadMention(ctx, project, subscriberID, 0, "")
}

// HasUnreadLocalMention is HasUnreadMention for the messages written on this board: not the copies another board sent (their envelope, external_json, is set). A cross-board copy is posted with its
// recipients' @mentions, so it always mentions them; only a local mention is one the turn-end hand-off treats as urgent (#11012).
func (s *Store) HasUnreadLocalMention(ctx context.Context, project, subscriberID string) (bool, error) {
	return s.hasUnreadMention(ctx, project, subscriberID, 0, " AND COALESCE(m.external_json,'')=''")
}

// HasUnreadLocalMentionAfter is HasUnreadLocalMention for the unread messages newer than message id after only (the notifier's floor asks about what arrived since its last nudge, #28774).
func (s *Store) HasUnreadLocalMentionAfter(ctx context.Context, project, subscriberID string, after int64) (bool, error) {
	return s.hasUnreadMention(ctx, project, subscriberID, after, " AND COALESCE(m.external_json,'')=''")
}

func (s *Store) hasUnreadMention(ctx context.Context, project, subscriberID string, after int64, extraWhere string) (bool, error) {
	var sub struct {
		LastReadID int64  `db:"last_read_id"`
		JobTitle   string `db:"job_title"`
	}
	if err := s.reader().GetContext(ctx, &sub, "SELECT last_read_id, job_title FROM board_subscribers WHERE project=? AND subscriber_id=?", project, subscriberID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	from := max(sub.LastReadID, s.unreadFloor(ctx, project), after) // within the unread window (#3875)
	id, err := s.confirmedMention(ctx, project, subscriberID, sub.JobTitle,
		"m.project=? AND m.id>? AND m.subscriber_id!=? AND m.subscriber_id!='Coral Task Queue' AND COALESCE(m.skip_notify, 0) = 0"+extraWhere,
		[]interface{}{project, from, subscriberID}, from, false)
	return id > 0, err
}

// HasUnreadOperatorMessage reports whether the subscriber has an unread message from the Operator (#10996: the turn-end hand-off does not hold one back).
func (s *Store) HasUnreadOperatorMessage(ctx context.Context, project, subscriberID string) (bool, error) {
	return s.hasUnreadSenderMessage(ctx, project, subscriberID, OperatorName, false, 0)
}

// HasUnreadOperatorMessageAfter is HasUnreadOperatorMessage for the unread messages newer than message id after only (#28774).
func (s *Store) HasUnreadOperatorMessageAfter(ctx context.Context, project, subscriberID string, after int64) (bool, error) {
	return s.hasUnreadSenderMessage(ctx, project, subscriberID, OperatorName, false, after)
}

func (s *Store) HasUnreadNonHealthMessage(ctx context.Context, project, subscriberID string) (bool, error) {
	return s.hasUnreadSenderMessage(ctx, project, subscriberID, "Coral Health Monitor", true, 0)
}

// HasUnreadCrossTeamMessage reports whether the subscriber has an eligible unread message
// delivered from another board (external_json set). Used by burst coalescing (#28337) so
// cross-team messages wake immediately.
func (s *Store) HasUnreadCrossTeamMessage(ctx context.Context, project, subscriberID string) (bool, error) {
	return s.hasUnreadMatchingMessage(ctx, project, subscriberID, "COALESCE(m.external_json,'') NOT IN ('','null')")
}

// HasUnreadAskOrOperatorMention reports whether the subscriber has an eligible unread --ask
// message (recorded in board_asks) or a message mentioning @Operator. Used by burst coalescing
// (#28337) so @Operator/--ask notices wake immediately.
func (s *Store) HasUnreadAskOrOperatorMention(ctx context.Context, project, subscriberID string) (bool, error) {
	return s.hasUnreadMatchingMessage(ctx, project, subscriberID, "(EXISTS (SELECT 1 FROM board_asks a WHERE a.project=m.project AND a.message_id=m.id) OR LOWER(m.content) LIKE '%@operator%')")
}

// unreadSenderWhere is the condition of an unread message from (or, excluded, not from) one sender: the board, newer than what was read, not the
// reader's own, not the task queue's. With the sender as an equality, idx_board_messages_sender (project, subscriber_id, id) answers it with a seek (#5354).
func unreadSenderWhere(excludeSender bool) string {
	senderClause := "m.subscriber_id=?"
	if excludeSender {
		senderClause = "m.subscriber_id!=?"
	}
	return "m.project=? AND m.id>? AND m.subscriber_id!=? AND m.subscriber_id!='Coral Task Queue' AND COALESCE(m.skip_notify, 0) = 0 AND " + senderClause
}

func (s *Store) hasUnreadSenderMessage(ctx context.Context, project, subscriberID, sender string, excludeSender bool, after int64) (bool, error) {
	clause := "m.subscriber_id=?"
	if excludeSender {
		clause = "m.subscriber_id!=?"
	}
	return s.hasUnreadMatchingMessageAfter(ctx, project, subscriberID, after, clause, sender)
}

func (s *Store) hasUnreadMatchingMessage(ctx context.Context, project, subscriberID, extraWhere string, extraArgs ...interface{}) (bool, error) {
	return s.hasUnreadMatchingMessageAfter(ctx, project, subscriberID, 0, extraWhere, extraArgs...)
}

func (s *Store) hasUnreadMatchingMessageAfter(ctx context.Context, project, subscriberID string, after int64, extraWhere string, extraArgs ...interface{}) (bool, error) {
	var sub struct {
		LastReadID  int64  `db:"last_read_id"`
		JobTitle    string `db:"job_title"`
		ReceiveMode string `db:"receive_mode"`
		CanPeek     int    `db:"can_peek"`
	}
	if err := s.reader().GetContext(ctx, &sub, "SELECT last_read_id, job_title, receive_mode, can_peek FROM board_subscribers WHERE project=? AND subscriber_id=?", project, subscriberID); err != nil {
		return false, nil
	}
	if sub.ReceiveMode == "none" {
		return false, nil
	}
	args := append([]interface{}{project, max(sub.LastReadID, after), subscriberID}, extraArgs...)
	where := "m.project=? AND m.id>? AND m.subscriber_id!=? AND m.subscriber_id!='Coral Task Queue' AND " + extraWhere
	if !isOrchestrator(subscriberID, sub.JobTitle, sub.CanPeek) { // the selection of a plain read: tagged messages, whatever the mode
		args[1] = max(sub.LastReadID, s.unreadFloor(ctx, project), after) // within the unread window (#3875)
		id, err := s.confirmedMention(ctx, project, subscriberID, sub.JobTitle, where, args, args[1].(int64), false)
		return id > 0, err
	}
	var found int
	err := s.reader().GetContext(ctx, &found, "SELECT 1 FROM board_messages m WHERE "+where+" LIMIT 1", args...)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return found == 1, err
}

// GetAllUnreadCounts returns unread counts for all subscribers, respecting each subscriber's receive_mode.
// Returns map keyed by session_name (tmux session identifier) for compatibility with live session lookups.
func (s *Store) GetAllUnreadCounts(ctx context.Context) (map[string]int, error) {
	return s.getUnreadCounts(ctx, nil)
}

// GetUnreadCountsForSessions excludes subscriptions unrelated to live refresh.
func (s *Store) GetUnreadCountsForSessions(ctx context.Context, sessionNames []string) (map[string]int, error) {
	if len(sessionNames) == 0 {
		return map[string]int{}, nil
	}
	return s.getUnreadCounts(ctx, sessionNames)
}

func (s *Store) getUnreadCounts(ctx context.Context, sessionNames []string) (map[string]int, error) {
	return s.countUnread(ctx, sessionNames, true)
}

func (s *Store) countUnread(ctx context.Context, sessionNames []string, retry bool) (map[string]int, error) {
	subs, err := s.activeUnreadSubscribers(ctx, sessionNames)
	if err != nil {
		return nil, err
	}
	if len(subs) == 0 {
		return map[string]int{}, nil
	}
	groups, err := s.groupMembers(ctx, subs)
	if err != nil {
		return nil, err
	}
	epoch := s.unreadCounts.epoch.Load()
	result, byProject := s.unreadCountStarts(subs, epoch)
	for project, projectSubs := range byProject {
		hi, err := s.countProjectUnread(ctx, project, projectSubs, groups)
		if err != nil {
			return nil, err
		}
		for _, sub := range projectSubs {
			result[sub.SessionName] += sub.count
			s.unreadCounts.storeSidebarUnread(sub.key, sidebarUnreadEntry{lastReadID: sub.LastReadID, jobTitle: sub.JobTitle, receiveMode: sub.ReceiveMode,
				scannedTo: max(hi, sub.start), count: sub.count, epoch: epoch})
		}
	}
	if retry && s.unreadCounts.epoch.Load() != epoch {
		// Messages were deleted or groups changed meanwhile: cached bases may
		// be stale, so count again.
		return s.countUnread(ctx, sessionNames, false)
	}
	return result, nil
}

// unreadSubscriber is an active subscription as the unread counts read it.
type unreadSubscriber struct {
	Project      string `db:"project"`
	SubscriberID string `db:"subscriber_id"`
	SessionName  string `db:"session_name"`
	JobTitle     string `db:"job_title"`
	LastReadID   int64  `db:"last_read_id"`
	ReceiveMode  string `db:"receive_mode"`
	CanPeek      int    `db:"can_peek"`
}

// activeUnreadSubscribers is every active subscription, or (sessionNames not nil) those of these sessions.
func (s *Store) activeUnreadSubscribers(ctx context.Context, sessionNames []string) ([]unreadSubscriber, error) {
	var subs []unreadSubscriber
	query := "SELECT project, subscriber_id, session_name, job_title, last_read_id, receive_mode, can_peek FROM board_subscribers WHERE is_active = 1"
	var args []any
	if sessionNames != nil {
		var err error
		query, args, err = sqlx.In(query+" AND session_name IN (?)", sessionNames)
		if err != nil {
			return nil, err
		}
	}
	if err := s.reader().SelectContext(ctx, &subs, s.reader().Rebind(query), args...); err != nil {
		return nil, err
	}
	return subs, nil
}

type unreadGroupKey struct{ project, groupID string }

// groupMembers is each group's members, over the boards subs are on (a group receive mode counts its members' posts).
func (s *Store) groupMembers(ctx context.Context, subs []unreadSubscriber) (map[unreadGroupKey]map[string]bool, error) {
	projects := make([]string, 0, len(subs))
	seen := make(map[string]bool)
	for _, sub := range subs {
		if !seen[sub.Project] {
			seen[sub.Project] = true
			projects = append(projects, sub.Project)
		}
	}
	var groupRows []struct {
		Project      string `db:"project"`
		GroupID      string `db:"group_id"`
		SubscriberID string `db:"subscriber_id"`
	}
	query, args, err := sqlx.In("SELECT project, group_id, subscriber_id FROM board_groups WHERE project IN (?)", projects)
	if err != nil {
		return nil, err
	}
	if err := s.reader().SelectContext(ctx, &groupRows, s.reader().Rebind(query), args...); err != nil {
		return nil, err
	}
	groupsByKey := make(map[unreadGroupKey]map[string]bool)
	for _, gr := range groupRows {
		key := unreadGroupKey{gr.Project, gr.GroupID}
		if groupsByKey[key] == nil {
			groupsByKey[key] = make(map[string]bool)
		}
		groupsByKey[key][gr.SubscriberID] = true
	}
	return groupsByKey, nil
}

// readSelectionMode is the mode a member is COUNTED in (#7757, the operator: a number is shown, and a nudge sent, only for what the member's next plain read returns): an orchestrator in mode
// all is counted every message (its read returns every one); every other member, whatever its receive mode says, is counted the messages that tag it (what ReadMessages returns for it), so
// a member in mode all or in a group mode is counted as one in mode mentions. "none" is not counted at all (the callers skip it).
func readSelectionMode(subscriberID, jobTitle string, canPeek int, mode string) string {
	if mode == "all" && isOrchestrator(subscriberID, jobTitle, canPeek) {
		return "all"
	}
	return "mentions"
}

// unreadCount is one subscription being counted: where its count resumes (start) and what it holds so far.
type unreadCount struct {
	SubscriberID string
	SessionName  string
	JobTitle     string
	LastReadID   int64
	ReceiveMode  string
	key          sidebarUnreadKey
	start        int64
	count        int
}

// unreadCountStarts groups the subscriptions by board, each resuming at its cached watermark (see unread_cache.go), and
// gives every session a count of 0 to start from. A subscription receiving nothing ("none") is not counted; an unset
// mode is "mentions".
func (s *Store) unreadCountStarts(subs []unreadSubscriber, epoch uint64) (map[string]int, map[string][]*unreadCount) {
	result := make(map[string]int)
	byProject := make(map[string][]*unreadCount)
	for _, sub := range subs {
		result[sub.SessionName] += 0
		rm := sub.ReceiveMode
		if rm == "none" {
			continue
		}
		if rm == "" {
			rm = "mentions"
		}
		rm = readSelectionMode(sub.SubscriberID, sub.JobTitle, sub.CanPeek, rm)
		info := &unreadCount{SubscriberID: sub.SubscriberID, SessionName: sub.SessionName, JobTitle: sub.JobTitle, LastReadID: sub.LastReadID, ReceiveMode: rm,
			key: sidebarUnreadKey{sub.Project, sub.SubscriberID, sub.SessionName}}
		info.start, info.count = s.unreadCounts.sidebarUnreadStart(info.key, sub.LastReadID, sub.JobTitle, rm, epoch)
		byProject[sub.Project] = append(byProject[sub.Project], info)
	}
	return result, byProject
}

// countProjectUnread adds to each of one board's subscriptions its unread messages up to the board's newest, hi, which it
// returns. A subscriber that receives everything is counted by the index: streaming every
// message's content for it took minutes on a long board (#3875). The others are
// matched in Go, and a first count (nothing cached) looks back at most unreadWindow
// messages.
func (s *Store) countProjectUnread(ctx context.Context, project string, projectSubs []*unreadCount, groups map[unreadGroupKey]map[string]bool) (int64, error) {
	var hi int64
	if err := s.reader().GetContext(ctx, &hi, "SELECT COALESCE(MAX(id), 0) FROM board_messages WHERE project = ?", project); err != nil {
		return 0, err
	}
	var streamed []*unreadCount
	floor := int64(-1)
	for _, sub := range projectSubs {
		if sub.ReceiveMode == "all" {
			var n int
			nf, nargs := noticeReachFilter("subscriber_id", "content", sub.SubscriberID, sub.JobTitle)
			if err := s.reader().GetContext(ctx, &n,
				"SELECT COUNT(*) FROM board_messages WHERE project = ? AND id > ? AND id <= ? AND subscriber_id != ? AND subscriber_id != 'Coral Task Queue' AND COALESCE(skip_notify, 0) = 0"+nf,
				append([]any{project, sub.start, hi, sub.SubscriberID}, nargs...)...); err != nil {
				return 0, err
			}
			sub.count += n
			continue
		}
		if sub.start == sub.LastReadID {
			if floor < 0 {
				floor = s.unreadFloor(ctx, project)
			}
			sub.start = max(sub.start, floor)
		}
		streamed = append(streamed, sub)
	}
	if len(streamed) > 0 {
		if err := s.streamUnread(ctx, project, streamed, hi, groups); err != nil {
			return 0, err
		}
	}
	return hi, nil
}

// streamUnread counts, for each subscription in streamed, the board's messages after its start up to hi that reach it:
// not its own, and naming it (mentions) or from its group's members (a group mode).
func (s *Store) streamUnread(ctx context.Context, project string, streamed []*unreadCount, hi int64, groups map[unreadGroupKey]map[string]bool) error {
	minStart := streamed[0].start
	for _, sub := range streamed {
		minStart = min(minStart, sub.start)
	}
	numbered := s.numberedNamesCached(ctx, project)
	// Stream messages instead of retaining every unread body in memory.
	rows, err := s.reader().QueryxContext(ctx,
		"SELECT id, subscriber_id, content FROM board_messages WHERE project = ? AND id > ? AND id <= ? AND subscriber_id != 'Coral Task Queue' AND COALESCE(skip_notify, 0) = 0 ORDER BY id",
		project, minStart, hi)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id int64
		var sender, content string
		if err := rows.Scan(&id, &sender, &content); err != nil {
			rows.Close()
			return err
		}
		for _, sub := range streamed {
			if id <= sub.start || sender == sub.SubscriberID {
				continue
			}
			eligible := false
			switch sub.ReceiveMode {
			case "mentions":
				eligible = containsExplicitTag(content, sub.SubscriberID, sub.JobTitle, numbered)
			default:
				eligible = groups[unreadGroupKey{project, sub.ReceiveMode}][sender]
			}
			if eligible {
				sub.count++
			}
		}
	}
	readErr := rows.Err()
	closeErr := rows.Close()
	if readErr != nil {
		return readErr
	}
	return closeErr
}

// GetAllUnreadStates returns unread counts together with the latest eligible
// message ID for each active session. The notifier uses this pair when seeding
// after startup so a new same-count batch is not mistaken for the seeded one.
func (s *Store) GetAllUnreadStates(ctx context.Context) (map[string]UnreadState, error) {
	return s.getUnreadStates(ctx, nil)
}

// GetUnreadStatesFor is GetAllUnreadStates for these sessions only (the notifier seeds the
// agents that are running, #3875). An empty list gives an empty map.
func (s *Store) GetUnreadStatesFor(ctx context.Context, sessionNames []string) (map[string]UnreadState, error) {
	if len(sessionNames) == 0 {
		return map[string]UnreadState{}, nil
	}
	return s.getUnreadStates(ctx, sessionNames)
}

func (s *Store) getUnreadStates(ctx context.Context, sessionNames []string) (map[string]UnreadState, error) {
	counts, err := s.getUnreadCounts(ctx, sessionNames)
	if err != nil {
		return nil, err
	}
	states := make(map[string]UnreadState, len(counts))
	var subs []struct {
		Project      string `db:"project"`
		SubscriberID string `db:"subscriber_id"`
		SessionName  string `db:"session_name"`
		ReceiveMode  string `db:"receive_mode"`
		JobTitle     string `db:"job_title"`
		CanPeek      int    `db:"can_peek"`
	}
	query := `SELECT project, subscriber_id, session_name, COALESCE(receive_mode, '') AS receive_mode,
		        COALESCE(job_title, '') AS job_title, COALESCE(can_peek, 0) AS can_peek
		 FROM board_subscribers WHERE is_active = 1`
	var args []any
	if sessionNames != nil {
		if query, args, err = sqlx.In(query+" AND session_name IN (?)", sessionNames); err != nil {
			return nil, err
		}
	}
	if err := s.reader().SelectContext(ctx, &subs, s.reader().Rebind(query), args...); err != nil {
		return nil, err
	}
	for _, sub := range subs {
		// A mentions-mode subscriber with nothing unread has no unread message that tags it:
		// the count above and LatestUnreadMessageID's search confirm mentions by the same
		// rule over the same messages. The search would read every message after its cursor
		// and find none, which for a subscriber that never read is the board's whole history
		// (#3845: 40 such subscribers kept a start with 300,000 messages from serving for
		// minutes). A group-mode count is by sender, not mention, and an orchestrator's latest
		// is any message's, so those still search.
		if counts[sub.SessionName] == 0 && (sub.ReceiveMode == "" || sub.ReceiveMode == "mentions") &&
			!isOrchestrator(sub.SubscriberID, sub.JobTitle, sub.CanPeek) {
			states[sub.SessionName] = UnreadState{}
			continue
		}
		latest, err := s.LatestUnreadMessageID(ctx, sub.Project, sub.SubscriberID)
		if err != nil {
			return nil, err
		}
		states[sub.SessionName] = UnreadState{Count: counts[sub.SessionName], LatestID: latest}
	}
	return states, nil
}

// PeekCounted lists the messages CheckUnread counts for a member, oldest first, up to limit, without moving its read position (#12713: the agent view's "N team messages have not reached this agent yet"
// and its list). The list used to be PeekMessages, the selection of a plain read, which is wider than the count: an orchestrator's read returns Coral Task Queue's audit rows and Coral's notices to other
// agents, which are never counted, so the page said 12 and listed fifty rows back to the week before. Here the same filters as the count are applied, so the list is the count's messages, and no more.
func (s *Store) PeekCounted(ctx context.Context, project, subscriberID string, limit int) ([]Message, error) {
	var sub struct {
		LastReadID  int64  `db:"last_read_id"`
		JobTitle    string `db:"job_title"`
		ReceiveMode string `db:"receive_mode"`
		CanPeek     int    `db:"can_peek"`
	}
	if err := s.reader().GetContext(ctx, &sub,
		"SELECT last_read_id, job_title, receive_mode, can_peek FROM board_subscribers WHERE project = ? AND subscriber_id = ?",
		project, subscriberID); err != nil {
		return nil, nil // not subscribed: nothing is counted
	}
	if sub.ReceiveMode == "none" {
		return nil, nil
	}
	everything := sub.ReceiveMode == "all" && isOrchestrator(subscriberID, sub.JobTitle, sub.CanPeek) // CheckUnread's first branch: every message from others
	rule := &readRule{subscriberID: subscriberID, jobTitle: sub.JobTitle, lastReadID: sub.LastReadID, tagged: !everything, hideNotices: true}
	counted := func(m Message) bool {
		if m.SkipNotify || m.SubscriberID == "Coral Task Queue" {
			return false
		}
		return !everything || m.SubscriberID != CoralSender || strings.Contains(m.Content, "@"+sub.JobTitle) // Coral's own notice counts only for the agent it names
	}
	var out []Message
	after := sub.LastReadID
	for len(out) < limit {
		batch, scanned, more, err := s.selectRead(ctx, project, rule, after, limit)
		if err != nil {
			return nil, err
		}
		for _, m := range batch {
			if counted(m) && len(out) < limit {
				out = append(out, m)
			}
		}
		if !more || scanned <= after {
			break
		}
		after = scanned
	}
	return s.withAsks(ctx, project, out, nil)
}

// NewestMessageID is the id of the project's newest message, 0 for none.
func (s *Store) NewestMessageID(ctx context.Context, project string) (int64, error) {
	var id int64
	err := s.reader().GetContext(ctx, &id, "SELECT COALESCE(MAX(id), 0) FROM board_messages WHERE project = ?", project)
	return id, err
}
