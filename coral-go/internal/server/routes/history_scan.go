package routes

import (
	"context"
	"time"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/store"
)

// A search of past chats reads transcripts that can be gigabytes, so one request's work is bounded (#25031): past the budget the sessions left are not read and the answer says it is partial. A search that names only
// past chats gets the longer budget. One such scan runs at a time, so searches cannot take every core from the rest of the server.
var (
	historyBudgetMixed = 2 * time.Second  // past chats beside messages, tasks and goals
	historyBudgetNamed = 15 * time.Second // past chats asked for by name, and the history search itself
	historyScanSlot    = make(chan struct{}, 1)
)

// historyFile is the transcript file a session's search can stream, or "" when it has to be loaded the other way (Hermes' database, a label, agents whose live transcript is found by a stricter rule).
func historyFile(item store.SessionLineageItem) (path, agentType string) {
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
	if path == "" || !fileExists(path) {
		return "", agentType
	}
	return path, agentType
}

// rawNeedles are the words of a query that appear in a transcript's JSON exactly as typed: plain ASCII with nothing JSON may escape. The others are left to the parsed text.
func rawNeedles(phrases, terms []string) []string {
	var out []string
next:
	for _, w := range append(append([]string(nil), phrases...), terms...) {
		for i := 0; i < len(w); i++ {
			c := w[i]
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_' || c == '-' || c == '.' || c == ':' || c == '#' || c == '@' || c == ' ') {
				continue next
			}
		}
		if w != "" {
			out = append(out, w)
		}
	}
	return out
}

// takeHistorySlot waits for the one scan slot; false when ctx ended first.
func takeHistorySlot(ctx context.Context) (release func(), ok bool) {
	select {
	case historyScanSlot <- struct{}{}:
		return func() { <-historyScanSlot }, true
	case <-ctx.Done():
		return nil, false
	}
}
