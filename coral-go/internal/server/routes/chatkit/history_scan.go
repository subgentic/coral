package chatkit

import (
	"context"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/store"
)

// A search of past chats reads transcripts that can be gigabytes, so one request's work is bounded (#25031): past the budget the sessions left are not read and the answer says it is partial. A search that names only
// past chats gets the longer budget. One such scan runs at a time, so searches cannot take every core from the rest of the server.
var (
	HistoryBudgetMixed    = 2 * time.Second        // past chats beside messages, tasks and goals
	HistoryBudgetNamed    = 15 * time.Second       // past chats asked for by name, and the history search itself
	HistoryFileGrace      = 4 * time.Second        // a transcript already being read may finish: cutting it would lose its newest turns (#25045)
	HistoryFileGraceMixed = 500 * time.Millisecond // the same beside other sources, so the default search stays under 3 s
	HistoryScanSlot       = make(chan struct{}, 1)
)

// HistoryFile is the transcript file a session's search can stream, or "" when it has to be loaded the other way (Hermes' database, a label, agents whose live transcript is found by a stricter rule).
func HistoryFile(item store.SessionLineageItem) (path, agentType string) {
	agentType = item.AgentType
	if agentType == "" {
		agentType = at.Claude
	}
	if agentType != at.Claude && agentType != at.Codex {
		return "", agentType
	}
	if item.IsCurrent || item.LiveRead {
		path = jsonl.TranscriptPath(item.SessionID, item.WorkingDir, agentType)
	} else if !agent.IsLabelSource(item.SourceFile) {
		path = item.SourceFile
	}
	if path == "" || !FileExists(path) {
		return "", agentType
	}
	return path, agentType
}

// RawNeedles are the words of a query that a transcript holding a match must have in its JSON as typed. A phrase is checked word by word, since the parser joins fields ("pattern in path", a command's arguments); a word with
// anything JSON may escape, and a word the parser itself writes, is left to the parsed text (#25045).
func RawNeedles(agentType string, phrases, terms []string) []string {
	var out []string
	for _, q := range append(append([]string(nil), phrases...), terms...) {
		for _, w := range strings.Fields(q) {
			if plainWord(w) && !parserWord(agentType, w) {
				out = append(out, w)
			}
		}
	}
	return out
}

func plainWord(w string) bool {
	for i := 0; i < len(w); i++ {
		c := w[i]
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_' || c == '-' || c == '.' || c == ':' || c == '#' || c == '@') {
			return false
		}
	}
	return true
}

// parserWord says the parser may show w where the file does not hold it: the "..." of a cut field, an image's "#1", and Codex's "3 tool calls".
func parserWord(agentType, w string) bool {
	if strings.Contains(w, "..") || len(w) <= 3 && strings.HasPrefix(w, "#") {
		return true
	}
	return agentType == at.Codex && (w == "tool" || w == "call" || w == "calls" || strings.Trim(w, "0123456789") == "")
}

// TakeHistorySlot waits for the one scan slot; false when ctx ended first.
func TakeHistorySlot(ctx context.Context) (release func(), ok bool) {
	select {
	case HistoryScanSlot <- struct{}{}:
		return func() { <-HistoryScanSlot }, true
	case <-ctx.Done():
		return nil, false
	}
}
