package jsonl

import (
	"bufio"
	"bytes"
	"container/list"
	"encoding/json"
	"os"
	"sync"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// The waste line per agent (#21057, feature bets stage 2, task 9) reads two things only a Claude transcript says:
//   - A cache expiry: a model call that came more than CacheTTL after the call before it and wrote its prompt again (its cache writes beat its cache reads): the agent sat idle past the cache time, so the
//     next turn paid full price. A long gap with the cache still read is not one (an hour cache).
//   - An idle compaction: a /compact typed at the prompt (compact_boundary, trigger manual: the person's, or Coral's compaction of an idle agent). The CLI's own mid-turn one (trigger auto) is not idle.
//
// A message the CLI wrote as several entries (one per content block) is one call, and a subagent's calls (isSidechain) are not the agent's: it has a cache of its own.

// CacheTTL is how long the CLI's prompt cache lives without a call.
const CacheTTL = 5 * time.Minute

// Waste is what a transcript says of an agent's waste in a range.
type Waste struct {
	CacheExpiries   int
	IdleCompactions int
}

type wasteCall struct {
	at           time.Time
	read, create int64
}

type wasteFile struct {
	size, mtime int64
	since       time.Time   // the parse began at the first line stamped at or after this (a transcript is in time order), zero when it began at the top: calls before it are not held
	off         int64       // where the next unread line starts (a line boundary), so a grown transcript is read from here, not from the top
	lastID      string      // the message id of the last call kept, for a block that straddles a read
	calls       []wasteCall // in the file's order, one per message id
	compactions []time.Time // the manual ones
}

// wasteCache keeps the parsed transcripts, least recently used out first (task #24406). It was 512 entries wiped whole when full, so a computer with about 630 sessions re-read every transcript on every read of the Waste
// card (605 ms). It is bounded by entries and by the calls held (a long transcript has thousands), so it grows with the sessions, not without limit.
var wasteCache = newWasteLRU(wasteCacheMax, wasteCacheCalls)

const (
	wasteCacheMax   = 4096    // transcripts kept
	wasteCacheCalls = 4000000 // calls kept in all (about 40 bytes each: 160 MB at the most)
)

type wasteLRU struct {
	sync.Mutex
	maxEntries, maxCalls int
	calls                int
	order                *list.List // front is the most recently used
	m                    map[string]*list.Element
}

type wasteEntry struct {
	path string
	file *wasteFile
}

func newWasteLRU(maxEntries, maxCalls int) *wasteLRU {
	return &wasteLRU{maxEntries: maxEntries, maxCalls: maxCalls, order: list.New(), m: map[string]*list.Element{}}
}

// get returns the file kept for path and marks it used.
func (c *wasteLRU) get(path string) *wasteFile {
	c.Lock()
	defer c.Unlock()
	if e, ok := c.m[path]; ok {
		c.order.MoveToFront(e)
		return e.Value.(*wasteEntry).file
	}
	return nil
}

// put keeps wf for path and drops the least recently used until the bounds hold again. A file larger than the whole call budget is not kept (it would empty the cache for nothing).
func (c *wasteLRU) put(path string, wf *wasteFile) {
	c.Lock()
	defer c.Unlock()
	if e, ok := c.m[path]; ok {
		c.calls -= len(e.Value.(*wasteEntry).file.calls)
		c.order.Remove(e)
		delete(c.m, path)
	}
	if len(wf.calls) > c.maxCalls {
		return
	}
	c.m[path] = c.order.PushFront(&wasteEntry{path: path, file: wf})
	c.calls += len(wf.calls)
	for (len(c.m) > c.maxEntries || c.calls > c.maxCalls) && c.order.Len() > 1 {
		last := c.order.Back()
		old := last.Value.(*wasteEntry)
		c.calls -= len(old.file.calls)
		delete(c.m, old.path)
		c.order.Remove(last)
	}
}

// Waste reads the agent's Claude transcript for the calls and compactions in [from, to). ok is false for another agent type or a session with no transcript: no figures, never zeros. The parsed file is
// kept by its size and modification time, so an unchanged transcript is not read again.
func (r *SessionReader) Waste(sessionID, workingDir, agentType string, from, to time.Time) (Waste, bool) {
	if agentType != at.Claude {
		return Waste{}, false
	}
	path := resolveTranscriptPathMode(sessionID, workingDir, agentType, true)
	if path == "" {
		return Waste{}, false
	}
	fi, err := os.Stat(path)
	if err != nil || !fi.Mode().IsRegular() {
		return Waste{}, false
	}
	wf := wasteCache.get(path)
	if wf == nil && fi.ModTime().Before(from) {
		// Nothing in the file is newer than its last write, so it has no call in the range. This skips the old transcripts without reading them (a computer's 18 GB of them took 42 s on the first Waste read).
		return Waste{}, true
	}
	bound := from.Add(-wasteLookBack)
	if wf != nil && !wf.since.IsZero() && bound.Before(wf.since) {
		wf = nil // the kept parse began later than this range needs: read again from further back
	}
	if wf == nil || wf.size != fi.Size() || wf.mtime != fi.ModTime().UnixNano() {
		wf = readWasteFile(path, agentType, wf, fi.Size(), bound)
		if wf == nil {
			return Waste{}, false
		}
		wf.size, wf.mtime = fi.Size(), fi.ModTime().UnixNano()
		wasteCache.put(path, wf)
	}
	var w Waste
	for i := 0; i < len(wf.calls); i++ {
		c := wf.calls[i]
		if c.at.Before(from) || !c.at.Before(to) {
			continue
		}
		var gap time.Duration
		switch {
		case i > 0:
			gap = c.at.Sub(wf.calls[i-1].at)
		case !wf.since.IsZero():
			gap = wasteLookBack // the parse began part way: no call in the look-back before this one, so the gap is longer than the cache time
		default:
			continue // the first call of the session: its prompt was written, not expired
		}
		if gap > CacheTTL && c.create > c.read {
			w.CacheExpiries++
		}
	}
	for _, t := range wf.compactions {
		if !t.Before(from) && t.Before(to) {
			w.IdleCompactions++
		}
	}
	return w, true
}

// readWasteFile parses the transcript. With prev (the file as last read) and a file that only grew, it reads just the new lines and returns prev extended; any other change reads it whole. size is the size the
// caller statted: only whole lines up to it are taken, so a line the CLI is still writing is read next time.
//
// bound is the earliest time wanted: a new parse starts at the first line stamped at or after it, found by halving the file, so a computer's old history is not read (11 GB written in a week took 21 s).
func readWasteFile(path, agentType string, prev *wasteFile, size int64, bound time.Time) *wasteFile {
	f, err := openTranscript(path, agentType)
	if err != nil {
		return nil
	}
	defer f.Close()
	wf := &wasteFile{}
	if prev != nil && prev.off > 0 && prev.off <= size && prev.size <= size {
		if _, err := f.Seek(prev.off, 0); err == nil {
			cp := *prev
			cp.calls = append([]wasteCall(nil), prev.calls...)
			cp.compactions = append([]time.Time(nil), prev.compactions...)
			wf = &cp
		}
	}
	if wf.off == 0 {
		if off := seekTimestamp(f, size, bound); off > 0 {
			if _, err := f.Seek(off, 0); err != nil {
				return nil
			}
			wf.off, wf.since = off, bound
		}
	}
	start := wf.off
	r := bufio.NewReaderSize(f, 256*1024)
	lastID := wf.lastID
	for {
		line, err := r.ReadBytes('\n')
		if err != nil {
			break // the end, or a line not finished yet: left for the next read
		}
		wf.off = start + int64(len(line))
		start = wf.off
		line = bytes.TrimRight(line, "\r\n")
		if !bytes.Contains(line, wasteUsageKey) && !bytes.Contains(line, wasteCompactKey) {
			continue // a tool result or a prompt: not a call, not a compaction
		}
		var e struct {
			Type      string `json:"type"`
			Subtype   string `json:"subtype"`
			Timestamp string `json:"timestamp"`
			Sidechain bool   `json:"isSidechain"`
			Compact   struct {
				Trigger string `json:"trigger"`
			} `json:"compactMetadata"`
			Message struct {
				ID    string `json:"id"`
				Usage *struct {
					Read   int64 `json:"cache_read_input_tokens"`
					Create int64 `json:"cache_creation_input_tokens"`
				} `json:"usage"`
			} `json:"message"`
		}
		if len(line) == 0 || line[0] != '{' || json.Unmarshal(line, &e) != nil {
			continue
		}
		t, err := time.Parse(time.RFC3339Nano, e.Timestamp)
		if err != nil || e.Sidechain {
			continue
		}
		switch {
		case e.Type == "system" && e.Subtype == "compact_boundary" && e.Compact.Trigger == "manual":
			wf.compactions = append(wf.compactions, t)
		case e.Type == "assistant" && e.Message.Usage != nil:
			if e.Message.ID != "" && e.Message.ID == lastID {
				continue // the same call's next block
			}
			lastID = e.Message.ID
			wf.calls = append(wf.calls, wasteCall{at: t, read: e.Message.Usage.Read, create: e.Message.Usage.Create})
		}
	}
	wf.lastID = lastID
	return wf
}

var (
	wasteUsageKey   = []byte(`"usage"`)
	wasteCompactKey = []byte(`compact_boundary`)
)

// wasteLookBack is how far before a range a parse begins, so the call before the range's first one is held for the gap.
const wasteLookBack = 24 * time.Hour

var wasteStampKey = []byte(`"timestamp":"`)

// lineStamp is the time on a transcript line, zero for a line without one.
func lineStamp(line []byte) time.Time {
	i := bytes.Index(line, wasteStampKey)
	if i < 0 {
		return time.Time{}
	}
	rest := line[i+len(wasteStampKey):]
	j := bytes.IndexByte(rest, '"')
	if j < 0 {
		return time.Time{}
	}
	t, err := time.Parse(time.RFC3339Nano, string(rest[:j]))
	if err != nil {
		return time.Time{}
	}
	return t
}

// seekTimestamp returns the start of a line at or a little before the first one stamped at or after bound, or 0 to read from the top. A transcript is written in time order, so it halves the file, reading
// the first stamped line after each probe, until the span is under a megabyte.
func seekTimestamp(f *os.File, size int64, bound time.Time) int64 {
	const span = 1 << 20
	lo, hi := int64(0), size
	for hi-lo > span {
		mid := lo + (hi-lo)/2
		if _, err := f.Seek(mid, 0); err != nil {
			return 0
		}
		r := bufio.NewReaderSize(f, 64*1024)
		if _, err := r.ReadBytes('\n'); err != nil { // the rest of the line the probe landed in
			hi = mid
			continue
		}
		var at time.Time
		for tries := 0; tries < 16 && at.IsZero(); tries++ {
			line, err := r.ReadBytes('\n')
			if len(line) > 0 {
				at = lineStamp(line)
			}
			if err != nil {
				break
			}
		}
		if at.IsZero() || !at.Before(bound) {
			hi = mid
		} else {
			lo = mid
		}
	}
	if lo == 0 {
		return 0
	}
	// begin at the first whole line after lo
	if _, err := f.Seek(lo, 0); err != nil {
		return 0
	}
	line, err := bufio.NewReaderSize(f, 64*1024).ReadBytes('\n')
	if err != nil {
		return 0
	}
	return lo + int64(len(line))
}
