package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/runtimestats"
)

// Every /ws/coral connection used to rebuild the session list on its own tick
// (tmux discovery, a dozen queries, per-agent log and transcript reads) and
// then marshal every local and remote session to diff it against what it sent
// last. With several tabs, popouts and hub pollers connected, all of that ran
// once per client per tick. wsTickCache builds and serializes once and every
// connection diffs the shared result by comparing strings.

// wsListMaxAge bounds how old a shared part may be. It is well under the 5s
// tick and the 1s remote-change debounce, so a client never sees data older
// than it would have built itself on a slightly earlier tick.
//
// It is atomic only so a test can shorten it with a matching poll interval and check the same sharing in a fraction of the time (#4914): the
// server's connection goroutines are not waited for at shutdown, so a plain var restored by the test would race with their last read. The
// server never changes it.
var wsListMaxAgeNs atomic.Int64

// wsListMaxAgeDefault is the production age; tests read it where package-level vars are initialised (before init runs).
const wsListMaxAgeDefault = 750 * time.Millisecond

func init() { wsListMaxAgeNs.Store(int64(wsListMaxAgeDefault)) }

func wsListMaxAge() time.Duration { return time.Duration(wsListMaxAgeNs.Load()) }

// wsListBuildTimeout bounds a shared build, which no longer runs under any one
// client's request context.
const wsListBuildTimeout = 30 * time.Second

// wsTick is one tick's data for every connection. It is read-only once
// published: connections only read the maps and encode them.
type wsTick struct {
	artifactsRev  map[string]uint64
	artifactsJSON string
	inboxRev      map[string]string // the Inbox's change signatures, one per Needs you list (task #24634, ws_inbox_rev.go)
	inboxJSON     string
	msgsRev       map[string]uint64 // each board's message counter (task #25540): an open Board panel reads when its board's moved
	msgsJSON      string
	sessions      []map[string]any  // the coral_update list: local, then remote
	current       map[string]string // diff key -> serialized entry
	byKey         map[string]map[string]any
	servers       []background.RemoteServerStatus
	hasRemotes    bool
	serversJSON   string
	activeRuns    []map[string]any
	runsJSON      string
	// The boards' goals briefs (#7116): the boards that have goals, with how many are open and their change counter, and the totals; empty when no board has any (nothing is added to a frame then).
	goals     map[string]board.GoalsBrief
	goalsJSON string
	goalsOpen int
	goalsSeq  int64
	// The newest goalEventsWindow goal events of each board that has goals (#7355): ids, a kind and the counter value, no text. Each connection takes the ones above the counter it last saw.
	goalEvents map[string][]board.GoalEvent
	// goalScope, when set, is the only boards a connection is told goal events and gaps for (an agent's socket: its own board); nil is every board.
	goalScope map[string]bool
}

// goalEventsWindow is how many goal events of a board a tick carries: one more than a frame may send (goalEventsPerFrame), so a window that is full says there were more than a frame can hold.
// goalEventsPerFrame is the most goal events one frame carries; past that, or when events are missing, the frame says goal_events_gap and the page refetches.
const (
	goalEventsWindow        = 51
	goalEventsPerFrame      = 50
	forReviewEventsPerFrame = 50 // the for-review events one frame carries (#15996); more is a gap
)

// wsLocalPart is this server's sessions and job runs, serialized.
type wsLocalPart struct {
	artifactsRev  map[string]uint64
	artifactsJSON string
	inboxRev      map[string]string
	inboxJSON     string
	msgsRev       map[string]uint64
	msgsJSON      string
	unreadFor     string // the msgsJSON the rows' board_unread is as of: a counters pass whose msgsJSON differs refreshes it (#29265)
	builtAt       time.Time
	kickGen       uint64 // wsTickCache.kickGen when the build started
	hasRemotes    bool   // whether entries carry server: "local"
	err           error
	sessions      []map[string]any
	keys          []string // diff key per session; "" is sent but not diffed
	serialized    []string
	activeRuns    []map[string]any
	runsJSON      string
	goals         map[string]board.GoalsBrief
	goalsJSON     string
	goalEvents    map[string][]board.GoalEvent // the window of the boards with goals (#7355)
	reused        int                          // rows whose serialized form came from the previous tick (#4308)
}

// wsRemotePart is the hub's remote view, serialized.
type wsRemotePart struct {
	builtAt     time.Time
	gen         uint64
	genOK       bool
	snap        background.RemoteSnapshot
	sessions    []map[string]any // remote sessions that have a feed key
	keys        []string
	serialized  []string
	serversJSON string
}

type wsTickCache struct {
	mu       sync.Mutex
	local    *wsLocalPart
	remote   *wsRemotePart
	tick     *wsTick
	tickFrom [2]any           // the parts tick was assembled from
	building chan struct{}    // closed when the build in progress finishes
	kickGen  uint64           // bumped by kickWS: a local part from before it is stale
	unreadMu sync.Mutex       // one refresh of the rows' board_unread at a time (#29265)
	gapUntil time.Time        // a paced kick waits until this: the end of the last local rebuild plus as long as it took (#29007)
	now      func() time.Time // the clock the gap is read from; nil: time.Now (a test gives its own, task #29271)
}

// clock is the time the gap is measured by.
func (c *wsTickCache) clock() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

// remoteGeneration reports the remote hub's change counter, if it has one.
func (h *SessionsHandler) remoteGeneration() (uint64, bool) {
	if h.remoteAgents == nil {
		return 0, true
	}
	if g, ok := h.remoteAgents.(interface{ Generation() uint64 }); ok {
		return g.Generation(), true
	}
	return 0, false
}

// sharedWSTick returns the data for one /ws/coral tick, reusing parts that
// are fresh: the local part for wsListMaxAge, the remote part while it is
// that young and the hub has not signalled a change since it was taken.
func (h *SessionsHandler) sharedWSTick(r *http.Request) (*wsTick, error) {
	c := &h.wsList
	for {
		gen, genOK := h.remoteGeneration()
		c.mu.Lock()
		remoteFresh := c.remote != nil && genOK && c.remote.genOK && c.remote.gen == gen && time.Since(c.remote.builtAt) < wsListMaxAge()
		localFresh := c.local != nil && c.local.kickGen == c.kickGen && time.Since(c.local.builtAt) < wsListMaxAge()
		if remoteFresh && localFresh && c.local.hasRemotes == c.remote.snap.Configured() {
			if c.tick == nil || c.tickFrom != [2]any{c.local, c.remote} {
				c.tick = assembleWSTick(c.local, c.remote)
				c.tickFrom = [2]any{c.local, c.remote}
			}
			tick, err := c.tick, c.local.err
			c.mu.Unlock()
			return tick, err
		}
		if wait := c.building; wait != nil {
			c.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-r.Context().Done():
				return nil, r.Context().Err()
			}
		}
		done := make(chan struct{})
		c.building = done
		local, remote, kickGen := c.local, c.remote, c.kickGen
		c.mu.Unlock()
		return h.buildSharedWSTick(r, done, local, remote, !localFresh, !remoteFresh, gen, genOK, kickGen)
	}
}

// buildSharedWSTick rebuilds the stale parts and publishes the tick. However
// it exits, the build it claimed (done) is released and waiting connections
// wake up: otherwise one panic during a build would block every /ws/coral
// connection for good. A panic is logged and returned as an error, and nothing
// is published, so the previous parts stay in place.
func (h *SessionsHandler) buildSharedWSTick(r *http.Request, done chan struct{}, local *wsLocalPart, remote *wsRemotePart, localStale, remoteStale bool, gen uint64, genOK bool, kickGen uint64) (tick *wsTick, err error) {
	c := &h.wsList
	published := false
	rebuilt, tookFor := false, time.Duration(0)
	defer func() {
		if p := recover(); p != nil {
			slog.Error("ws/coral session list build panicked", "panic", p, "stack", string(debug.Stack()))
			tick, err = nil, fmt.Errorf("session list build panicked: %v", p)
		}
		if !published {
			c.mu.Lock()
			if c.building == done {
				c.building = nil
			}
			c.mu.Unlock()
			close(done)
		}
	}()

	if remoteStale {
		remote = h.buildWSRemotePart(gen, genOK)
	}
	if localStale || local.hasRemotes != remote.snap.Configured() {
		// The server's first build (no part yet: the page that opened at start, or the first after a relaunch) takes the HTTP list's fast path: cold rows'
		// log, transcript and screen reads are warmed in the background, and their full rows follow as a coral_diff when the warm-up ends (kickIfWarm). Built
		// in full, the first message waited on every agent's reads: 430 ms with 30 awake agents, 3.3 s with 150 (task #26922).
		buildStart := c.clock()
		local = h.buildWSLocalPartMode(r, remote.snap.Configured(), local, local == nil)
		local.kickGen = kickGen // a kick during this build leaves it stale for the next request
		rebuilt, tookFor = true, c.clock().Sub(buildStart)
	}
	local = h.withCurrentMessageCounters(local)

	c.mu.Lock()
	if rebuilt {
		c.gapUntil = c.clock().Add(min(tookFor, wsKickMaxGap))
	}
	c.local, c.remote, c.building = local, remote, nil
	c.tick = assembleWSTick(local, remote)
	c.tickFrom = [2]any{local, remote}
	tick = c.tick
	c.mu.Unlock()
	published = true
	close(done)
	return tick, local.err
}

// buildWSLocalPart builds this server's part of the list. prev is the part built before it (nil for
// the first): a row that comes out exactly as it did then keeps the string it was serialized to
// (#4308). The row is still built from scratch every tick, from every input, so nothing can go stale;
// what is skipped is json.Marshal of a row that did not change, the largest allocator of a tick.
// "Exactly as it did" is sameJSONValue over the whole built row: any value that is not a type it
// knows counts as changed, and the row is serialized again.
func (h *SessionsHandler) buildWSLocalPart(r *http.Request, hasRemotes bool, prev *wsLocalPart) *wsLocalPart {
	return h.buildWSLocalPartMode(r, hasRemotes, prev, false)
}

// buildWSLocalPartMode is buildWSLocalPart; fast builds the rows as the HTTP list does (more than 8 awake agents: cold rows enrichment_pending, warmed in the
// background) and asks for a kick when that warm-up ends (task #26922).
func (h *SessionsHandler) buildWSLocalPartMode(r *http.Request, hasRemotes bool, prev *wsLocalPart, fast bool) *wsLocalPart {
	if h.wsBuildHook != nil {
		h.wsBuildHook()
	}
	runtimestats.CountRebuild() // the minute's rebuilds per second (#29003)
	unreadFor := ""             // the message counters as they were before the rows' unread counts were read: a post after that moves them on
	if h.bs != nil {
		b, _ := json.Marshal(h.bs.MessageRevisions())
		unreadFor = string(b)
	}
	ctx, cancel := context.WithTimeout(context.Background(), wsListBuildTimeout)
	defer cancel()
	sessions, err := h.buildSessionListForWSMode(r.Clone(ctx), !fast)
	if fast && err == nil {
		for _, s := range sessions {
			if pending, _ := s["enrichment_pending"].(bool); pending {
				h.warmKick.Store(true)
				h.kickIfWarm() // the warm-up may already be over
				break
			}
		}
	}
	p := &wsLocalPart{hasRemotes: hasRemotes, err: err, sessions: sessions, unreadFor: unreadFor}
	var before map[string]int // key -> index in prev
	if prev != nil && prev.err == nil && err == nil {
		before = make(map[string]int, len(prev.keys))
		for i, k := range prev.keys {
			if k != "" {
				before[k] = i
			}
		}
	}
	for _, s := range sessions {
		if hasRemotes {
			s["server"] = "local"
		}
		key := ""
		if sid, ok := s["session_id"].(string); ok && sid != "" {
			key = sid
		} else if name, ok := s["name"].(string); ok {
			key = name
		}
		serialized := ""
		if key != "" {
			if i, ok := before[key]; ok && sameJSONValue(prev.sessions[i], s) {
				serialized = prev.serialized[i]
				p.reused++
			} else {
				b, _ := json.Marshal(s)
				serialized = string(b)
			}
		}
		p.keys = append(p.keys, key)
		p.serialized = append(p.serialized, serialized)
	}
	p.activeRuns = h.getActiveRuns(ctx)
	runs, _ := json.Marshal(p.activeRuns)
	p.runsJSON = string(runs)
	if h.bs != nil { // the goals brief: one indexed read of the boards that have goals, shared by every connection with the tick
		if briefs, err := h.bs.GoalBriefs(ctx); err == nil && len(briefs) > 0 {
			p.goals = briefs
			b, _ := json.Marshal(briefs)
			p.goalsJSON = string(b)
			p.goalEvents = h.goalEventsFor(ctx, briefs, prev)
		}
	}
	if h.bs != nil {
		p.artifactsRev = h.bs.ArtifactRevisions()
		b, _ := json.Marshal(p.artifactsRev)
		p.artifactsJSON = string(b)
	}
	p.inboxRev, p.inboxJSON = h.inboxRevs(ctx, p)
	if h.bs != nil { // the boards' message counters (task #25540): in memory, no read
		p.msgsRev = h.bs.MessageRevisions()
		b, _ := json.Marshal(p.msgsRev)
		p.msgsJSON = string(b)
	}
	p.builtAt = time.Now()
	return p
}

// goalEventsFor is the window of goal events of the boards in briefs (#7355): a board whose counter is the one the previous build saw keeps that build's window (no read), the others are read in one query.
// A read that fails leaves the window empty: the frame then says goal_events_gap, never a wrong event.
func (h *SessionsHandler) goalEventsFor(ctx context.Context, briefs map[string]board.GoalsBrief, prev *wsLocalPart) map[string][]board.GoalEvent {
	out := make(map[string][]board.GoalEvent, len(briefs))
	var stale []string
	for id, b := range briefs {
		if prev != nil && prev.goals != nil {
			if was, ok := prev.goals[id]; ok && was.Seq == b.Seq {
				if ev, kept := prev.goalEvents[id]; kept {
					out[id] = ev
				}
				continue
			}
		}
		stale = append(stale, id)
	}
	if len(stale) > 0 {
		if win, err := h.bs.GoalEventsWindow(ctx, stale, goalEventsWindow); err == nil {
			for id, ev := range win {
				out[id] = ev
			}
		}
	}
	return out
}

func (h *SessionsHandler) buildWSRemotePart(gen uint64, genOK bool) *wsRemotePart {
	p := &wsRemotePart{gen: gen, genOK: genOK, snap: h.remoteSnapshot()}
	encoded := p.snap.SessionsJSON() // encoded once per snapshot, shared with the HTTP list
	for i, s := range p.snap.Sessions {
		srv, _ := s["server"].(string)
		k := background.FeedKey(s)
		if k == "" {
			continue
		}
		b := encoded[i]
		p.sessions = append(p.sessions, s)
		p.keys = append(p.keys, remoteKey(srv, k))
		p.serialized = append(p.serialized, string(b))
	}
	if p.snap.Configured() {
		b, _ := json.Marshal(p.snap.Servers)
		p.serversJSON = string(b)
	}
	p.builtAt = time.Now()
	return p
}

func assembleWSTick(local *wsLocalPart, remote *wsRemotePart) *wsTick {
	n := len(local.sessions) + len(remote.sessions)
	t := &wsTick{
		sessions:      make([]map[string]any, 0, n),
		current:       make(map[string]string, n),
		byKey:         make(map[string]map[string]any, n),
		hasRemotes:    remote.snap.Configured(),
		activeRuns:    local.activeRuns,
		runsJSON:      local.runsJSON,
		serversJSON:   remote.serversJSON,
		goals:         local.goals,
		goalsJSON:     local.goalsJSON,
		goalEvents:    local.goalEvents,
		artifactsRev:  local.artifactsRev,
		artifactsJSON: local.artifactsJSON,
		inboxRev:      local.inboxRev,
		inboxJSON:     local.inboxJSON,
		msgsRev:       local.msgsRev,
		msgsJSON:      local.msgsJSON,
	}
	for _, g := range local.goals {
		t.goalsOpen += g.Open
		if g.Seq > t.goalsSeq {
			t.goalsSeq = g.Seq
		}
	}
	if t.hasRemotes {
		t.servers = remote.snap.Servers
	}
	for i, s := range local.sessions {
		t.sessions = append(t.sessions, s)
		if key := local.keys[i]; key != "" {
			t.current[key] = local.serialized[i]
			t.byKey[key] = s
		}
	}
	for i, s := range remote.sessions {
		t.sessions = append(t.sessions, s)
		t.current[remote.keys[i]] = remote.serialized[i]
		t.byKey[remote.keys[i]] = s
	}
	return t
}

// sameJSONValue reports whether a and b are the same value to json.Marshal: the same types holding
// the same data. It knows the types a session row holds (strings, string pointers, bools, integers, floats compared
// bit for bit so 0 and -0 differ, nil, maps, slices and raw JSON); anything else is "not the same",
// which only costs a Marshal. It allocates nothing.
func sameJSONValue(a, b any) bool {
	switch x := a.(type) {
	case nil:
		return b == nil
	case string:
		y, ok := b.(string)
		return ok && x == y
	case bool:
		y, ok := b.(bool)
		return ok && x == y
	case int:
		y, ok := b.(int)
		return ok && x == y
	case int64:
		y, ok := b.(int64)
		return ok && x == y
	case float64:
		y, ok := b.(float64)
		return ok && math.Float64bits(x) == math.Float64bits(y)
	case *string: // a sleeping row's icon and name color
		y, ok := b.(*string)
		return ok && (x == nil) == (y == nil) && (x == nil || *x == *y)
	case json.RawMessage:
		y, ok := b.(json.RawMessage)
		return ok && bytes.Equal(x, y)
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) || (x == nil) != (y == nil) {
			return false
		}
		for k, v := range x {
			w, ok := y[k]
			if !ok || !sameJSONValue(v, w) {
				return false
			}
		}
		return true
	case map[string]string:
		y, ok := b.(map[string]string)
		if !ok || len(x) != len(y) || (x == nil) != (y == nil) {
			return false
		}
		for k, v := range x {
			if w, ok := y[k]; !ok || v != w {
				return false
			}
		}
		return true
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) || (x == nil) != (y == nil) {
			return false
		}
		for i := range x {
			if !sameJSONValue(x[i], y[i]) {
				return false
			}
		}
		return true
	}
	return false
}

// withCurrentMessageCounters is local with the boards' message counters as they are now: local itself when they have not moved, else a copy that shares every row
// (a published part is never modified). A build reads the counters while it runs; a post that lands after that read, and whose badge-only frame found no part yet, is caught here (#29007).
func (h *SessionsHandler) withCurrentMessageCounters(local *wsLocalPart) *wsLocalPart {
	if h.bs == nil || local == nil {
		return local
	}
	rev := h.bs.MessageRevisions()
	b, _ := json.Marshal(rev)
	if string(b) == local.msgsJSON {
		return local
	}
	nl := *local
	nl.msgsRev, nl.msgsJSON = rev, string(b)
	return &nl
}

// sharedWSBadgeTick is the tick a board post asks for: the last published tick with the message counters as they are now, and no row rebuilt (#29007). ok is false when no
// tick was published yet, or a build is under way (it carries the counters itself), and the caller takes the ordinary path.
func (h *SessionsHandler) sharedWSBadgeTick() (*wsTick, bool) {
	c := &h.wsList
	c.mu.Lock()
	if c.local == nil || c.remote == nil || c.building != nil {
		c.mu.Unlock()
		return nil, false
	}
	if nl := h.withCurrentMessageCounters(c.local); nl != c.local {
		c.local = nl
	}
	need := c.local.unreadFor != c.local.msgsJSON
	c.mu.Unlock()
	if need { // the agent rows' board_unread moves with the post, from one read of the counts, never a rebuild of the rows (#29265)
		h.refreshBoardUnread()
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.local == nil || c.remote == nil || c.building != nil {
		return nil, false
	}
	if c.tick == nil || c.tickFrom != [2]any{c.local, c.remote} {
		c.tick = assembleWSTick(c.local, c.remote)
		c.tickFrom = [2]any{c.local, c.remote}
	}
	return c.tick, true
}

// refreshBoardUnread brings the published part's rows up to the message counters: one counts read for the awake agents, and only the rows whose unread count moved are copied and
// serialized again. Connections that ask together share the read (the second finds the part already current). A read that fails leaves the part as it was, so the next pass tries again.
func (h *SessionsHandler) refreshBoardUnread() {
	c := &h.wsList
	c.unreadMu.Lock()
	defer c.unreadMu.Unlock()
	c.mu.Lock()
	snap := c.local
	c.mu.Unlock()
	if h.bs == nil || snap == nil || snap.unreadFor == snap.msgsJSON {
		return
	}
	next := h.withBoardUnread(snap)
	if next == nil {
		return
	}
	c.mu.Lock()
	if c.local == snap { // a build published meanwhile read the counts itself
		c.local = next
	}
	c.mu.Unlock()
}

// withBoardUnread is local with each awake agent row's board_unread and skipped_send as the board has them now, or nil when the counts could not be read.
func (h *SessionsHandler) withBoardUnread(local *wsLocalPart) *wsLocalPart {
	var names []string
	for _, s := range local.sessions {
		if _, ok := s["board_unread"]; !ok {
			continue
		}
		if n, _ := s["tmux_session"].(string); n != "" {
			names = append(names, n)
		}
	}
	nl := *local
	nl.unreadFor = local.msgsJSON
	if len(names) == 0 {
		return &nl
	}
	ctx, cancel := context.WithTimeout(context.Background(), wsListBuildTimeout)
	defer cancel()
	unread, err := h.bs.GetUnreadCountsForSessions(ctx, names)
	if err != nil {
		return nil
	}
	for i, s := range local.sessions {
		name, _ := s["tmux_session"].(string)
		if name == "" {
			continue
		}
		was, ok := s["board_unread"].(int)
		if !ok || was == unread[name] {
			continue
		}
		if &nl.sessions[0] == &local.sessions[0] { // copy on write: the published part and the ticks built from it stay as they were
			nl.sessions = append([]map[string]any(nil), local.sessions...)
			nl.serialized = append([]string(nil), local.serialized...)
		}
		row := make(map[string]any, len(s))
		for k, v := range s {
			row[k] = v
		}
		row["board_unread"] = unread[name]
		row["skipped_send"] = skippedSendField(name, unread[name])
		nl.sessions[i] = row
		if local.serialized[i] != "" {
			b, _ := json.Marshal(row)
			nl.serialized[i] = string(b)
		}
	}
	return &nl
}

// pacedGap is how long a paced kick still has to wait for the gap after the last rebuild to pass.
func (c *wsTickCache) pacedGap() time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.gapUntil.Sub(c.clock())
}
