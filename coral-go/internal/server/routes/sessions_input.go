package routes

import (
	"context"
	"fmt"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/terminalinput"
	"github.com/subgentic/coral/internal/tracking"
)

// ── Commands ────────────────────────────────────────────────────────────

// Send sends a command to a live tmux session.
// POST /api/sessions/live/{name}/send
func (h *SessionsHandler) Send(w http.ResponseWriter, r *http.Request) {
	if refuseKeyLinkPersonAct(w, r) { // a key link is never the person (#21220)
		return
	}
	sentAt := time.Now() // a reply is measured from here, not from when the agent took the prompt (a message behind a running turn waits)
	name := chi.URLParam(r, "name")
	var body struct {
		Command   string `json:"command"`
		AgentType string `json:"agent_type"`
		SessionID string `json:"session_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Command == "" {
		errBadRequest(w, "No command provided")
		return
	}
	// An auto-asleep agent is woken first and the text then goes to it as to an awake one (#12111); a manual sleeper still answers "session is sleeping".
	if body.SessionID != "" {
		h.WakeIdleFor(r.Context(), body.SessionID, humanInputCaller(r))
	}
	// Input always names its exact target (session_id + agent_type). A bare name
	// would reach whatever tmux pane has it, sleeping or archived agents included.
	live, status, message := h.validateExactLiveTarget(r.Context(), name, body.AgentType, body.SessionID, false)
	if status != 0 {
		if status == http.StatusServiceUnavailable {
			writeErrorWith(w, status, message+" No input was sent.", map[string]any{"code": "agent_metadata_unavailable", "not_sent": true})
		} else {
			writeExactTargetError(w, status, message)
		}
		return
	}
	if humanInputCaller(r) { // the Activity row of a person's message names the agent's team and keeps a bounded line of the words (redacted and cut by the recorder); a standalone agent has no team (task #29947)
		noteActivity(r, board.ActChatSend, "agent", name, boardOfLive(live), "", body.Command)
	}

	// Only the automated path sends through this closure (a person's send is deliverHumanSend, as a person's): Coral's text.
	send := func(ctx context.Context) error {
		return h.terminal.SendInput(ctx, terminalinput.Coral, name, body.Command, body.AgentType, body.SessionID)
	}
	// A person (the dashboard, Coral Hub at Interact, the operator's signed CLI)
	// types directly. Anything else (an agent's tool, a script, an API key) is
	// automation: it goes through the automated-input gate and is held while the
	// agent waits on a prompt, so it can't answer one (#3431).
	h.noteTouchSource(r, body.SessionID)
	var hid int64
	if humanInputCaller(r) { // who is about to type, told to every view before the text is written, so no echo comes first (task #25364); taken back below if it is held or refused
		hid = h.announceInput(r.Context(), inputSession(name, body.SessionID), inputActorFor(r), body.Command, "typed")
	}
	if !humanInputCaller(r) {
		if held := h.sendAutomatedHTTP(w, r, name, body.AgentType, body.SessionID, body.Command, "/send", send); held {
			return
		}
	} else if heldID, err := h.deliverPersonSend(r.Context(), name, body.AgentType, body.SessionID, body.Command, cloud.Tunneled(r), func(err error) {
		if err == nil { // a message that waited behind a box and was typed later counts when it is typed
			h.notePersonMessage(context.Background(), body.SessionID, tracking.MessageViaComposerHTTP, sentAt)
			h.announceInput(context.WithoutCancel(r.Context()), inputSession(name, body.SessionID), inputActorFor(r), body.Command, "typed") // a held message when it is typed (task #25364)
		}
	}); heldID != "" {
		h.voidInput(r.Context(), inputSession(name, body.SessionID), hid) // not typed yet: announced again when it is
		// The agent waits on a box that asks the person (#6610): the message is held and typed once none is left. Said plainly, so it is not sent again; its id cancels it (#6627).
		writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "held": true, "held_id": heldID, "command": body.Command, "note": h.heldNoteFor(heldID)})
		return
	} else if err != nil {
		h.voidInput(r.Context(), inputSession(name, body.SessionID), hid) // refused: nobody typed it
		// A person's message is submitted, or refused or reported as not submitted: never "sent" for text left
		// in the agent's input box (#4587).
		if status, out, ok := humanSendError(err); ok {
			// A message that did not go to an agent whose CLI has exited at a plain shell: it is Ended now, not after the reconciler's launch grace (#6058).
			if h.markEndedAfterFailedSend(r.Context(), name, body.AgentType, body.SessionID) {
				out["agent_exited"] = true
			}
			writeJSON(w, status, out)
			return
		}
		writeTerminalError(w, err)
		return
	}
	if humanInputCaller(r) { // only a person's message is the funnel's (an agent's tool or a script is automation)
		h.notePersonMessage(r.Context(), body.SessionID, tracking.MessageViaComposerHTTP, sentAt)
	}
	if humanInputCaller(r) {
		h.watchForExit(name, body.AgentType, body.SessionID) // the CLI may have quit on that very message: Ended within seconds, not "Working" until the reconciler's grace (#10295)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "command": body.Command})
}

// Keys sends raw tmux key names to a session.
// POST /api/sessions/live/{name}/keys
func (h *SessionsHandler) Keys(w http.ResponseWriter, r *http.Request) {
	if refuseKeyLinkPersonAct(w, r) { // a key link is never the person (#21220)
		return
	}
	name := chi.URLParam(r, "name")
	var body struct {
		Keys      []string `json:"keys"`
		AgentType string   `json:"agent_type"`
		SessionID string   `json:"session_id"`
	}
	if err := decodeJSON(r, &body); err != nil || len(body.Keys) == 0 {
		errBadRequest(w, "keys must be a non-empty list")
		return
	}
	if len(body.Keys) > ptymanager.MaxKeysPerRequest {
		errBadRequest(w, fmt.Sprintf("at most %d keys in one request", ptymanager.MaxKeysPerRequest))
		return
	}
	// As for Send: keys always name their exact target.
	if _, status, message := h.validateExactLiveTarget(r.Context(), name, body.AgentType, body.SessionID, false); status != 0 {
		writeExactTargetError(w, status, message)
		return
	}
	// A terminal that can't send a name it doesn't know (the PTY's) refuses the request before anything is typed.
	if kv, ok := h.terminal.(ptymanager.KeyValidator); ok {
		if err := kv.ValidateKeys(body.Keys); err != nil {
			errBadRequest(w, err.Error())
			return
		}
	}

	h.noteTouchSource(r, body.SessionID)
	// A person's Escape on its own is the Stop button: a touch of kind stop (#11225), recorded before the keys go so the keystroke is not also counted as typing.
	if len(body.Keys) == 1 && body.Keys[0] == "Escape" {
		h.touch(r, body.SessionID, board.TouchStop)
	}
	// Escape does nothing in Hermes, and Ctrl-C at its idle prompt closes it: the Stop button's lone Escape is Ctrl-C for a Hermes agent while a turn is going on, and nothing when it is not (hermes_runtime.go).
	if body.AgentType == at.Hermes && len(body.Keys) == 1 && body.Keys[0] == "Escape" {
		if !h.hermesTurnGoing(r.Context(), body.SessionID) {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "keys": []string{}, "note": "Hermes is not working: nothing was sent (Ctrl-C at its prompt would close it)"})
			return
		}
		body.Keys = []string{"C-c"}
	}
	// The origin of the keys: a person's (the dashboard's, the operator's signed CLI) are Person, anything else goes through the gate as Coral's.
	send := func(ctx context.Context, o terminalinput.Origin) error {
		return h.terminal.SendRawInput(ctx, o, name, body.Keys, body.AgentType, body.SessionID)
	}
	// As for Send: keys from anything but a person go through the gate (#3431).
	if !humanInputCaller(r) {
		if held := h.sendAutomatedHTTP(w, r, name, body.AgentType, body.SessionID, strings.Join(body.Keys, " "), "/keys", func(ctx context.Context) error { return send(ctx, terminalinput.Coral) }); held {
			return
		}
	} else {
		hid := h.announceInput(r.Context(), inputSession(name, body.SessionID), inputActorFor(r), "keys", "pressed") // the key bar: who, never which, told before the keys are sent (task #25364)
		if err := send(r.Context(), terminalinput.Person); err != nil {
			h.voidInput(r.Context(), inputSession(name, body.SessionID), hid)
			writeTerminalError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "keys": body.Keys})
}

// Resize resizes the tmux pane width.
// POST /api/sessions/live/{name}/resize
func (h *SessionsHandler) Resize(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	var body struct {
		Columns   int    `json:"columns"`
		AgentType string `json:"agent_type"`
		SessionID string `json:"session_id"`
	}
	if err := decodeJSON(r, &body); err != nil || body.Columns < minTerminalCols || body.Columns > maxTerminalCols {
		errBadRequest(w, fmt.Sprintf("columns must be from %d to %d", minTerminalCols, maxTerminalCols))
		return
	}
	// As for Send: a resize always names its exact target (#3211).
	if _, status, message := h.validateExactLiveTarget(r.Context(), name, body.AgentType, body.SessionID, false); status != 0 {
		writeExactTargetError(w, status, message)
		return
	}

	if err := h.terminal.ResizeSession(r.Context(), name, body.Columns, body.AgentType, body.SessionID); err != nil {
		writeTerminalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "columns": body.Columns})
}

// markEndedAfterFailedSend: a person's message that could not be delivered, to an agent whose CLI has exited and left its pane at a plain shell
// (ptymanager.AgentExited, the same process signal the reconciler and the nudges use), puts the agent to sleep with the reason agent_exited at once, so the
// dashboard says "Ended" instead of leaving the person waiting for the reconciler's launch grace (#6058). The reconciler stays the fallback when this cannot tell.
// It reports whether the agent was marked.
func (h *SessionsHandler) markEndedAfterFailedSend(ctx context.Context, name, agentType, sessionID string) bool {
	if sessionID == "" || h.ss == nil {
		return false
	}
	if ptymanager.StartRecent(name, ptymanager.StartGrace) { // its start is scheduled or was just typed: the shell is the CLI about to run, and marking it asleep lets a second wake revoke its token (#28907)
		return false
	}
	if exited, _, _ := ptymanager.AgentExitedForLaunch(ctx, h.terminal, name, agentType, sessionID); !exited { // a shell of unknown contents is not marked ended (Security on #216)
		return false
	}
	if err := h.ss.SetSessionSleepingFor(ctx, sessionID, store.SleepReasonAgentExited); err != nil {
		slog.Warn("could not mark an exited agent as ended", "session_id", sessionID, "error", err)
		return false
	}
	h.stopOpencode(sessionID) // the CLI has exited: its server has no agent
	return true
}
