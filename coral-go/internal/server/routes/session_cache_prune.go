package routes

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/logparse"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/safego"
)

// sessionCachePruneEvery is how often per-session caches are swept of sessions
// that are no longer live. A session that ends keeps its cached transcript
// (every parsed message) at most this long.
const sessionCachePruneEvery = time.Minute

// sessionCachePruneState throttles pruneSessionCaches; zero value is ready.
type sessionCachePruneState struct {
	last    atomic.Int64 // unix nanos of the last sweep start
	running atomic.Bool
}

// maybePruneSessionCaches starts a background sweep when the last one is older
// than sessionCachePruneEvery. It never blocks the caller.
func (h *SessionsHandler) maybePruneSessionCaches() {
	p := &h.cachePrune
	now := time.Now().UnixNano()
	if now-p.last.Load() < int64(sessionCachePruneEvery) || !p.running.CompareAndSwap(false, true) {
		return
	}
	p.last.Store(now)
	go func() {
		defer safego.Recover("server/routes/session_cache_prune:33")
		defer p.running.Store(false)
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		h.pruneSessionCaches(ctx)
	}()
}

// pruneSessionCaches drops per-session cache entries (parsed transcripts,
// first prompts, transcript warm-up marks) for sessions that are neither
// registered as live (sleeping included), the ancestor a live one resumed from, nor running in
// the terminal backend.
// If either source cannot be read, nothing is dropped.
func (h *SessionsHandler) pruneSessionCaches(ctx context.Context) int {
	live, err := h.ss.GetAllLiveSessions(ctx)
	if err != nil {
		return 0
	}
	h.sizeSessionCaches(len(live))
	keep := make(map[string]bool, len(live))
	for _, s := range live {
		keep[s.SessionID] = true
		// A resumed session's chat reads its ancestor's transcript too (the lineage, Chat):
		// dropping the ancestor made the next poll re-parse it whole, every minute (#3710).
		if a := ptr.Value(s.ResumeFromID); a != "" {
			keep[a] = true
		}
	}
	if h.terminal != nil {
		panes, err := h.terminal.ListSessions(ctx)
		if err != nil {
			return 0
		}
		for _, p := range panes {
			if _, sid := logparse.ParseSessionName(p.SessionName); sid != "" {
				keep[sid] = true
			}
		}
	}
	isLive := func(id string) bool { return keep[id] }

	dropped := 0
	if h.jsonl != nil {
		dropped = h.jsonl.Retain(isLive)
	}
	h.transcriptWarmMu.Lock()
	for id := range h.transcriptWarm {
		if !isLive(id) {
			delete(h.transcriptWarm, id)
			dropped++
		}
	}
	h.transcriptWarmMu.Unlock()
	// The sync.Map memos keyed by session (#3999, the #3994 audit finding 5): the CLI-version
	// lookups already tried and the hook-set revisions.
	dropped += pruneSessionMap(&h.cliVersionTried, isLive)
	dropped += pruneSessionMap(&h.hooksRev, isLive)
	dropped += pruneSessionMap(&h.hooksNoRev, isLive)
	dropped += h.pending.prune(isLive, time.Now()) // tool calls started and never finished (#4602, L6)
	if dropped > 0 {
		slog.Debug("pruned caches of ended sessions", "entries", dropped, "live", len(keep))
	}
	return dropped
}

// sizeSessionCaches makes the per-agent caches hold what that many agents need (task #29009, the 1,000-agent plan's N5): the log status, the poll's captures and shared screens, and the transcript
// reader's last message, current folder and context reset. Each was a fixed size (256 to 4,096) and most emptied completely when full, so past that many agents every entry was rebuilt at once, at
// every pass. Sized for the agents, an entry is built once; and a cache that is still too small (agents launched since the last count) drops only the entry used longest ago. The count is every
// live session, sleeping ones included: an over-count costs a few empty slots.
func (h *SessionsHandler) sizeSessionCaches(agents int) {
	h.screens.floorTest.Store(h.cacheFloorTest.Load())
	if h.cacheFloorTest.Load() > 0 {
		agents = 0 // a test holds the caches at its floor
	}
	if h.cacheAgents.Swap(int64(agents)+1) == int64(agents)+1 { // plus one: zero is "never sized"
		return
	}
	h.logStatusMu.Lock()
	h.logStatusCache.Configure(cacheFloor(logStatusCacheMax, &h.cacheFloorTest), 1)
	h.logStatusCache.SizeFor(agents)
	h.logStatusMu.Unlock()
	h.captureMu.Lock()
	h.captureCache.Configure(cacheFloor(captureCacheMax, &h.cacheFloorTest), captureCachePerAgent)
	h.captureCache.SizeFor(agents)
	h.captureMu.Unlock()
	h.screens.sizeFor(agents)
	if h.jsonl != nil {
		h.jsonl.SizeFor(agents)
	}
}

// cacheFloor is the least a per-agent cache holds: n, or the test's floor when one is set on the handler (cacheFloorTest) in its place. A test makes the caches tiny to see that leaving one costs a read and never
// an answer; the floor is the handler's own, not a package variable (task #29271).
func cacheFloor(n int, test *atomic.Int64) int {
	if f := test.Load(); f > 0 {
		return int(f)
	}
	return n
}

// logStatusCacheMax is the least the log-status cache holds (one entry for each agent's log).
const logStatusCacheMax = 512

// pruneSessionMap deletes the entries of m (keyed by session id) whose session is not live and
// returns how many it dropped.
func pruneSessionMap(m *sync.Map, isLive func(string) bool) int {
	n := 0
	m.Range(func(k, _ any) bool {
		if id, ok := k.(string); ok && !isLive(id) {
			m.Delete(k)
			n++
		}
		return true
	})
	return n
}
