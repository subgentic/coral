package board

import (
	"context"
	"database/sql"
	"errors"
	"github.com/subgentic/coral/internal/timefmt"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/sqlmarks"
)

// What the orchestrator's health check needs to tell the agents apart (#4583).

// SleepingSubscribers is the set of subscriber ids on project whose session is asleep (an archived session is asleep too: the
// store sets is_sleeping with is_archived). Empty when the sessions database is not attached.
func (s *Store) SleepingSubscribers(ctx context.Context, project string) (map[string]bool, error) {
	return s.asleepSubscribers(ctx, project, false)
}

// ArchivedSubscribers is the set of subscriber ids on project that are Archived (#19673): their session is archived, or it ended and was not started again. They stay on the team but are no one for the
// health check to chase (no "asleep with unread", no "offline"), as for a notification or a task. Empty when the sessions database is not attached.
func (s *Store) ArchivedSubscribers(ctx context.Context, project string) (map[string]bool, error) {
	out := map[string]bool{}
	if s.sessionsDB == nil {
		return out, nil
	}
	var subs []struct {
		SubscriberID string  `db:"subscriber_id"`
		SessionName  *string `db:"session_name"`
	}
	if err := s.reader().SelectContext(ctx, &subs, `SELECT subscriber_id, session_name FROM board_subscribers WHERE project = ? AND is_active = 1`, project); err != nil {
		return nil, err
	}
	byID := map[string][]string{}
	var uuids []string
	for _, sub := range subs {
		if sub.SessionName == nil || strings.TrimSpace(*sub.SessionName) == "" {
			continue
		}
		id := naming.SessionIDFromName(*sub.SessionName)
		if _, seen := byID[id]; !seen {
			uuids = append(uuids, id)
		}
		byID[id] = append(byID[id], sub.SubscriberID)
	}
	for start := 0; start < len(uuids); start += idChunkSize {
		chunk := uuids[start:min(start+idChunkSize, len(uuids))]
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		var gone []string
		if err := s.sessionsDB.SelectContext(ctx, &gone, `SELECT session_id FROM live_sessions WHERE (is_archived = 1 OR (status = 'inactive' AND stopped_at IS NOT NULL)) AND session_id IN (`+sqlmarks.Marks(len(chunk))+`)`, args...); err != nil {
			return nil, err
		}
		for _, id := range gone {
			for _, sub := range byID[id] {
				out[sub] = true
			}
		}
	}
	return out, nil
}

// AutoAsleepSubscribers is the set of subscriber ids on project whose session Coral put to sleep for being idle (#12111): auto-asleep, shown as available, and woken by any delivery. They are
// not in SleepingSubscribers: a person's Sleep is a decision to leave the agent alone, an auto-sleep is not.
func (s *Store) AutoAsleepSubscribers(ctx context.Context, project string) (map[string]bool, error) {
	return s.asleepSubscribers(ctx, project, true)
}

func (s *Store) asleepSubscribers(ctx context.Context, project string, idle bool) (map[string]bool, error) {
	out := map[string]bool{}
	if s.sessionsDB == nil {
		return out, nil
	}
	var subs []struct {
		SubscriberID string  `db:"subscriber_id"`
		SessionName  *string `db:"session_name"`
	}
	if err := s.reader().SelectContext(ctx, &subs, `SELECT subscriber_id, session_name FROM board_subscribers WHERE project = ? AND is_active = 1`, project); err != nil {
		return nil, err
	}
	byID := map[string][]string{} // session uuid -> subscriber ids
	var uuids []string
	for _, sub := range subs {
		if sub.SessionName == nil || strings.TrimSpace(*sub.SessionName) == "" {
			continue
		}
		id := naming.SessionIDFromName(*sub.SessionName)
		if _, seen := byID[id]; !seen {
			uuids = append(uuids, id)
		}
		byID[id] = append(byID[id], sub.SubscriberID)
	}
	for start := 0; start < len(uuids); start += idChunkSize {
		chunk := uuids[start:min(start+idChunkSize, len(uuids))]
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		var asleep []string
		cmp := "!="
		if idle {
			cmp = "="
		}
		if err := s.sessionsDB.SelectContext(ctx, &asleep, `SELECT session_id FROM live_sessions WHERE is_sleeping = 1 AND COALESCE(sleep_reason, '') `+cmp+` 'idle' AND session_id IN (`+sqlmarks.Marks(len(chunk))+`)`, args...); err != nil {
			return nil, err
		}
		for _, id := range asleep {
			for _, sub := range byID[id] {
				out[sub] = true
			}
		}
	}
	return out, nil
}

// UnreadTags are the messages tagged to a member (its name or its role, as MentionsOf counts them) that were posted after the last message it read.
// Directed are the ones that are for it: a question still open to it, or a reply to one of its own posts. The rest tag it among others (a broadcast): they
// are counted but earn no wake (#11803). Since is when the oldest tag was posted and DirectedSince the oldest directed one (zero when there are none).
type UnreadTags struct {
	Total, Directed int
	Since           time.Time
	DirectedSince   time.Time
}

// Broadcasts is how many of the unread tags are for no one in particular.
func (u UnreadTags) Broadcasts() int { return u.Total - u.Directed }

// UnreadTags reads them for subscriberID. Coral's own lines and its own posts don't count.
func (s *Store) UnreadTags(ctx context.Context, project, subscriberID string) (UnreadTags, error) {
	var sub struct {
		LastReadID   int64  `db:"last_read_id"`
		JobTitle     string `db:"job_title"`
		SubscribedAt string `db:"subscribed_at"`
	}
	if err := s.reader().GetContext(ctx, &sub, `SELECT last_read_id, job_title, subscribed_at FROM board_subscribers WHERE project = ? AND subscriber_id = ?`, project, subscriberID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return UnreadTags{}, nil
		}
		return UnreadTags{}, err
	}
	// Counted by message id (a message in the same second as the last one read still counts); the time only narrows the scan.
	since, _ := time.Parse(time.RFC3339, sub.SubscribedAt)
	since = since.Add(-time.Second)
	if sub.LastReadID > 0 {
		var at sql.NullString
		if err := s.reader().GetContext(ctx, &at, `SELECT created_at FROM board_messages WHERE id = ? AND project = ?`, sub.LastReadID, project); err == nil && at.Valid {
			if t, perr := time.Parse(time.RFC3339, at.String); perr == nil && t.After(since) {
				since = t.Add(-time.Second)
			}
		}
	}
	all, err := s.MentionsOf(ctx, project, subscriberID, sub.JobTitle, since)
	if err != nil {
		return UnreadTags{}, err
	}
	var mentions []MentionOf
	for _, m := range all {
		if m.ID > sub.LastReadID {
			mentions = append(mentions, m)
		}
	}
	if len(mentions) == 0 {
		return UnreadTags{}, nil
	}
	directed, err := s.directedAt(ctx, project, subscriberID, mentions)
	if err != nil {
		return UnreadTags{}, err
	}
	out := UnreadTags{Total: len(mentions)}
	out.Since, _ = time.Parse(time.RFC3339, mentions[0].CreatedAt)
	for _, m := range mentions {
		if directed[m.ID] {
			out.Directed++
			if out.DirectedSince.IsZero() {
				out.DirectedSince, _ = time.Parse(time.RFC3339, m.CreatedAt)
			}
		}
	}
	return out, nil
}

// directedAt is which of the mentions are for member: a question still open to it, or a reply to a message it posted.
func (s *Store) directedAt(ctx context.Context, project, member string, mentions []MentionOf) (map[int64]bool, error) {
	out := map[int64]bool{}
	asks, err := s.OpenAsksOf(ctx, project, member, time.Now())
	if err != nil {
		return nil, err
	}
	for _, a := range asks {
		out[a.MessageID] = true
	}
	ids := make([]int64, len(mentions))
	for i, m := range mentions {
		ids[i] = m.ID
	}
	for start := 0; start < len(ids); start += idChunkSize {
		chunk := ids[start:min(start+idChunkSize, len(ids))]
		args := []any{project, member}
		for _, id := range chunk {
			args = append(args, id)
		}
		var replies []int64
		if err := s.reader().SelectContext(ctx, &replies, `SELECT r.message_id FROM board_replies r JOIN board_messages t ON t.id = r.reply_to AND t.project = r.project
			WHERE r.project = ? AND lower(t.subscriber_id) = lower(?) AND r.message_id IN (`+sqlmarks.Marks(len(chunk))+`)`, args...); err != nil {
			return nil, err
		}
		for _, id := range replies {
			out[id] = true
		}
	}
	return out, nil
}

// MentionedBy is when (the first time after since) a message from sender mentioned the member: the check calls a wait STALE when the
// party it waits on has tagged it since the wait began and it has not woken. Zero when there is none. sender is a subscriber id or a
// role; a mention carries its sender's subscriber id.
func (s *Store) MentionedBy(ctx context.Context, project, name, title string, since time.Time, senders ...string) (time.Time, error) {
	mentions, err := s.MentionsOf(ctx, project, name, title, since)
	if err != nil {
		return time.Time{}, err
	}
	for _, m := range mentions {
		for _, sender := range senders {
			if sender != "" && SameIdentity(m.Sender, sender) {
				at, _ := time.Parse(time.RFC3339, m.CreatedAt)
				return at, nil
			}
		}
	}
	return time.Time{}, nil
}

// AnsweredWaiterSince reports whether author has answered the waiter since the wait began (#21702): a post of theirs that is a reply (post --reply-to) to a message of the waiter, or a post on the task the waiter waits
// for (taskID > 0). Whether it mentions the waiter is MentionedBy's question; an answer need not.
func (s *Store) AnsweredWaiterSince(ctx context.Context, project, author, waiter string, taskID int64, since time.Time) (bool, error) {
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM board_messages m
		WHERE m.project = ? AND lower(m.subscriber_id) = lower(?) AND COALESCE(m.is_system, 0) = 0 AND m.created_at >= ?
		  AND ((? > 0 AND m.task_id = ?)
		       OR EXISTS (SELECT 1 FROM board_replies r JOIN board_messages w ON w.id = r.reply_to AND w.project = r.project
		                  WHERE r.project = m.project AND r.message_id = m.id AND lower(w.subscriber_id) = lower(?)))`,
		project, author, since.UTC().Format(timefmt.Layout), taskID, taskID, waiter)
	return n > 0, err
}

// AutoAsleepNeed is an auto-asleep agent (#12111) that something directed is waiting for: a mention of it, a reply to its post, or a task assigned to it that is not started.
type AutoAsleepNeed struct {
	Project, SubscriberID, SessionID string
}

// AutoAsleepNeeds lists the auto-asleep agents on boards (every board when nil) with something directed at them: a message that mentions the agent by name or title (UnreadTags counts those
// and the asks and replies among them), or a task assigned to it. A broadcast that names no one, "@all" included, wakes no one (Security). Nothing is read for a board with no auto-asleep agent.
func (s *Store) AutoAsleepNeeds(ctx context.Context, boards map[string]bool) ([]AutoAsleepNeed, error) {
	if s.sessionsDB == nil {
		return nil, nil
	}
	var projects []string
	if err := s.reader().SelectContext(ctx, &projects, `SELECT DISTINCT project FROM board_subscribers WHERE is_active = 1`); err != nil {
		return nil, err
	}
	var out []AutoAsleepNeed
	for _, project := range projects {
		if boards != nil && !boards[project] {
			continue
		}
		auto, err := s.AutoAsleepSubscribers(ctx, project)
		if err != nil || len(auto) == 0 {
			continue
		}
		subs, err := s.ListSubscribers(ctx, project)
		if err != nil {
			continue
		}
		tasks, _ := s.ListTasks(ctx, project)
		var members []string
		for _, sub := range subs {
			if auto[sub.SubscriberID] && sub.SessionName != "" {
				members = append(members, sub.SubscriberID)
			}
		}
		tagged, err := s.autoAsleepTagged(ctx, project, members) // one scan of the board for all of them, none while it has not moved (task #26151)
		if err != nil {
			tagged = nil
		}
		for _, sub := range subs {
			if !auto[sub.SubscriberID] || sub.SessionName == "" {
				continue
			}
			need := tagged[sub.SubscriberID] // a message that mentions this agent by name or title, a question to it or a reply to its post: not a broadcast that names no one
			for _, t := range tasks {
				if t.Status == "pending" && !t.GoalHeld && t.AssignedTo != nil && SameIdentity(*t.AssignedTo, sub.SubscriberID) {
					need = true
				}
			}
			if need {
				out = append(out, AutoAsleepNeed{Project: project, SubscriberID: sub.SubscriberID, SessionID: naming.SessionIDFromName(sub.SessionName)})
			}
		}
	}
	return out, nil
}
