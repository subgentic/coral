package routes

import (
	"context"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/cloud"
)

// The cross-team list read for its count alone (#18623): the dashboard asks GET /api/team-artifacts?...&limit=1 on its first load (the Inbox's counts) and again on each tick, and every ask walked every team's
// rows, merged them and filtered them to answer one number. The whole answer is kept per (artifacts revision, query, who is asking) for a few seconds: a write that moves the revision (an upload, a tag, a
// send, a delete) is a new key, and the seconds are the last word for what does not move it (new comments, the settings that mute a kind, a file taken off the disk), as for the per-team list (teamItemsTTL).
const (
	allCountTTL     = 5 * time.Second
	allCountEntries = 32
)

type allCountKey struct {
	rev      uint64
	query    string
	person   string
	owner    bool  // sees the private marks
	key      bool  // the Operator's own or a key's call: the comment news and kinds apply
	tunneled bool  // a Hub viewer's rows are redacted
	uploads  int64 // the upload folder's own modification time: an agent without a team that got its first folder moves it, whether or not a route noted the revision (task #26161)
}

type allCountEntry struct {
	key  allCountKey
	at   time.Time
	resp map[string]any // read-only: only ever marshalled
}

type allCountCache struct {
	mu                        sync.Mutex
	entries                   []*allCountEntry              // newest first
	building                  map[allCountKey]chan struct{} // the asks being built now, by key without the revision
	refreshWait, headersAfter time.Duration                 // a test's own waits; 0 is the constants
}

// countKeyFor is the key of a request, and whether it is a page of rows (anything but the count-only ask: one row, the first page). The query holds the limit, offset and cursor, so each page is its own ask.
// A count-only answer may be handed out stale while one refresh builds the next; a page of rows is kept only fresh (this revision, within allCountTTL, task #26161: an unchanged poll of the Inbox's lists
// built the whole merged list again, 100 MB on 22,000 artifacts) and is built, never stale, when it is not.
func countKeyFor(r *http.Request, rev uint64, query string, limit, offset int, cursor bool) (key allCountKey, rows bool) {
	rows = limit != 1 || offset != 0 || cursor
	return allCountKey{rev: rev, query: query, person: openedPersonKey(r), owner: ownerSeesPrivateMarks(r), key: operatorOrKeyCaller(r), tunneled: cloud.Tunneled(r)}, rows
}

// The count never waits on the walk once it has been answered (#25824): the Hub's first-byte budget is 15 s and the dashboard asks every tick, so a revision that moved (an upload, a tag) must not send the next tick
// into a full walk of every team and upload folder. An answer older than its revision or TTL is still handed out (up to allCountStaleMax old) while ONE refresh builds the new one in the background; and when
// nothing was ever kept (the first ask after a start) the asks that arrive together share one build instead of each walking.
const allCountStaleMax = 2 * time.Minute

// allCountRefreshWait is how long an ask that has a stale answer waits for the refresh before it hands the stale one out: a write shows at once on a small tree, and no tick waits on a walk. allListHeadersAfter is
// how long a build of the list may run before its status and headers are sent. A test sets the cache's own refreshWait and headersAfter instead.
const (
	allCountRefreshWait = 100 * time.Millisecond
	allListHeadersAfter = time.Second
)

func (c *allCountCache) refreshAfter() time.Duration {
	if c.refreshWait > 0 {
		return c.refreshWait
	}
	return allCountRefreshWait
}

func (c *allCountCache) headersWait() time.Duration {
	if c.headersAfter > 0 {
		return c.headersAfter
	}
	return allListHeadersAfter
}

// lastKey is the key without the revision: what the latest kept answer is looked up by.
func (k allCountKey) lastKey() allCountKey { k.rev = 0; return k }

type countState int

const (
	countNone  countState = iota // nothing kept for this ask
	countFresh                   // this revision, within allCountTTL
	countStale                   // an older revision or past the TTL, within allCountStaleMax
)

func (c *allCountCache) get(k allCountKey, now time.Time) (map[string]any, countState) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, e := range c.entries { // newest first
		if e.key.lastKey() != k.lastKey() {
			continue
		}
		age := now.Sub(e.at)
		switch {
		case e.key == k && age <= allCountTTL:
			return e.resp, countFresh
		case age <= allCountStaleMax:
			return e.resp, countStale
		}
		return nil, countNone
	}
	return nil, countNone
}

func (c *allCountCache) put(k allCountKey, at time.Time, resp map[string]any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	kept := c.entries[:0:0]
	for _, e := range c.entries {
		if e.key.lastKey() != k.lastKey() { // the new answer replaces the older one of the same ask
			kept = append(kept, e)
		}
	}
	c.entries = append([]*allCountEntry{{key: k, at: at, resp: resp}}, kept...)
	if len(c.entries) > allCountEntries {
		c.entries = c.entries[:allCountEntries]
	}
}

// begin says whether the caller builds the answer for k (the leader) or another build of it is running: done closes when that build has finished. The leader must call finish.
func (c *allCountCache) begin(k allCountKey) (leader bool, done <-chan struct{}) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if ch, ok := c.building[k.lastKey()]; ok {
		return false, ch
	}
	if c.building == nil {
		c.building = map[allCountKey]chan struct{}{}
	}
	ch := make(chan struct{})
	c.building[k.lastKey()] = ch
	return true, ch
}

func (c *allCountCache) finish(k allCountKey) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if ch, ok := c.building[k.lastKey()]; ok {
		delete(c.building, k.lastKey())
		close(ch)
	}
}

// maxAllListBuilds is how many builds of the cross-team list run at once (task #26161): each holds a copy of every row while it runs (100 to 150 MB on 22,000 artifacts), and the dashboard asks several
// queries at once, so the process's resident memory was the sum of them (task #26153: 18 requests in flight took 63 MB to 858 MB). The asks beyond it wait for a slot and are answered in turn.
const maxAllListBuilds = 2

// listGate lets at most max builds run; the zero value allows maxAllListBuilds. A test sets max before the first use.
type listGate struct {
	once    sync.Once
	max     int
	slots   chan struct{}
	waiting atomic.Int32 // the asks now waiting for a slot
}

// acquire waits for a slot and returns what gives it back, or false when ctx ended first.
func (g *listGate) acquire(ctx context.Context) (release func(), ok bool) {
	g.once.Do(func() {
		if g.max <= 0 {
			g.max = maxAllListBuilds
		}
		g.slots = make(chan struct{}, g.max)
	})
	g.waiting.Add(1)
	defer g.waiting.Add(-1)
	select {
	case g.slots <- struct{}{}:
		return func() { <-g.slots }, true
	case <-ctx.Done():
		return nil, false
	}
}
