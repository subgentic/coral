package board

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/querypage"
)

// The board message search (#4745): GET /api/board/{project}/messages/search. Like the Team Artifacts query it takes q, since, until,
// sort and cursor, and answers with total and next_cursor (and prev_cursor: it pages both ways). The text and the names are matched in
// Go on the rows the time bounds leave, on what a viewer sees (MessageQuery.Shown). A plain text search with nothing but the text to
// match reads only each message's id and text (queryTextByIDs: the match is Go's own, so a NUL byte, a folded letter or a non-ASCII needle
// need no special case) and the index narrows an ASCII needle first when it is ready; every other query scans whole rows. The scans are
// bounded by rows and by text.

const (
	MessageQueryDefaultLimit = 50
	MessageQueryMaxLimit     = 200
	MessageQueryMaxTextLen   = 200
	messageQueryMaxValues    = 50
)

// messageScanRows and messageScanBytes bound one search's scan: the messages read and the text of them. Past either the scan stops and
// the reply says Truncated. Variables so a test can lower them.
var (
	messageScanRows  = 200000
	messageScanBytes = 64 << 20
)

var ErrMessageQuery = errors.New("invalid message query")

func messageQueryErr(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrMessageQuery, fmt.Sprintf(format, a...))
}

// MessageQueryParams are the raw values of a request, one slice per parameter.
type MessageQueryParams struct {
	Q, From, Mentions, Since, Until, Sort, Limit, Cursor []string
	ForSubscriber                                        []string // the member whose list is searched: what its read delivers and its own posts (ReadSetIDs, #8484)
	AllWords                                             []string // "1": the text is words in any order and "quoted phrases" (SearchTerms), not one run of characters (the agents' search, #19423)
}

// MessageQuery is a validated query. Build it with ParseMessageQuery; the caller sets Project and, for a request through Coral Hub,
// Shown (what a viewer sees of a text: the match is made on it; nil is the text as stored).
type MessageQuery struct {
	Project       string
	Boards        []string // when not nil, the boards (by key) searched instead of Project; an empty set searches nothing (#11048, set by the server from a level, never read from a request)
	Text          string   // lower-cased; empty: no text search
	Also          []string // more terms the text must hold, in any order (AllWords); Text is the longest of them, which narrows a scan or the index most
	NoSystem      bool     // leave out Coral's own posts (is_system: the task queue's notices); set by the server, never read from a request
	From          []string // lower-cased sender ids or names
	Mentions      string   // lower-cased: messages that tag this member
	ForSubscriber string   // the member's id as given: only the messages of its list (ReadSetIDs) are searched
	Since         string   // created_at >= (UTC RFC 3339)
	Until         string   // created_at <  (UTC RFC 3339)
	Oldest        bool     // sort=oldest; the default is newest first
	Limit         int
	Shown         func(string) string
	cursor        *messageCursor
	finger        string
}

type messageCursor struct {
	Finger string `json:"f"`
	ID     int64  `json:"i"`
	Prev   bool   `json:"p,omitempty"` // the page before ID, not the one after it
}

func (c messageCursor) encode() string {
	raw, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeMessageCursor(s string) (*messageCursor, error) {
	if len(s) > 512 {
		return nil, errors.New("long")
	}
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return nil, err
	}
	var c messageCursor
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, err
	}
	if c.ID <= 0 || c.Finger == "" {
		return nil, errors.New("bad")
	}
	return &c, nil
}

func messageSingle(name string, vals []string) (string, bool, error) {
	switch len(vals) {
	case 0:
		return "", false, nil
	case 1:
		return vals[0], true, nil
	}
	return "", false, messageQueryErr("%s is given more than once", name)
}

func messageText(name string, vals []string, max int) (string, error) {
	v, ok, err := messageSingle(name, vals)
	if err != nil || !ok {
		return "", err
	}
	if querypage.HasControl(v) {
		return "", messageQueryErr("%s is at most %d characters, without control characters", name, max)
	}
	v = strings.TrimSpace(v)
	if len(v) > max {
		return "", messageQueryErr("%s is at most %d characters, without control characters", name, max)
	}
	return strings.ToLower(v), nil
}

func messageTime(name string, vals []string) (string, error) {
	v, ok, err := messageSingle(name, vals)
	if err != nil || !ok {
		return "", err
	}
	t, perr := time.Parse(time.RFC3339, v)
	if perr != nil {
		return "", messageQueryErr("%s must be an RFC 3339 time, for example 2026-10-18T00:00:00Z", name)
	}
	return timefmt.Bound(t), nil // no suffix: the stored shapes are mixed, and a prefix sorts before every one of them at that instant
}

// ParseMessageQuery validates the raw parameters; the error names what was wrong.
func ParseMessageQuery(p MessageQueryParams) (*MessageQuery, error) {
	q := &MessageQuery{}
	var err error
	if q.Text, err = messageText("q", p.Q, MessageQueryMaxTextLen); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, v := range p.From {
		if querypage.HasControl(v) {
			return nil, messageQueryErr("from has a value over 200 characters or with control characters")
		}
		for _, part := range strings.Split(v, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				return nil, messageQueryErr("from has an empty value")
			}
			if len(part) > 200 {
				return nil, messageQueryErr("from has a value over 200 characters or with control characters")
			}
			if l := strings.ToLower(part); !seen[l] {
				seen[l] = true
				q.From = append(q.From, l)
			}
		}
	}
	if len(q.From) > messageQueryMaxValues {
		return nil, messageQueryErr("from has more than %d values", messageQueryMaxValues)
	}
	if v, _, _ := messageSingle("all_words", p.AllWords); v == "1" && q.Text != "" {
		terms := longestFirst(SearchTerms(q.Text))
		q.Text, q.Also = terms[0], terms[1:]
	}
	if q.Mentions, err = messageText("mentions", p.Mentions, 200); err != nil {
		return nil, err
	}
	if v, ok, ferr := messageSingle("for_subscriber", p.ForSubscriber); ferr != nil {
		return nil, ferr
	} else if ok {
		v = strings.TrimSpace(v)
		if v == "" || len(v) > 200 || querypage.HasControl(v) {
			return nil, messageQueryErr("for_subscriber must name a member, at most 200 characters, without control characters")
		}
		q.ForSubscriber = v
	}
	if q.Since, err = messageTime("since", p.Since); err != nil {
		return nil, err
	}
	if q.Until, err = messageTime("until", p.Until); err != nil {
		return nil, err
	}
	if v, ok, serr := messageSingle("sort", p.Sort); serr != nil {
		return nil, serr
	} else if ok {
		switch v {
		case "newest":
		case "oldest":
			q.Oldest = true
		default:
			return nil, messageQueryErr("unknown sort %s (newest or oldest)", v)
		}
	}
	q.Limit = MessageQueryDefaultLimit
	if v, ok, serr := messageSingle("limit", p.Limit); serr != nil {
		return nil, serr
	} else if ok {
		n := 0
		if _, scanErr := fmt.Sscanf(v, "%d", &n); scanErr != nil || fmt.Sprint(n) != v || n < 1 || n > MessageQueryMaxLimit {
			return nil, messageQueryErr("limit must be a whole number from 1 to %d", MessageQueryMaxLimit)
		}
		q.Limit = n
	}
	// What a cursor is tied to: every filter and the sort (not the limit, nor the cursor itself).
	fp := sha256.New()
	fmt.Fprintf(fp, "%s|%v|%s|%s|%s|%v|%s|%v", q.Text, q.From, q.Mentions, q.Since, q.Until, q.Oldest, q.ForSubscriber, q.Also)
	q.finger = hex.EncodeToString(fp.Sum(nil))[:16]
	if v, ok, serr := messageSingle("cursor", p.Cursor); serr != nil {
		return nil, serr
	} else if ok {
		c, cerr := decodeMessageCursor(v)
		if cerr != nil {
			return nil, messageQueryErr("cursor is not one this server gave")
		}
		if c.Finger != q.finger {
			return nil, messageQueryErr("cursor was made for other filters or another sort")
		}
		q.cursor = c
	}
	return q, nil
}

// MessageQueryResult is one page, in the query's order. Total is every message that matches, whatever the page; Truncated says the scan
// stopped at its bound, so the total and the pages are those of what it read.
type MessageQueryResult struct {
	Messages   []Message
	Total      int
	NextCursor string // the page after the last message, when there is one
	PrevCursor string // the page before the first message, when there is one
	Truncated  bool
}

func (q *MessageQuery) shown(s string) string {
	if q.Shown == nil || s == "" {
		return s
	}
	return q.Shown(s)
}

// QueryMessages runs q. The messages the time bounds leave are read once, in the query's order (bounded), each is tested, and the
// page is cut out of the matches around the cursor.
func (s *Store) QueryMessages(ctx context.Context, q *MessageQuery) (*MessageQueryResult, error) {
	var mentionID, mentionTitle string
	var numbered map[string]bool
	if q.Mentions != "" {
		mentionID, mentionTitle = q.Mentions, q.Mentions
		if subs, err := s.ListSubscribers(ctx, q.Project); err == nil {
			for _, sub := range subs {
				if strings.EqualFold(sub.SubscriberID, q.Mentions) || strings.EqualFold(sub.JobTitle, q.Mentions) {
					mentionID, mentionTitle = sub.SubscriberID, sub.JobTitle
					break
				}
			}
		}
		numbered = s.numberedNames(ctx, s.reader(), q.Project)
	}
	var allowed map[int64]bool // the member's list (ReadSetIDs): a message outside it matches nothing
	if q.ForSubscriber != "" {
		ids, err := s.ReadSetIDs(ctx, q.Project, q.ForSubscriber)
		if err != nil {
			return nil, err
		}
		allowed = make(map[int64]bool, len(ids))
		for _, id := range ids {
			allowed[id] = true
		}
	}
	where, args := q.boardWhere()
	if q.Since != "" {
		where = append(where, "m.created_at >= ?")
		args = append(args, q.Since)
	}
	if q.Until != "" {
		where = append(where, "m.created_at < ?")
		args = append(args, q.Until)
	}
	if q.NoSystem {
		where = append(where, "COALESCE(m.is_system, 0) = 0")
	}
	dir := "DESC"
	if q.Oldest {
		dir = "ASC"
	}
	if q.sqlTextOnly(allowed) {
		return s.queryTextByIDs(ctx, q, where, args, dir)
	}
	rows, err := s.reader().QueryxContext(ctx, listMessagesSelect+" WHERE "+strings.Join(where, " AND ")+" ORDER BY m.id "+dir, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	pg := q.pager()
	res := &MessageQueryResult{}
	scannedRows, scannedBytes := 0, 0
	for rows.Next() {
		var m Message
		if err := rows.StructScan(&m); err != nil {
			return nil, err
		}
		if scannedRows++; scannedRows > messageScanRows || scannedBytes+len(m.Content) > messageScanBytes {
			res.Truncated = true
			break
		}
		scannedBytes += len(m.Content)
		if allowed != nil && !allowed[m.ID] {
			continue
		}
		if q.matches(m, mentionID, mentionTitle, numbered) {
			pg.Add(m)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	q.fill(res, pg)
	return res, nil
}

// pager is the page cutter around the query's cursor, in the query's order.
func (q *MessageQuery) pager() *querypage.Pager[Message] {
	pg := &querypage.Pager[Message]{Limit: q.Limit}
	if q.cursor != nil {
		cur := q.cursor.ID
		pg.Prev = q.cursor.Prev
		pg.After = func(m Message) bool { // the message comes after the cursor in the query's order
			if q.Oldest {
				return m.ID > cur
			}
			return m.ID < cur
		}
		pg.AtCursor = func(m Message) bool { return m.ID == cur }
	}
	return pg
}

// fill sets the result's page, total and cursors from a finished pager.
func (q *MessageQuery) fill(res *MessageQueryResult, pg *querypage.Pager[Message]) {
	res.Total = pg.Total
	res.Messages = pg.Page
	if res.Messages == nil {
		res.Messages = []Message{}
	}
	if pg.HasNext() {
		res.NextCursor = messageCursor{Finger: q.finger, ID: pg.Page[len(pg.Page)-1].ID}.encode()
	}
	if pg.HasPrev() {
		res.PrevCursor = messageCursor{Finger: q.finger, ID: pg.Page[0].ID, Prev: true}.encode()
	}
}

// sqlTextOnly says the query is a plain text search that needs only each message's id and text: no sender, mention or member list, and
// no redaction (a tunneled viewer matches on the redacted text, which only Go computes).
func (q *MessageQuery) sqlTextOnly(allowed map[int64]bool) bool {
	return q.Text != "" && len(q.From) == 0 && q.Mentions == "" && allowed == nil && q.Shown == nil
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// queryTextByIDs answers a plain text search by reading only each message's id and text, in the query's order, and keeping the ids that match: the same match, the same caps and the same Truncated as the scan of whole rows
// below (the match is textHasFold, the Go match itself, so no case is left to the scan: a NUL byte, a folded letter or a needle that is not ASCII), without the sender, subscriber and task columns of a whole row. The page's rows are read
// after, by id (pageOfIDs). v2.0.2 answered this with LIKE in three passes over the text and was about twice as slow as v2.0.1's scan at 800 bytes a message, one pass was still 1.9 times slower through the server
// (the driver's page reads); a single read of the text in rowid order is the v2.0.1 shape and measured against it (#9744).
func (s *Store) queryTextByIDs(ctx context.Context, q *MessageQuery, where []string, args []any, dir string) (*MessageQueryResult, error) {
	// The index (when it is ready) narrows an ASCII needle only: its case folding and LIKE's are ASCII, and Go's match folds more.
	if asciiNeedle(q.Text) && asciiNeedle(strings.Join(q.Also, "")) {
		if res, ok, err := s.queryTextViaIndex(ctx, q, where, args, dir); err != nil || ok {
			return res, err
		}
	}
	rows, err := s.reader().QueryContext(ctx, "SELECT m.id, m.content FROM board_messages m WHERE "+strings.Join(where, " AND ")+" ORDER BY m.id "+dir, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	truncated := false
	scannedRows, scannedBytes := 0, 0
	for rows.Next() {
		var id int64
		var content string
		if err := rows.Scan(&id, &content); err != nil {
			return nil, err
		}
		if scannedRows++; scannedRows > messageScanRows || scannedBytes+len(content) > messageScanBytes {
			truncated = true
			break
		}
		scannedBytes += len(content)
		if q.textMatches(content) {
			ids = append(ids, id)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	res, err := s.pageOfIDs(ctx, q, ids)
	if err != nil {
		return nil, err
	}
	res.Truncated = truncated
	return res, nil
}

// asciiNeedle is true when every byte of the needle is ASCII.
func asciiNeedle(text string) bool {
	for i := 0; i < len(text); i++ {
		if text[i] >= 0x80 {
			return false
		}
	}
	return true
}

// pageOfIDs makes the reply of a search from the ids of the messages that match, in the query's order: the page's rows are read and the
// totals and cursors come from the ids.
func (s *Store) pageOfIDs(ctx context.Context, q *MessageQuery, ids []int64) (*MessageQueryResult, error) {
	pg := q.pager()
	for _, id := range ids {
		pg.Add(Message{ID: id})
	}
	byID := make(map[int64]Message, len(pg.Page))
	for i := 0; i < len(pg.Page); i += 500 {
		end := min(i+500, len(pg.Page))
		marks, in := make([]string, 0, end-i), make([]any, 0, end-i)
		for _, m := range pg.Page[i:end] {
			marks, in = append(marks, "?"), append(in, m.ID)
		}
		var rows []Message
		if err := s.reader().SelectContext(ctx, &rows, listMessagesSelect+" WHERE m.id IN ("+strings.Join(marks, ",")+")", in...); err != nil {
			return nil, err
		}
		for _, m := range rows {
			byID[m.ID] = m
		}
	}
	for i, m := range pg.Page {
		pg.Page[i] = byID[m.ID]
	}
	res := &MessageQueryResult{}
	q.fill(res, pg)
	return res, nil
}

// matches reports whether m passes every filter: the sender, the member it tags, and the text, each as a viewer sees it.
func (q *MessageQuery) matches(m Message, mentionID, mentionTitle string, numbered map[string]bool) bool {
	if len(q.From) > 0 {
		id, title := strings.ToLower(q.shown(m.SubscriberID)), strings.ToLower(q.shown(m.JobTitle))
		ok := false
		for _, f := range q.From {
			ok = ok || f == id || f == title
		}
		if !ok {
			return false
		}
	}
	content := m.Content
	if q.Shown != nil {
		content = q.Shown(content)
	}
	if q.Mentions != "" && !containsExplicitTag(content, mentionID, mentionTitle, numbered) {
		return false
	}
	if q.Text != "" && !q.textMatches(content) {
		return false
	}
	return true
}

// textMatches says the content holds the query's text and every further term (AllWords), case-insensitively.
func (q *MessageQuery) textMatches(content string) bool {
	if !textHasFold(content, q.Text) {
		return false
	}
	for _, t := range q.Also {
		if !textHasFold(content, t) {
			return false
		}
	}
	return true
}

// boardWhere is the board part of the query's WHERE: the set Boards names, or the one Project.
func (q *MessageQuery) boardWhere() ([]string, []any) {
	switch {
	case q.Boards != nil:
		if len(q.Boards) == 0 {
			return []string{"1 = 0"}, nil
		}
		args := make([]any, len(q.Boards))
		for i, b := range q.Boards {
			args[i] = b
		}
		return []string{"m.project IN (?" + strings.Repeat(",?", len(q.Boards)-1) + ")"}, args
	}
	return []string{"m.project = ?"}, []any{q.Project}
}
