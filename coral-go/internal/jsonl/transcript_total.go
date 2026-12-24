package jsonl

import (
	"sort"
	"sync"
)

// One bound on what the parsed chats of every session hold together (task #29009, the 1,000-agent plan's N5). A session keeps its newest messages up to windowMaxBytes (64 MiB), and nothing bounded
// the sum: each chat opened on a computer with thousands of agents could hold that much until its session ended. Now the reader counts what its sessions hold, and past windowTotalMaxBytes the
// chats read longest ago give up their older messages: such a chat keeps its newest ones (windowTrimKeep), and the ones before them are counted and read again from the file when someone asks,
// exactly as the messages a long chat already let go (sessionCache.base). No answer changes: only where an old page is read from.
var (
	windowTotalMaxBytes = int64(512 << 20)
	// windowTrimKeep is what a chat trimmed for the total keeps: at most this many of its newest messages and windowTrimKeepBytes of them (one at least), so its last page still comes from memory.
	windowTrimKeep      = 64
	windowTrimKeepBytes = 1 << 20
	// sessionCachePerAgent is how many entries of a per-session cache one agent needs: its session and the one it was resumed from.
	sessionCachePerAgent = 2
)

// SetTranscriptTotalForTest lowers the bound on all parsed chats together, and what a trimmed chat keeps, and returns the function that puts them back. Tests only, and never in parallel with
// another test of the reader.
func SetTranscriptTotalForTest(totalBytes int64, keepMessages, keepBytes int) (restore func()) {
	was, wasKeep, wasKeepBytes := windowTotalMaxBytes, windowTrimKeep, windowTrimKeepBytes
	windowTotalMaxBytes, windowTrimKeep, windowTrimKeepBytes = totalBytes, keepMessages, keepBytes
	return func() { windowTotalMaxBytes, windowTrimKeep, windowTrimKeepBytes = was, wasKeep, wasKeepBytes }
}

// sessionCacheFloorForTest, when set, is the floor of the per-session caches in place of their own (a test makes them tiny to see what leaving one costs).
var sessionCacheFloorForTest int

// SetSessionCacheFloorForTest makes floor the least the per-session caches hold, in place of their own floors, and returns the function that puts their own sizes back. Tests only.
func SetSessionCacheFloorForTest(floor int) (restore func()) {
	was := sessionCacheFloorForTest
	sessionCacheFloorForTest = floor
	return func() { sessionCacheFloorForTest = was }
}

func cacheFloor(n int) int {
	if sessionCacheFloorForTest > 0 {
		return sessionCacheFloorForTest
	}
	return n
}

// windowAccount is what each session's parsed chat holds, and their sum. Its lock is taken last, with a session's own lock held or without one, and never the other way round.
type windowAccount struct {
	mu    sync.Mutex
	total int64
	seq   uint64
	of    map[*sessionCache]*windowShare
}

type windowShare struct {
	bytes int64
	used  uint64 // the account's seq when the session was last read
}

// join starts counting a session's chat.
func (a *windowAccount) join(c *sessionCache) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.of == nil {
		a.of = map[*sessionCache]*windowShare{}
	}
	if a.of[c] == nil {
		a.seq++
		a.of[c] = &windowShare{used: a.seq}
	}
}

// leave stops counting a session whose cache the reader let go; what a reader still holding it adds later is not counted (it is freed with that read).
func (a *windowAccount) leave(c *sessionCache) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if s := a.of[c]; s != nil {
		a.total -= s.bytes
		delete(a.of, c)
	}
}

// note records what a session's chat holds now (used: this is a read of it, not a trim) and reports whether all of them together are over the bound.
func (a *windowAccount) note(c *sessionCache, bytes int, used bool) (over bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if s := a.of[c]; s != nil {
		a.total += int64(bytes) - s.bytes
		s.bytes = int64(bytes)
		if used {
			a.seq++
			s.used = a.seq
		}
	}
	return a.total > windowTotalMaxBytes
}

// others is every other session whose chat holds more than a trimmed one keeps, the one read longest ago first.
func (a *windowAccount) others(c *sessionCache) []*sessionCache {
	a.mu.Lock()
	defer a.mu.Unlock()
	type cand struct {
		c    *sessionCache
		used uint64
	}
	var cands []cand
	for o, s := range a.of {
		if o != c && s.bytes > 0 {
			cands = append(cands, cand{o, s.used})
		}
	}
	sort.Slice(cands, func(i, j int) bool { return cands[i].used < cands[j].used })
	out := make([]*sessionCache, len(cands))
	for i, x := range cands {
		out[i] = x.c
	}
	return out
}

// WindowBytes is what the parsed chats of all sessions hold together, in bytes as the reader counts them (approxSize).
func (r *SessionReader) WindowBytes() int64 {
	r.win.mu.Lock()
	defer r.win.mu.Unlock()
	return r.win.total
}

// boundWindows records what c's chat holds after a read (c's lock is held) and, when all the chats together are over the bound, trims the ones read longest ago until they are not. A chat being
// read right now is passed over (its lock is only tried: two reads never wait on each other), and c itself is never trimmed here: it is the one in use, and its own bounds hold it.
func (r *SessionReader) boundWindows(c *sessionCache) {
	if !r.win.note(c, c.msgBytes, true) {
		return
	}
	for _, o := range r.win.others(c) {
		if !o.mu.TryLock() {
			continue
		}
		o.trimWindow()
		over := r.win.note(o, o.msgBytes, false)
		o.mu.Unlock()
		if !over {
			return
		}
	}
}

// trimWindow lets go of all but the newest messages of the window (windowTrimKeep of them, windowTrimKeepBytes at most, one at least): they are counted in base and read from the file when asked for.
func (c *sessionCache) trimWindow() {
	keep, bytes := 0, 0
	for keep < len(c.messages) && keep < windowTrimKeep {
		n := c.sizes[len(c.sizes)-1-keep]
		if keep > 0 && bytes+n > windowTrimKeepBytes {
			break
		}
		bytes += n
		keep++
	}
	c.dropOldest(len(c.messages)-keep, bytes)
}

// SizeFor makes the reader's per-session caches (each session's last message, current folder and context reset) hold what that many agents need. They are never emptied: past their size the
// session read longest ago goes, one for each one added (task #29009; they emptied completely at 4,096 and 2,048 sessions before, so with more agents than that every one was read again at once).
func (r *SessionReader) SizeFor(agents int) {
	r.lastMu.Lock()
	r.lastMessages.Configure(cacheFloor(lastMessageMax), sessionCachePerAgent)
	r.lastMessages.SizeFor(agents)
	r.contextResets.Configure(cacheFloor(contextResetMax), sessionCachePerAgent)
	r.contextResets.SizeFor(agents)
	r.lastMu.Unlock()
	r.curMu.Lock()
	r.curDirs.Configure(cacheFloor(curDirMax), sessionCachePerAgent)
	r.curDirs.SizeFor(agents)
	r.curMu.Unlock()
}

// sessionCacheSizes is how many entries the last-message, current-folder and context-reset caches hold now (a test reads it).
func (r *SessionReader) sessionCacheSizes() (last, dirs, resets int) {
	r.lastMu.Lock()
	last, resets = r.lastMessages.Cap(), r.contextResets.Cap()
	r.lastMu.Unlock()
	r.curMu.Lock()
	dirs = r.curDirs.Cap()
	r.curMu.Unlock()
	return last, dirs, resets
}
