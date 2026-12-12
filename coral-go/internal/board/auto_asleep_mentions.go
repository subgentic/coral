package board

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/sqlmarks"
	"github.com/subgentic/coral/internal/timefmt"
)

// Which auto-asleep members a board's messages tag (task #26151). AutoAsleepNeeds asked UnreadTags for each auto-asleep member, and each asked MentionsOf to scan the
// board's messages since that member's last read with instr(lower(content)) and a regexp: 6 to 8 s in every 30 s on a busy live board. It needs only whether the count is
// above zero. autoAsleepTagged answers that for all of a board's auto-asleep members from one scan, and keeps the answer until the board's messages or those members'
// reads move, so an unchanged board is not scanned again. The rules are MentionsOf's and UnreadTags' own: after the last read (by id, the time narrowing as there), not
// Coral's lines or the member's own posts, "@name" or "@title" in any case ending at a word boundary.

// autoAsleepTagCache is each board's last answer and what it was read from.
type autoAsleepTagCache struct {
	mu     sync.Mutex
	boards map[string]autoAsleepTagEntry
}

type autoAsleepTagEntry struct {
	key    string
	tagged map[string]bool
}

// autoAsleepTagScans counts the board scans autoAsleepTagged made (tests: an unchanged board is not scanned again).
var autoAsleepTagScans atomic.Int64

// sqliteLower is SQLite's lower(): ASCII letters only, as MentionsOf's narrowing reads (a member whose name has other letters is matched as there).
func sqliteLower(s string) string {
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

type tagMember struct {
	id       string
	lastRead int64
	since    string // created_at must be after this (MentionsOf's time narrowing)
	needles  []string
	re       *regexp.Regexp
}

// autoAsleepTagged is the set of members (subscriber ids on project) with at least one unread tag, as UnreadTags(...).Total > 0 counts it.
func (s *Store) autoAsleepTagged(ctx context.Context, project string, members []string) (map[string]bool, error) {
	if len(members) == 0 {
		return map[string]bool{}, nil
	}
	want := make(map[string]bool, len(members))
	for _, m := range members {
		want[m] = true
	}
	var subs []struct {
		ID           string `db:"subscriber_id"`
		LastReadID   int64  `db:"last_read_id"`
		JobTitle     string `db:"job_title"`
		SubscribedAt string `db:"subscribed_at"`
	}
	if err := s.reader().SelectContext(ctx, &subs, `SELECT subscriber_id, last_read_id, job_title, subscribed_at FROM board_subscribers WHERE project = ?`, project); err != nil {
		return nil, err
	}
	var head struct {
		Max   int64 `db:"max_id"`
		Count int64 `db:"n"`
	}
	if err := s.reader().GetContext(ctx, &head, `SELECT COALESCE(MAX(id), 0) AS max_id, COUNT(*) AS n FROM board_messages WHERE project = ?`, project); err != nil {
		return nil, err
	}
	// The key: the board's messages (a post moves the highest id, a delete the count) and each member's read and names.
	var kb strings.Builder
	fmt.Fprintf(&kb, "%d/%d", head.Max, head.Count)
	sort.Slice(subs, func(i, j int) bool { return subs[i].ID < subs[j].ID })
	var picked []int
	readIDs := map[int64]bool{}
	for i, sub := range subs {
		if !want[sub.ID] {
			continue
		}
		picked = append(picked, i)
		fmt.Fprintf(&kb, "\x00%s\x01%d\x01%s\x01%s", sub.ID, sub.LastReadID, sub.JobTitle, sub.SubscribedAt)
		if sub.LastReadID > 0 {
			readIDs[sub.LastReadID] = true
		}
	}
	key := kb.String()
	c := &s.autoAsleepTags
	c.mu.Lock()
	if e, ok := c.boards[project]; ok && e.key == key {
		c.mu.Unlock()
		return e.tagged, nil
	}
	c.mu.Unlock()

	// When each member's last read message was posted (UnreadTags' narrowing).
	readAt := map[int64]string{}
	if len(readIDs) > 0 {
		ids := make([]any, 0, len(readIDs)+1)
		ids = append(ids, project)
		for id := range readIDs {
			ids = append(ids, id)
		}
		var rows []struct {
			ID        int64  `db:"id"`
			CreatedAt string `db:"created_at"`
		}
		if err := s.reader().SelectContext(ctx, &rows, `SELECT id, created_at FROM board_messages WHERE project = ? AND id IN (`+sqlmarks.Marks(len(ids)-1)+`)`, ids...); err != nil {
			return nil, err
		}
		for _, r := range rows {
			readAt[r.ID] = r.CreatedAt
		}
	}
	var ms []tagMember
	minRead, minSince := int64(-1), ""
	for _, i := range picked {
		sub := subs[i]
		since, _ := time.Parse(time.RFC3339, sub.SubscribedAt)
		since = since.Add(-time.Second)
		if at, ok := readAt[sub.LastReadID]; ok {
			if t, err := time.Parse(time.RFC3339, at); err == nil && t.After(since) {
				since = t.Add(-time.Second)
			}
		}
		m := tagMember{id: sub.ID, lastRead: sub.LastReadID, since: since.UTC().Format(timefmt.Layout)}
		terms := []string{regexp.QuoteMeta(sub.ID)}
		m.needles = []string{sqliteLower("@" + sub.ID)}
		if sub.JobTitle != "" {
			terms = append(terms, regexp.QuoteMeta(sub.JobTitle))
			m.needles = append(m.needles, sqliteLower("@"+sub.JobTitle))
		}
		m.re = regexp.MustCompile(`(?i)(^|[^\p{L}\p{N}])@(` + strings.Join(terms, "|") + `)($|[^\p{L}\p{N}])`)
		ms = append(ms, m)
		if minRead < 0 || m.lastRead < minRead {
			minRead = m.lastRead
		}
		if minSince == "" || m.since < minSince {
			minSince = m.since
		}
	}
	tagged := map[string]bool{}
	if len(ms) > 0 {
		autoAsleepTagScans.Add(1)
		// One scan for every member: after the earliest read, the rest decided per member below. A tag has an "@" in it.
		var rows []struct {
			ID        int64  `db:"id"`
			Sender    string `db:"subscriber_id"`
			CreatedAt string `db:"created_at"`
			Content   string `db:"content"`
		}
		if err := s.reader().SelectContext(ctx, &rows, `SELECT id, subscriber_id, created_at, content FROM board_messages
			WHERE project = ? AND id > ? AND created_at > ? AND COALESCE(is_system, 0) = 0
			  AND subscriber_id NOT IN ('Coral Task Queue', 'Coral Health Monitor', 'Coral') AND instr(content, '@') > 0
			ORDER BY id`, project, minRead, minSince); err != nil {
			return nil, err
		}
		left := len(ms)
		for _, r := range rows {
			lower := sqliteLower(r.Content)
			for _, m := range ms {
				if tagged[m.id] || r.ID <= m.lastRead || r.CreatedAt <= m.since || r.Sender == m.id {
					continue
				}
				hit := false
				for _, n := range m.needles {
					if strings.Contains(lower, n) {
						hit = true
						break
					}
				}
				if hit && m.re.MatchString(r.Content) {
					tagged[m.id] = true
					left--
				}
			}
			if left == 0 {
				break
			}
		}
	}
	c.mu.Lock()
	if c.boards == nil {
		c.boards = map[string]autoAsleepTagEntry{}
	}
	c.boards[project] = autoAsleepTagEntry{key: key, tagged: tagged}
	c.mu.Unlock()
	return tagged, nil
}
