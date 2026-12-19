package jsonl

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

// ClaudeFinalQuestion reuses the metadata scan performed by ReadClaudeAPIError
// or ReadClaudeTurnEvent. It never rereads the transcript to classify attention.
func (r *SessionReader) ClaudeFinalQuestion(sessionID string) (string, time.Time) {
	c := r.getOrCreateSessionCache(sessionID)
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.claudeState.question, c.claudeState.questionAt
}

// Only main-thread text candidates reach this decoder. A missing stop_reason
// stays pending until turn_duration proves completion; end_turn is itself proof.
// Ordinary tool input and results stay out of the metadata reader. Large
// replies are rejected rather than allocated for this conservative fallback.
var planQuestionWords = regexp.MustCompile(`(?i)approve|approval|decide|ahead`)

func claudeReplyPlanQuestion(line []byte) string {
	if len(line) > 1<<20 {
		return ""
	}
	// Skip ordinary answers without allocating their text. Escaped Unicode
	// can spell a keyword too, so those records still reach the decoder.
	if !planQuestionWords.Match(line) && !bytes.Contains(line, []byte(`\u`)) {
		return ""
	}
	var record struct {
		Message struct {
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	}
	if json.Unmarshal(line, &record) != nil {
		return ""
	}
	var text string
	if json.Unmarshal(record.Message.Content, &text) == nil {
		return finalPlanQuestion(text)
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(record.Message.Content, &blocks) != nil {
		return ""
	}
	var parts []string
	for _, block := range blocks {
		switch block.Type {
		case "text":
			parts = append(parts, block.Text)
		case "thinking", "redacted_thinking": // never classify private reasoning
		default:
			return "" // a tool call or result is not a final chat reply
		}
	}
	return finalPlanQuestion(strings.Join(parts, "\n\n"))
}
