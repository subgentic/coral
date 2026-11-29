package jsonl

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
	"sync"
	"sync/atomic"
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
	calls       []wasteCall // in the file's order, one per message id
	compactions []time.Time // the manual ones

	// Where the next read of a file that only grew begins (#22512): the end of the last whole line read, and the counts and open message id as they stood there (a final line with no newline yet is in calls and
	// compactions but not in these, so it is read again once it is whole).
	offset                int64
	baseCalls, baseCompac int
	baseLastID            string
}

// wasteBytesRead counts the bytes readWasteFile has parsed (tests: a transcript that only grew is read from where it ended, not from its start).
var wasteBytesRead atomic.Int64

var wasteCache = struct {
	sync.Mutex
	m map[string]*wasteFile
}{m: map[string]*wasteFile{}}

const wasteCacheMax = 512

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
	wasteCache.Lock()
	wf := wasteCache.m[path]
	wasteCache.Unlock()
	if wf == nil || wf.size != fi.Size() || wf.mtime != fi.ModTime().UnixNano() {
		prev := wf
		if prev != nil && fi.Size() < prev.size {
			prev = nil // it got shorter: another file under the same name
		}
		wf = readWasteFile(path, agentType, prev)
		if wf == nil {
			return Waste{}, false
		}
		wf.size, wf.mtime = fi.Size(), fi.ModTime().UnixNano()
		wasteCache.Lock()
		if _, ok := wasteCache.m[path]; !ok && len(wasteCache.m) >= wasteCacheMax {
			for k := range wasteCache.m { // one goes, not all: a full cache emptied at once read every transcript again on the next request (#22512)
				delete(wasteCache.m, k)
				break
			}
		}
		wasteCache.m[path] = wf
		wasteCache.Unlock()
	}
	var w Waste
	for i := 1; i < len(wf.calls); i++ {
		c, prev := wf.calls[i], wf.calls[i-1]
		if c.at.Before(from) || !c.at.Before(to) {
			continue
		}
		if c.at.Sub(prev.at) > CacheTTL && c.create > c.read {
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

// readWasteFile parses the transcript. A transcript is only appended to, so when prev is the same file as it was (it has not got shorter) the read starts where prev's last whole line ended and adds to prev's
// figures: the Cost page asks every 15 seconds, and a live agent's transcript, megabytes of it, was parsed from its first byte each time (#22512: the server at 300-900% CPU).
func readWasteFile(path, agentType string, prev *wasteFile) *wasteFile {
	f, err := openTranscript(path, agentType)
	if err != nil {
		return nil
	}
	defer f.Close()
	wf := &wasteFile{}
	lastID := ""
	if prev != nil && prev.offset > 0 {
		if _, err := f.Seek(prev.offset, io.SeekStart); err != nil {
			return nil
		}
		wf.calls = slices.Clone(prev.calls[:prev.baseCalls])
		wf.compactions = slices.Clone(prev.compactions[:prev.baseCompac])
		lastID = prev.baseLastID
		wf.offset = prev.offset
	}
	wf.baseCalls, wf.baseCompac, wf.baseLastID = len(wf.calls), len(wf.compactions), lastID
	base := true // no unterminated line has been read yet: the bases follow the last whole line
	rd := bufio.NewReaderSize(f, 256*1024)
	for {
		raw, rerr := rd.ReadBytes('\n')
		if rerr != nil && !errors.Is(rerr, io.EOF) {
			return nil
		}
		wasteBytesRead.Add(int64(len(raw)))
		whole := rerr == nil // ends in a newline
		line := raw
		if len(line) > 64*1024*1024 {
			line = nil // a line the old scanner refused: skipped
		}
		if line = bytes.TrimSpace(line); len(line) > 0 && line[0] == '{' {
			lastID = wf.addLine(line, lastID)
		}
		if whole && base {
			wf.offset += int64(len(raw))
			wf.baseCalls, wf.baseCompac, wf.baseLastID = len(wf.calls), len(wf.compactions), lastID
		} else {
			base = false
		}
		if errors.Is(rerr, io.EOF) {
			return wf
		}
	}
}

// addLine reads one transcript line into the calls and compactions and returns the message id that is open after it.
func (wf *wasteFile) addLine(line []byte, lastID string) string {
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
	if json.Unmarshal(line, &e) != nil {
		return lastID
	}
	t, err := time.Parse(time.RFC3339Nano, e.Timestamp)
	if err != nil || e.Sidechain {
		return lastID
	}
	switch {
	case e.Type == "system" && e.Subtype == "compact_boundary" && e.Compact.Trigger == "manual":
		wf.compactions = append(wf.compactions, t)
	case e.Type == "assistant" && e.Message.Usage != nil:
		if e.Message.ID != "" && e.Message.ID == lastID {
			return lastID // the same call's next block
		}
		wf.calls = append(wf.calls, wasteCall{at: t, read: e.Message.Usage.Read, create: e.Message.Usage.Create})
		return e.Message.ID
	}
	return lastID
}
