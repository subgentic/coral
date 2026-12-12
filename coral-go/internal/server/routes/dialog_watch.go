package routes

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/terminalinput"
)

// An agent at a dialog (#11437, the server half of #11430): an agent can sit for hours on a screen that waits for the person (a folder-trust question, a login choice, a permission menu that its hooks
// never reported) and read as Idle, because "a prompt is open" was known only while a board message was unread. This watches the awake agents' screens through the prompt parser the answer route already
// uses and keeps, per agent, when the same prompt was first seen; the live row serves it as at_dialog {since, after_min, notify} and the dashboard turns it into "At a dialog" and, after after_min, a
// Needs you item.
//
// Cost: one screen read per awake agent per pass (dialogEvery), at most dialogMaxPerPass a pass, rotating so none starves; the list reads only the map, never the screen. A prompt counts only once
// the SAME one was on the screen in two passes in a row (a menu that is on screen for a moment while an agent works is not a dialog), and it is gone from the row the pass after its screen no longer shows
// it, or at once when an answer is sent (forgetDialog).

const (
	dialogEvery      = 15 * time.Second
	dialogMaxPerPass = 60
	dialogConfirmAt  = 2 // passes in a row with the same prompt
)

type dialogSeen struct {
	screen   promptScreen
	first    time.Time
	passes   int
	afterMin int
	notify   bool
}

// dialogWatch is the table of prompts seen; its zero value is ready.
type dialogWatch struct {
	mu     sync.Mutex
	seen   map[string]*dialogSeen // by session id
	offset int                    // where the next pass starts in the list of agents
}

// atDialogMinutes is how long an agent may wait at a dialog before it is a Needs you item: 5, this field's own default, separate from the team's health settings (held_notice.after_min is 10 and is
// about the health check's own message). The team's held_notice On switch still turns the Needs you item off (notify).
const atDialogMinutes = 5

func (w *dialogWatch) observe(sid string, screen promptScreen, shown bool, now time.Time, afterMin int, notify bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !shown {
		if e := w.seen[sid]; e != nil {
			dialogGone(sid, e)
		}
		delete(w.seen, sid)
		return
	}
	if w.seen == nil {
		w.seen = map[string]*dialogSeen{}
	}
	e := w.seen[sid]
	if e != nil && !samePrompt(e.screen, screen) {
		dialogGone(sid, e) // answered, and the next prompt is up
	}
	if e == nil || !samePrompt(e.screen, screen) {
		w.seen[sid] = &dialogSeen{screen: screen, first: now, passes: 1, afterMin: afterMin, notify: notify}
		return
	}
	e.passes++
	e.afterMin, e.notify = afterMin, notify
}

func (w *dialogWatch) forget(sid string) {
	w.mu.Lock()
	if e := w.seen[sid]; e != nil {
		dialogGone(sid, e)
	}
	delete(w.seen, sid)
	w.mu.Unlock()
}

// dialogGone is told that the dialog e is no longer on the agent's screen: keys a person pressed while it was there (a digit that answered it, with no Enter after) are not unsent
// text, so the flag they set is dropped. Text typed before the dialog was first seen is kept. A dialog answered before any pass saw it keeps the flag until the person's next Enter:
// the switches are then held, never let through.
func dialogGone(sid string, e *dialogSeen) {
	terminalinput.ClearPersonDraftSince(sid, e.first)
}

// keepOnly drops every entry whose session is not in live (an agent that slept, was archived or ended).
func (w *dialogWatch) keepOnly(live map[string]bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for sid := range w.seen {
		if !live[sid] {
			delete(w.seen, sid)
		}
	}
}

// field is the live row's at_dialog: nil unless the same prompt has been on the agent's screen for two passes. since is when it was first seen. It carries no text of the prompt.
func (w *dialogWatch) field(sid string) any {
	w.mu.Lock()
	defer w.mu.Unlock()
	e := w.seen[sid]
	if e == nil || e.passes < dialogConfirmAt {
		return nil
	}
	return map[string]any{"since": e.first.UTC().Format(time.RFC3339), "after_min": e.afterMin, "notify": e.notify}
}

// options are the numbered options of the dialog the agent stands at, when the same menu has been seen on two passes: their numbers and cleaned labels, at most needsYouOptionsMax, none when it has more or is
// unnumbered (an arrow-and-Enter menu has no key to name). Words only, for the Needs you feed (#19864).
func (w *dialogWatch) options(sid string) []NeedsYouOption {
	w.mu.Lock()
	defer w.mu.Unlock()
	e := w.seen[sid]
	if e == nil || e.passes < dialogConfirmAt || e.screen.Unnumbered || len(e.screen.Options) == 0 || len(e.screen.Options) > needsYouOptionsMax {
		return nil
	}
	var out []NeedsYouOption
	for _, o := range e.screen.Options {
		if o.N < 1 || o.N > 9 || strings.TrimSpace(o.Label) == "" {
			return nil // a menu that cannot be named whole is named in none of it
		}
		out = append(out, NeedsYouOption{N: o.N, Label: needsYouOptionLabel(o.Label)})
	}
	return out
}

// forgetDialog clears an agent's dialog at once (an answer was sent); the next pass sees the screen again.
func (h *SessionsHandler) forgetDialog(sessionID string) { h.dialogs.forget(sessionID) }

// RunDialogWatch runs a pass every dialogEvery until ctx ends.
func (h *SessionsHandler) RunDialogWatch(ctx context.Context) {
	if h.ss == nil || h.terminal == nil {
		return
	}
	t := time.NewTicker(dialogEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		h.dialogPass(ctx, time.Now())
	}
}

// dialogPass is one pass: read the screen of each awake agent (up to dialogMaxPerPass, rotating) and note whether a prompt is on it.
func (h *SessionsHandler) dialogPass(ctx context.Context, now time.Time) {
	lives, err := h.ss.GetAllLiveSessions(ctx)
	if err != nil {
		return
	}
	var awake, opencodeAgents []liveAgent
	live := map[string]bool{}
	for _, ls := range lives {
		if ls.IsSleeping == 1 || ls.IsArchived == 1 || ls.AgentType == at.Terminal {
			continue // a terminal has no agent screen
		}
		if ls.AgentType == at.Opencode { // its questions are its permission cards, from its server: only the dialog timeout looks at them
			opencodeAgents = append(opencodeAgents, liveAgent{ls.SessionID, ls.AgentName, ls.AgentType, ptr.Value(ls.BoardName)})
			live[ls.SessionID] = true
			continue
		}
		awake = append(awake, liveAgent{ls.SessionID, ls.AgentName, ls.AgentType, ptr.Value(ls.BoardName)})
		live[ls.SessionID] = true
	}
	h.dialogs.keepOnly(live)
	h.focus.keepOnly(live)
	terminalinput.KeepPersonDrafts(live) // an agent that ended, slept or was archived keeps no unsent-text flag
	for _, a := range opencodeAgents {
		if ctx.Err() != nil {
			return
		}
		hs, onTeam := h.teamHealth(ctx, a.board)
		if _, _, timeout := dialogMinutesOf(hs, onTeam); timeout > 0 {
			h.opencodeDialogTimeout(ctx, a, timeout, now)
		}
	}
	h.autoRecommend.keepOnly(live)
	keepCodexScreens(live)
	sort.Slice(awake, func(i, j int) bool { return awake[i].sid < awake[j].sid })
	if len(awake) == 0 {
		return
	}
	h.dialogs.mu.Lock()
	start := h.dialogs.offset % len(awake)
	h.dialogs.offset = start + dialogMaxPerPass
	h.dialogs.mu.Unlock()
	n := min(len(awake), dialogMaxPerPass)
	for i := 0; i < n; i++ {
		if ctx.Err() != nil {
			return
		}
		a := awake[(start+i)%len(awake)]
		screen, shown, text, err := h.readPromptScreenText(ctx, a.name, a.agentType, a.sid)
		if err != nil { // a screen that cannot be read says nothing: not a dialog, and not a cleared one either
			continue
		}
		hs, onTeam := h.teamHealth(ctx, a.board)
		after, notify, timeout := dialogMinutesOf(hs, onTeam)
		h.dialogs.observe(a.sid, screen, shown, now, after, notify)
		noteCodexScreen(a.sid, a.agentType, text) // Codex's own word that Full access was refused (task #26137)
		if onTeam && shown {
			h.dialogWaitingTeamLine(ctx, a, hs, now) // the team is told which task and goal wait (dialog_team_line.go)
		}
		if timeout > 0 && shown {
			h.dialogTimeout(ctx, a, timeout, now) // the team's dialog timeout (dialog_timeout.go): only for an agent on a team board that turned it on
		}
		h.autoRecommend.pass(ctx, a, screen, shown, now)
		if open, _ := ptymanager.PromptOnScreen(text); !shown && !open { // a held board nudge goes by itself once the pane is back at its input box, however the person got there: Esc in the terminal sends no hook event and no answer (task #23578)
			h.retrySkippedBoardNudge(ctx, a.sid, a.name, "request_resolved")
		}
	}
}

// liveAgent is the part of a live session a pass needs.
type liveAgent struct{ sid, name, agentType, board string }

// dialogMinutes is how long an agent may wait at a dialog (always atDialogMinutes), whether its team has the notice on (held_notice.On; an agent on no board has it on), and the team's
// dialog timeout: 0 when it is off or the agent is on no board (the notice it would type tells the agent to ask on the board).
func (h *SessionsHandler) dialogMinutes(ctx context.Context, project string) (int, bool, time.Duration) {
	return dialogMinutesOf(h.teamHealth(ctx, project))
}

// teamHealth is the health settings of the agent's team, read once per agent and pass; false when it is on no board.
func (h *SessionsHandler) teamHealth(ctx context.Context, project string) (board.HealthSettings, bool) {
	if h.bs == nil || project == "" {
		return board.HealthSettings{}, false
	}
	return h.bs.GetHealthSettings(ctx, project), true
}

// dialogMinutesOf is dialogMinutes from settings already read.
func dialogMinutesOf(hs board.HealthSettings, onTeam bool) (int, bool, time.Duration) {
	if !onTeam {
		return atDialogMinutes, true, 0
	}
	var timeout time.Duration
	if hs.DialogTimeout.On {
		timeout = time.Duration(hs.DialogTimeout.AfterMin) * time.Minute
	}
	return atDialogMinutes, hs.HeldNotice.On, timeout
}

// dismissedDialogField keeps the state sighting intact while hiding only this
// episode's Needs you notice. The ignored key is persisted on the machine.
func (h *SessionsHandler) dismissedDialogField(sid, ignored string) any {
	field, _ := h.dialogs.field(sid).(map[string]any)
	if field != nil && ignored == "dialog:"+field["since"].(string) {
		field["dismissed"] = true
	}
	return field
}
