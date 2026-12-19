package jsonl

import (
	"bytes"
	"encoding/json"
	"strings"
	"time"
)

// Decode the small metadata together. Content and tool results are deliberately
// absent: encoding/json skips those values without allocating their strings.
// Error text, interrupt markers and completed final replies are decoded only
// on the lines that need them; ordinary multi-MB tool results are traversed once.
func updateClaudeTranscriptState(state *claudeTurnCache, line []byte) {
	var rec struct {
		Type           string `json:"type"`
		Subtype        string `json:"subtype"`
		Version        string `json:"version"`
		Timestamp      string `json:"timestamp"`
		Effort         string `json:"effort"`
		PermissionMode string `json:"permissionMode"`
		IsSidechain    bool   `json:"isSidechain"`
		IsAPIError     bool   `json:"isApiErrorMessage"`
		Message        struct {
			Model      string `json:"model"`
			StopReason string `json:"stop_reason"`
		} `json:"message"`
	}
	if json.Unmarshal(line, &rec) != nil {
		updateClaudeTranscriptLegacy(state, line)
		if rec.Type == "user" || rec.Type == "assistant" {
			state.questionCandidate, state.question, state.questionAt = "", "", time.Time{}
		}
		return
	}
	ts, tsErr := time.Parse(time.RFC3339Nano, rec.Timestamp)
	if bytes.Contains(line, claudeVersionKey) && versionLike(rec.Version) {
		state.version = rec.Version
	}
	if rec.Type == "assistant" && bytes.Contains(line, assistantType) {
		if m := cleanModelID(rec.Message.Model); bytes.Contains(line, modelKey) && m != "" {
			state.model = m
			state.effort = cleanEffort(rec.Effort)
			state.turnAt = ts
		}
		if !rec.IsSidechain && rec.Message.Model != "" && !strings.HasPrefix(rec.Message.Model, "<") && !ts.IsZero() {
			state.assistantAt = ts
		}
	}
	// Only a successful final reply on the main thread can ask a plain-chat
	// question. Tool results, progress, and subagent replies never create one.
	if !rec.IsSidechain {
		switch rec.Type {
		case "user", "assistant":
			state.questionCandidate, state.question, state.questionAt = "", "", time.Time{}
			if rec.Type == "assistant" && !rec.IsAPIError && (rec.Message.StopReason == "end_turn" || rec.Message.StopReason == "") && rec.Message.Model != "" && !strings.HasPrefix(rec.Message.Model, "<") && tsErr == nil {
				state.questionCandidate = claudeReplyPlanQuestion(line)
				if rec.Message.StopReason == "end_turn" && state.questionCandidate != "" {
					state.question, state.questionAt = state.questionCandidate, ts
				}
			}
		case "system":
			if rec.Subtype == "turn_duration" && tsErr == nil && state.questionCandidate != "" && !ts.Before(state.assistantAt) {
				state.question, state.questionAt = state.questionCandidate, ts
			}
		}
	}
	perm := ""
	if bytes.Contains(line, claudePermModeKey) {
		perm = rec.PermissionMode
	}
	switch perm {
	case "default", "plan", "acceptEdits", "auto", "bypassPermissions", "dontAsk":
		state.permMode = rec.PermissionMode
		state.permAt = ts
	}
	if rec.Type == "system" && rec.Subtype == "turn_duration" && bytes.Contains(line, []byte("turn_duration")) && tsErr == nil {
		state.event = "stop"
		state.at = ts
	} else if rec.Type == "user" && bytes.Contains(line, []byte("[Request interrupted by user")) {
		updateClaudeTurnState(state, line)
	}
	// Keep the historical compact-type filter: quoted/nested types never set an error.
	if bytes.Contains(line, claudeUserType) || bytes.Contains(line, claudeAssistantType) {
		if rec.Type == "assistant" && rec.IsAPIError {
			updateClaudeAPIError(&state.apiErr, line)
		} else if rec.Type == "user" || rec.Type == "assistant" {
			state.apiErr = ClaudeAPIError{}
		}
	}
}
