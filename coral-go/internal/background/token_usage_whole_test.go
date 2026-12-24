package background

import (
	"os"
	"strings"
)

// The whole-file readers the incremental scan must equal (the cursor tests compare the two; the poller reads only what was appended, #2921).

// extractClaudeUsage reads a Claude JSONL file and extracts per-turn token usage
// from assistant entries. Unlike Codex (cumulative), Claude values are per-turn.
func extractClaudeUsage(path string) *claudeUsageData {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var p claudeParser
	for _, line := range strings.Split(string(data), "\n") {
		p.line(line)
	}
	if len(p.Calls) == 0 {
		return nil
	}
	return &p.claudeUsageData
}

// extractPiUsage is extractClaudeUsage for a Pi session file.
func extractPiUsage(path string) *piUsageData {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var p piParser
	for _, line := range strings.Split(string(data), "\n") {
		p.line(line)
	}
	if len(p.Calls) == 0 {
		return nil
	}
	return &p.piUsageData
}
