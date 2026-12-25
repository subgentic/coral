package routes

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/sessionstate"
	"github.com/subgentic/coral/internal/store"
)

// An agy agent that waits on a tool permission prompt is waiting for the user, and the live list, the health check, the sidebar badge and the
// Inbox read that from its events (#4819). agy sends no hook for the prompt (Claude's PermissionRequest has no equivalent), only PreToolUse
// before every tool, and most tools run at once: so the hook alone can't say a tool needs approval. A question (ask_question) always waits, and
// the hook records it itself (coral-hook-agentic-state). For the rest this watches the tool Coral was told started: if it is still the pending
// tool after a moment, and the terminal shows a prompt with options, Coral records the request as the permission_request event Claude's hook
// sends, with the tool's name, so the state derivation reads it and the tool's PostToolUse, a stop or a prompt clears it, as for Claude. A tool
// that is only slow shows no prompt and records nothing.

// promptWatchDelays are when the watcher looks, counted from the pending tool (a var for the tests): every 500 ms for 6 s. A tool that
// finishes ends its watcher at the first look (one capture), so the cost is paid only by a tool that is slow or waits on a prompt; the looks
// were 1.5, 3 and 5 s, and agy's permission prompts were recorded at the last of them, 4.2 to 4.5 s from the send (#4874).
var promptWatchDelays = promptLooks(500*time.Millisecond, 6*time.Second)

// promptWatchLateDefault are the looks after the first ones, counted from the pending tool too (a handler's promptLate holds them; a test gives its own): every 2 s up to a minute, then every 5 s for as long as a pending tool is remembered
// (task #29249). The watcher used to stop after 6 s, and a prompt agy drew later than that was never recorded: Coral showed the agent as working, and a chat message typed then went into the prompt
// and approved the command. A tool that finishes still ends its watcher at the next look, so only a tool that really is slow, or waits on a prompt, is looked at this long.
var promptWatchLateDefault = promptLooksFrom(6*time.Second, 2*time.Second, time.Minute, 5*time.Second, pendingToolTTL)

// promptLooksFrom are the times after start: every first up to mid, then every then up to end.
func promptLooksFrom(start, first, mid, then, end time.Duration) []time.Duration {
	var out []time.Duration
	d := start + first
	for ; d <= mid; d += first {
		out = append(out, d)
	}
	for d = mid + then; d <= end; d += then {
		out = append(out, d)
	}
	return out
}

// promptLooks are the times every, 2*every, ... up to total.
func promptLooks(every, total time.Duration) []time.Duration {
	var out []time.Duration
	for d := every; d <= total; d += every {
		out = append(out, d)
	}
	return out
}

// promptWatchCoarse are the looks of a watcher that starts while promptWatchFine others are running: never a busy loop, however many tools are
// pending at once (a team of agents each running a tool), those look at the old pace.
var promptWatchCoarse = []time.Duration{1500 * time.Millisecond, 3 * time.Second, 5 * time.Second}

// promptWatchFine is how many watchers look at the fine pace at once (a var for the tests).
var promptWatchFine int32 = 32

// promptLooksFor are the looks of a watcher that starts when active watchers (itself included) are running: the fine pace up to
// promptWatchFine of them, the coarse pace past that.
func promptLooksFor(active int32) []time.Duration {
	if active > promptWatchFine {
		return promptWatchCoarse
	}
	return promptWatchDelays
}

// promptLateAfter are the looks of late that come after the last of first.
func promptLateAfter(late, first []time.Duration) []time.Duration {
	var last time.Duration
	if len(first) > 0 {
		last = first[len(first)-1]
	}
	for i, d := range late {
		if d > last {
			return late[i:]
		}
	}
	return nil
}

var promptWatchActive atomic.Int32

// promptWatchMax is how many watchers run at once (a var for the tests). Past it a pending tool starts none and the state falls back to the
// hook's own events: a team of agents never reaches it, a flood of distinct tool call ids from one agent does (#4964).
var promptWatchMax int32 = 256

var promptWatchCapLogged atomic.Bool

// watchesPrompts: the agents that report no hook of their own for a permission prompt but do send PreToolUse. Antigravity (agy) only: Gemini's
// PreToolUse and prompt screen are not verified.
func watchesPrompts(agentType string) bool {
	switch agentType {
	case at.Agy, at.Antigravity:
		return true
	}
	return false
}

// agyRequestKinds is what a tool's wait asks: agy's ask_question is a question, any other tool's a permission.
var agyRequestKinds = map[string]string{"ask_question": "question"}

// promptWatches are the tools being watched (session id and tool call id), so one tool starts one watcher. A watcher removes its key when it
// ends (the tool finished, a request was recorded, or its looks are over), so the set holds only the tools in flight and never fills up.
var promptWatches sync.Map

// watchForPrompt starts the watcher of a pending tool of an agent that reports no permission hook.
func (h *SessionsHandler) watchForPrompt(sessionID, sessionName string, t pendingTool) {
	if h.ss == nil || h.ts == nil || h.terminal == nil || sessionID == "" || t.ToolUseID == "" {
		return
	}
	ls, err := h.ss.GetLiveSession(context.Background(), sessionID)
	if err != nil || ls == nil || !watchesPrompts(ls.AgentType) {
		return
	}
	key := sessionID + "|" + t.ToolUseID
	if _, running := promptWatches.LoadOrStore(key, struct{}{}); running {
		return
	}
	active := promptWatchActive.Add(1)
	if active > promptWatchMax {
		promptWatchActive.Add(-1)
		promptWatches.Delete(key)
		if promptWatchCapLogged.CompareAndSwap(false, true) {
			slog.Warn("too many agent prompt watchers at once: further pending tools are not watched until some finish", "max", promptWatchMax)
		}
		return
	}
	name, agentType, agentName := sessionName, ls.AgentType, ls.AgentName
	delays := append(append([]time.Duration(nil), promptLooksFor(active)...), promptLateAfter(h.promptLate, promptLooksFor(active))...)
	safego.Go("server/routes/agy_prompt_watch", func() {
		defer promptWatches.Delete(key)
		defer promptWatchActive.Add(-1)
		var waited time.Duration
		for i, delay := range delays {
			time.Sleep(delay - waited)
			waited = delay
			if h.confirmPromptWait(sessionID, name, agentType, agentName, t, i+1) {
				return
			}
		}
	})
}

// confirmPromptWait looks once. It reports true when there is nothing more to do: the tool finished or the turn moved on, a request is
// already open, or the request was recorded now.
func (h *SessionsHandler) confirmPromptWait(sessionID, name, agentType, agentName string, t pendingTool, look int) bool {
	if cur, ok := h.pending.get(sessionID, time.Now()); !ok || cur.ToolUseID != t.ToolUseID {
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), promptReadTimeout)
	defer cancel()
	screen, shown, err := h.readPromptScreen(ctx, name, agentType, sessionID)
	if err != nil || !shown || len(screen.Options) == 0 {
		if debugEnabled() { // why a look missed: what the screen parsed to, for a prompt that is drawn but not read (#4874)
			slog.Info("[debug] agy prompt look found no prompt", "session", name, "tool", t.ToolName, "look", look, "error", err, "prompt_shown", shown, "options", len(screen.Options))
		}
		return false // no prompt on the screen (yet): the tool is only slow, or the terminal could not be read
	}
	byID, err := h.ts.GetSessionStateEvents(ctx, []string{sessionID})
	if err != nil {
		return false
	}
	in := SessionStateInput{}
	for _, e := range byID[sessionID] {
		in.Events = append(in.Events, e.StateEvent())
	}
	if sessionstate.Derive(in).NeedsInput {
		return true // a request is open already (the hook recorded the question): never a second one for the same tool
	}
	kind := "permission"
	if k := agyRequestKinds[t.ToolName]; k != "" {
		kind = k
	}
	detail, _ := json.Marshal(map[string]any{"kind": kind, "tool_name": t.ToolName})
	d := string(detail)
	sid, tool, ref := sessionID, t.ToolName, t.ToolUseID
	if _, err := h.ts.InsertAgentEvent(ctx, &store.AgentEvent{
		AgentName: agentName, SessionID: &sid, EventType: "permission_request", ToolName: &tool, RefID: &ref,
		Summary: "Waiting for the user: " + kind + " (" + truncateUTF8(t.ToolName, 60) + ")", DetailJSON: &d,
	}); err != nil {
		slog.Warn("could not record an agent's permission wait", "session", name, "error", err)
		return false
	}
	h.notePendingToolEvent(sessionID, "permission_request", t.ToolUseID)
	h.autoAccept.Kick() // an auto-accept session's prompt is answered now, not on the next sweep
	return true
}

// lookForPromptBeforeSend is one look at the screen of an agent that reports no permission hook, made just before a person's chat message is typed into it (task #29249): with a tool pending and a
// prompt with options on the screen, the request is recorded now, so the message is held as for any open request and cannot go into the prompt as its answer. It is the same look the watcher makes,
// under the same rules (the pending tool, a prompt with options, no request already open); it covers the moment between two of the watcher's looks, and a tool nobody watches (the watcher cap).
func (h *SessionsHandler) lookForPromptBeforeSend(name, agentType, sessionID string) {
	if !watchesPrompts(agentType) || sessionID == "" || h.ss == nil || h.ts == nil || h.terminal == nil {
		return
	}
	t, ok := h.pending.get(sessionID, time.Now())
	if !ok || t.ToolUseID == "" {
		return
	}
	ls, err := h.ss.GetLiveSession(context.Background(), sessionID)
	if err != nil || ls == nil {
		return
	}
	h.confirmPromptWait(sessionID, name, agentType, ls.AgentName, t, 0)
}

// resolveDeclinedPrompt closes the wait Coral recorded from agy's screen once a decline made from Coral is confirmed (#26422). agy fires no hook
// for a declined call ("User declined the tool call", then an empty prompt): no PostToolUse, no stop, so the permission_request stayed open, the
// chat card came back without its options, Needs you kept the row and typed messages stayed held. The evidence is the terminal's own: Coral sent
// the reject and confirmAnswer saw the prompt leave the screen. It is written as the Operator's-clear kind of request_resolved, which closes
// whatever request is open and types nothing. An approval needs none: the tool's PostToolUse follows it.
func (h *SessionsHandler) resolveDeclinedPrompt(ctx context.Context, agentType, sessionID string) {
	if !watchesPrompts(agentType) || sessionID == "" || h.ts == nil || h.ss == nil {
		return
	}
	events, err := h.ts.GetSessionStateEvents(ctx, []string{sessionID})
	if err != nil {
		return
	}
	in := SessionStateInput{}
	for _, e := range events[sessionID] {
		in.Events = append(in.Events, e.StateEvent())
	}
	if !sessionstate.Derive(in).NeedsInput {
		return // nothing open: a question the agent's own hook closes, or already resolved
	}
	ls, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || ls == nil {
		return
	}
	detail := `{"dismissed":true}`
	sid := sessionID
	if _, err := h.ts.InsertAgentEvent(ctx, &store.AgentEvent{
		AgentName: ls.AgentName, SessionID: &sid, EventType: "request_resolved",
		Summary: "The prompt was declined from Coral and has left the screen", DetailJSON: &detail,
	}); err != nil {
		slog.Warn("could not record that a declined prompt is gone", "session_id", sessionID, "error", err)
		return
	}
	h.pending.markRequest(sessionID, false)
	h.kickFeedForRequestChange(sessionID, "request_resolved")
}

// agyDeclineLine is the line agy prints when a tool call is declined, and agyDeclineLooks how far up the screen it may sit: right after the prompt
// that was open, above the empty prompt, not in older output.
const (
	agyDeclineLine  = "User declined the tool call"
	agyDeclineLooks = 8
)

// agyDeclinedFromScreen closes, for this read of the state only, an agy agent's open permission request that was declined in its own terminal (#26422):
// the menu is no longer on the screen and agy's exact decline line is among its last few lines. Nothing is written: the screen is read again on every
// derivation, so a request raised again (its menu drawn) opens it again. Only the exact line counts, so other output cannot close a wait.
func (h *SessionsHandler) agyDeclinedFromScreen(input *SessionStateInput, name, agentType, sessionID string) {
	n := len(input.Events)
	if n == 0 || input.Events[n-1].Type != "permission_request" || h.terminal == nil {
		return
	}
	screen := h.hermesScreen(name, agentType, sessionID) // the cached, stamp-keyed read the Hermes fallback uses: an unchanged terminal costs nothing
	if !agyDeclineShown(screen) {
		return
	}
	input.Events = append(input.Events, sessionstate.Event{Type: "request_resolved", Dismissed: true, At: time.Now()})
}

// agyDeclineShown: no permission menu on the screen and the exact decline line in its last few non-empty lines.
func agyDeclineShown(screen string) bool {
	if screen == "" {
		return false
	}
	if s, ok := parsePromptScreen(screen); ok && len(s.Options) > 0 {
		return false // a menu is up: a request is open, whatever was declined before it
	}
	var lines []string
	for _, l := range strings.Split(screen, "\n") {
		if t := strings.TrimSpace(l); t != "" {
			lines = append(lines, t)
		}
	}
	if len(lines) > agyDeclineLooks {
		lines = lines[len(lines)-agyDeclineLooks:]
	}
	// The decline line counts only when nothing follows it but agy's empty input prompt (Security's point 3, #26422): output that merely
	// contains the line, with more text after it, closes nothing.
	for i, l := range lines {
		if l != agyDeclineLine {
			continue
		}
		rest := lines[i+1:]
		if len(rest) == 0 || (len(rest) == 1 && (rest[0] == ">" || rest[0] == "❯")) {
			return true
		}
	}
	return false
}
