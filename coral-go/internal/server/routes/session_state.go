package routes

import (
	"context"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"

	"github.com/subgentic/coral/internal/sessionstate"
)

// The derivation lives in internal/sessionstate so the background idle
// detector can share it. These aliases keep the payload builders readable.
type (
	StateEvent        = sessionstate.Event
	SessionStateInput = sessionstate.Input
	SessionState      = sessionstate.State
)

// DeriveSessionState applies the shared state machine to a session's events.
func DeriveSessionState(in SessionStateInput) SessionState {
	return sessionstate.Derive(in)
}

// deriveSingleSessionState derives the state of one session from the store.
// The single-session endpoints must agree with the list and WebSocket
// payloads: the popout merges the resolver record over the live row, so a
// resolver that still treated any trailing notification as a request showed
// "Needs input" for an idle agent.
func (h *SessionsHandler) deriveSingleSessionState(ctx context.Context, sessionID string, stalenessSeconds float64) SessionState {
	in := SessionStateInput{StalenessSeconds: stalenessSeconds}
	if events, err := h.ts.GetSessionStateEvents(ctx, []string{sessionID}); err == nil {
		for _, ev := range events[sessionID] {
			in.Events = append(in.Events, ev.StateEvent())
		}
		if session, err := h.ss.GetLiveSession(ctx, sessionID); err == nil && session != nil {
			in.Archived = session.IsArchived == 1
			h.applyTranscriptState(&in, events[sessionID], session.AgentType, naming.SessionName(session.AgentType, sessionID), sessionID, session.WorkingDir)
		}
	}
	return DeriveSessionState(in)
}

// All session payloads use the same transcript fallback when hooks are missing.
// name is the agent's terminal, read for a login screen while a Claude agent has no transcript.
func (h *SessionsHandler) applyTranscriptState(input *SessionStateInput, events []store.AgentEvent, agentType, name, sessionID, workingDir string) {
	switch agentType {
	case at.Codex:
		kind, atTime, activity := h.jsonl.ReadCodexTurn(sessionID, workingDir)
		if kind == "prompt_submit" && activity {
			kind = "turn_activity" // the turn going on, not a new turn: it never answers an open request (#6672)
		}
		mergeTranscriptTurnEvent(input, events, kind, atTime)
		if failed, class := h.jsonl.CodexTurnFailed(sessionID); failed && kind == "stop" {
			markTurnFailed(input, atTime, class)
		}
		h.applyCodexCompletedPermission(input, sessionID, workingDir)
		h.applyCodexFinalQuestion(input, sessionID)
	case at.Pi:
		// Pi fires no hook: its session file says a turn is going on (a prompt, a tool call, a tool result) or ended (stop, error), like Codex's rollout (#11091).
		kind, atTime, activity := h.jsonl.ReadPiTurn(sessionID, workingDir)
		if kind == "prompt_submit" && activity {
			kind = "turn_activity" // the turn going on, not a new turn: it never answers an open request
		}
		mergeTranscriptTurnEvent(input, events, kind, atTime)
	case at.Hermes:
		// Hermes's hooks open and close a turn, but a Ctrl-C and a provider that gave up fire no closing hook (#11715): the pane's interrupt notice, or ten silent minutes, close a turn they left open (hermes_runtime.go).
		if claudeTurnOpen(events) {
			kind, atTime := hermesTurnFallback(events, h.hermesScreen(name, agentType, sessionID), time.Now())
			mergeTranscriptTurnEvent(input, events, kind, atTime)
		}
		if n := len(input.Events); n > 0 && input.Events[n-1].Type == "permission_request" { // an open request: the box on the screen says whether it is a command to approve or a question (#12170)
			hermesRequestFromScreen(&input.Events[n-1], h.hermesScreen(name, agentType, sessionID))
		}
	case at.Opencode:
		// opencode keeps no transcript Coral reads: its server's event stream says a turn is going on, ended, or waits for the person.
		kind, atTime := h.opencodeTurn(sessionID)
		mergeTranscriptTurnEvent(input, events, kind, atTime)
	case at.Agy, at.Antigravity, at.Gemini:
		kind, atTime, summary := h.jsonl.ReadAgyTurnEvent(sessionID, workingDir)
		mergeTranscriptTurnEvent(input, events, kind, atTime, summary)
		if agentType != at.Gemini { // a decline typed in agy's own terminal fires no event either (#26422): the screen says the open request is over
			h.agyDeclinedFromScreen(input, name, agentType, sessionID)
		}
	case at.Claude:
		// Claude fires no hook when the user denies a prompt or interrupts a turn; its
		// transcript records the turn's end (#3481). Read only while the hooks leave a
		// turn or request open, so an idle agent costs nothing.
		if claudeTurnOpen(events) {
			kind, atTime := h.jsonl.ReadClaudeTurnEvent(sessionID, workingDir)
			mergeTranscriptTurnEvent(input, events, kind, atTime)
			// An assistant entry of the main thread written after the agent's own question was raised says it went on: the question was settled in the terminal (#14345). Read from what the call above just scanned.
			input.AssistantEntryAt = h.jsonl.TranscriptAssistantAt(sessionID)
		}
		// A failed sign-in ends a turn like any API error; the transcript says which (#3830).
		input.NeedsLogin, input.LoginReason = h.claudeLoginState(name, sessionID, workingDir, func() []store.AgentEvent { return events })
		// claudeLoginState already followed the transcript incrementally. Reuse
		// that scan, including when the Stop hook left this agent idle.
		summary, at := h.jsonl.ClaudeFinalQuestion(sessionID)
		applyCompletedReplyQuestion(input, summary, at)
	}
	// No event at all, from hooks or the transcript: the CLI may still be on a prompt it draws at launch (#4543).
	// A sign-in terminal is not held by a prompt: its "Paste code here if prompted" is the person's own sign-in, which they opened and are looking at, so it raises no
	// "needs your answer" toast or Needs you item (task #24408, beta walk #24155).
	if len(input.Events) == 0 && !input.NeedsLogin && !input.Archived && !input.Sleeping && !isSigninTerminal(agentType, workingDir) {
		input.StartupPrompt, input.StartupSummary = h.startupPromptState(name, agentType, sessionID)
	} else if agentType == at.Codex && !input.NeedsLogin && !input.Archived && !input.Sleeping && !turnOpenIn(input.Events) {
		// Codex's rate-limit notice comes after its hooks, on an idle agent: the screen says the agent is held behind it (#15485).
		if summary := h.rateLimitNoticeState(name, agentType, sessionID); summary != "" {
			input.StartupPrompt, input.StartupSummary = ptymanager.StartupPrompt, summary
		}
	}
}

// claudeTurnOpen reports whether the latest of a session's state events leaves a turn
// or a request open (a prompt, a tool, a request to the user).
func claudeTurnOpen(events []store.AgentEvent) bool {
	if len(events) == 0 {
		return false
	}
	switch events[len(events)-1].EventType {
	case "prompt_submit", "tool_use", "permission_request", "notification":
		return true
	}
	return false
}

// Hook signals win ties (their timestamps can have second precision). A newer
// transcript turn boundary repairs missing hooks without masking newer prompts.
func mergeTranscriptTurnEvent(input *SessionStateInput, events []store.AgentEvent, kind string, at time.Time, summary ...string) {
	if kind == "" || at.IsZero() {
		return
	}
	for _, e := range events {
		timestamp, err := time.Parse(time.RFC3339Nano, e.CreatedAt)
		if err != nil || !at.Truncate(time.Second).After(timestamp.Truncate(time.Second)) {
			return
		}
	}
	var summ string
	if len(summary) > 0 {
		summ = summary[0]
	}
	input.Events = append(input.Events, StateEvent{Type: kind, Summary: summ, At: at})
	// Explicit turn state is stronger evidence than terminal log age; a long
	// model/tool operation can be silent while the turn remains in progress.
	input.StalenessSeconds = 0
	input.NotStarted = false
}

// markTurnFailed marks the stop that ended the turn as failed, with its class (task #26726): Codex says so only in its rollout (an error record), so the stop it ended with, from the rollout or the Stop hook
// that fired for the same turn (at the error or after it, within the hooks' second precision), is the one. A newer turn's events are left alone: the latest event is then not a stop.
func markTurnFailed(input *SessionStateInput, at time.Time, class string) {
	n := len(input.Events)
	if n == 0 || input.Events[n-1].Type != "stop" {
		return
	}
	if e := &input.Events[n-1]; e.At.IsZero() || !e.At.Before(at.Add(-2*time.Second)) {
		e.Failed, e.ErrorClass = true, sessionstate.NormalizeErrorClass(class)
	}
}

// turnOpenIn reports whether the latest state event leaves a turn or a request open (a working agent's screen is not read for a notice).
func turnOpenIn(events []sessionstate.Event) bool {
	if len(events) == 0 {
		return false
	}
	switch events[len(events)-1].Type {
	case "prompt_submit", "turn_activity", "tool_use", "permission_request", "notification":
		return true
	}
	return false
}

// Conversational attention expires after 30 minutes without a new reply.
// Opening the question must not silently settle a real decision. This timeout
// is never applied to native CLI prompts or permission requests (#28011).
const replyQuestionMaxAge = 30 * time.Minute

// A completed Codex reply can explicitly ask the person without firing a
// request hook. This display fallback never resolves or replaces a native
// permission request. Newer hooks or a new rollout turn outrank it.
func (h *SessionsHandler) applyCodexFinalQuestion(input *SessionStateInput, sessionID string) {
	summary, at := h.jsonl.CodexFinalQuestion(sessionID)
	applyCompletedReplyQuestion(input, summary, at)
}

// Display-only attention: native prompts and newer turn evidence always win.
func applyCompletedReplyQuestion(input *SessionStateInput, summary string, at time.Time) {
	state := DeriveSessionState(*input)
	if summary == "" || at.IsZero() || time.Since(at) >= replyQuestionMaxAge || state.NeedsInput || state.LastTurnFailed || state.Gone {
		return
	}
	for _, event := range input.Events {
		// A Stop hook can arrive just after task_complete for the same turn.
		// It confirms completion; a newer prompt/tool/reset must still win.
		sameStop := event.Type == "stop" && !event.Failed && !event.At.After(at.Add(2*time.Second))
		if event.At.After(at) && !sameStop {
			return
		}
	}
	input.ReplyQuestion, input.ReplyQuestionAt = summary, at
}
