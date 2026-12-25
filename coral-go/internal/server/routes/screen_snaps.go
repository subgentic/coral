package routes

import (
	"context"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/lrucache"
	"github.com/subgentic/coral/internal/safego"
)

// screenSnaps lets read-only pollers share one capture of an agent's terminal for
// screenSnapTTL (#3887). The agent poll's 200-line capture was most of Coral's capture-pane
// processes under two dashboard tabs (122 of 175 in 80 s, QA's #3851 census): every tab
// polling an agent captured it separately. Only read-only pollers opt in. Prompt answers,
// pastes and auto-accept read the screen fresh, because they act on what it shows.
type screenSnaps struct {
	mu        sync.Mutex
	m         lrucache.Cache[string, *screenSnap] // in the order the captures started: the oldest is the first to go
	floorTest atomic.Int64                        // the handler's test floor (sizeSessionCaches copies it here)
}

// screenSnapTTL is how long one capture answers the read-only pollers (a var for tests): the
// dashboard's poll interval, so a poll shows the screen at most one interval older than before.
var screenSnapTTL = 2 * time.Second

// screenSnapTimeout bounds a shared capture. It runs on its own context, not the first poller's
// request: a poller that gives up must not leave the others an empty screen for screenSnapTTL.
var screenSnapTimeout = 2 * time.Second

// screenSnapsMax is the least the map holds, and screenSnapsPerAgent what one agent needs of it: a capture is kept under its output stamp, so a working agent leaves a few behind in the minute they
// are kept. The map is sized for the agents there are (sizeFor) and its oldest capture goes when it is full: it started over at 512 before (task #29009).
const (
	screenSnapsMax      = 512
	screenSnapsPerAgent = 8
)

// sizeFor makes room for that many agents' captures.
func (c *screenSnaps) sizeFor(agents int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.m.Configure(cacheFloor(screenSnapsMax, &c.floorTest), screenSnapsPerAgent)
	c.m.SizeFor(agents)
}

// screenSnapKeep: a capture older than this is dropped when a new one is stored, so a stopped
// session's last screen doesn't stay in memory (Security's note on #3887).
const screenSnapKeep = time.Minute

type screenSnap struct {
	at   time.Time
	done chan struct{}
	out  string
	err  error
}

// capture returns the last lines of the named terminal and when that capture started: a
// capture started in the last screenSnapTTL, or a new one from fetch. One capture at a time per
// terminal; a poller that comes while one is under way waits for it, up to its own ctx. A
// failed capture is not kept.
func (c *screenSnaps) capture(ctx context.Context, name string, lines int, now time.Time, fetch func(context.Context) (string, error)) (string, time.Time, error) {
	key := name + "\x00" + strconv.Itoa(lines)
	c.mu.Lock()
	c.m.Configure(cacheFloor(screenSnapsMax, &c.floorTest), screenSnapsPerAgent)
	e, ok := c.m.Peek(key)
	if !ok || now.Sub(e.at) >= screenSnapTTL {
		c.m.Delete(key) // its new capture is the newest
		c.m.DropOldestWhile(func(_ string, old *screenSnap) bool { return now.Sub(old.at) >= screenSnapKeep })
		e = &screenSnap{at: now, done: make(chan struct{})}
		c.m.Put(key, e)
		go func() {
			defer safego.Recover("server/routes/screen_snaps:61")
			fctx, cancel := context.WithTimeout(context.Background(), screenSnapTimeout)
			defer cancel()
			e.out, e.err = fetch(fctx)
			if e.err != nil {
				c.mu.Lock()
				if cur, ok := c.m.Peek(key); ok && cur == e {
					c.m.Delete(key)
				}
				c.mu.Unlock()
			}
			close(e.done)
		}()
	}
	c.mu.Unlock()
	select {
	case <-e.done:
		return e.out, e.at, e.err
	case <-ctx.Done():
		return "", time.Time{}, ctx.Err()
	}
}
