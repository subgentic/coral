package routes

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/logparse"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/terminalinput"
	"github.com/subgentic/coral/internal/tmux"
)

// errAgentExited is returned for automated input to an agent whose CLI has
// exited and left its terminal at a plain shell prompt (#3219).
var errAgentExited = errors.New("nothing was typed: the agent has exited (its terminal is a plain shell), or its terminal is not running the agent")

// exitLogged holds the sessions whose skipped automated input was already logged.
var exitLogged sync.Map

// terminalLogged holds the terminal agents whose skipped automated input was logged.
var terminalLogged sync.Map

// refusedNotices keeps a refused board notice's log line to once per board and session
// ("<board>\x00<session name>").
var refusedNotices sync.Map

// All of these are forgotten when the session ends (#4057): they are keyed by the session's
// name or id, and would otherwise keep every session the server has run.
func init() {
	ptymanager.OnSessionEnd(func(name string) {
		exitLogged.Delete(name)
		terminalLogged.Delete(name)
		if sid := naming.SessionIDFromName(name); sid != "" {
			exitLogged.Delete(sid)
			terminalLogged.Delete(sid)
			openRequests.Delete(sid) // a session killed with a request open never sends the event that closes it (#7462)
		}
		refusedNotices.Range(func(k, _ any) bool {
			if _, session, _ := strings.Cut(k.(string), "\x00"); session == name {
				refusedNotices.Delete(k)
			}
			return true
		})
	})
}

// automatedInputBlocked reports whether automated input (board notifications and
// nudges, agent UI notifications, auto-accept) must not be typed into an agent's
// terminal because its CLI has exited: a shell would run the text as a command
// (#3219). It logs once per exit. It is never used for input the user types in
// the dashboard. A 'terminal' agent, whose terminal is a shell, never gets automated
// input at all (#3376).
func automatedInputBlocked(ctx context.Context, term any, name, agentType, sessionID, what string) bool {
	key := name
	if sessionID != "" {
		key = sessionID
	}
	// A terminal agent's terminal is a shell: automated text is never typed there (#3376).
	if ptymanager.IsTerminalAgent(name, agentType) {
		if _, already := terminalLogged.LoadOrStore(key, true); !already {
			slog.Info("not typing automated input into a terminal agent's shell", "session", name, "skipped", what)
		}
		return true
	}
	exited, fg := ptymanager.AgentExited(ctx, term, name, agentType, sessionID)
	if exited && ptymanager.NoticeWaitingForLaunch(ctx, term, name, agentType, sessionID) {
		// A freshly launched team's shell may still be starting the CLI when the first task notice arrives (#28196): wait for the adoption watch instead of declaring the CLI exited.
		if blocked, _ := ptymanager.NoticeBlockedWait(ctx, term, name, agentType, sessionID, what); blocked {
			return true
		}
		exited, fg = ptymanager.AgentExited(ctx, term, name, agentType, sessionID)
	}
	if !exited {
		exitLogged.Delete(key)
		// The agent has not exited, but the foreground of its terminal may not be the agent either (a shell or program a person started): notices go only to the recorded agent process (#389).
		blocked, _ := ptymanager.NoticeBlockedWait(ctx, term, name, agentType, sessionID, what)
		return blocked
	}
	if _, already := exitLogged.LoadOrStore(key, true); !already {
		slog.Warn("agent CLI has exited; not typing into its shell", "session", name, "foreground", fg, "skipped", what)
	}
	return true
}

// sendAutomated types board-generated text (a notification or nudge) into an
// agent's terminal, unless its CLI has exited (#3219). Always as one line: a newline in
// a name or preview would be an Enter keystroke (#3376). It goes through the
// automated-input gate: held while the agent waits on a prompt (#3431).
//
// project is the board the text is about. It is typed only into a session subscribed on that
// board, and only into exactly that session: its agent type and id go to the terminal, which
// then never resolves the name another way (#3864).
func (h *BoardHandler) sendAutomated(ctx context.Context, project, sessionName, text string) error {
	agentType, sessionID, err := h.noticeTarget(ctx, project, sessionName)
	if err != nil {
		if _, seen := refusedNotices.LoadOrStore(project+"\x00"+sessionName, true); !seen {
			slog.Warn("board notice refused", "board", project, "session", sessionName, "error", err)
		}
		return err
	}
	if h.idleWaker != nil && !h.idleWaker(ctx, sessionID) { // an auto-asleep agent is woken first and the text waits for it; one that cannot be woken keeps the text unsent, as a sleeper always did (#12111)
		return errNoticeTarget
	}
	return deliverAutomated(ctx, h.terminal, sessionName, agentType, sessionID, board.OneLine(text), "board message")
}

// errNoticeTarget is why a board notice was not typed into a session.
var errNoticeTarget = errors.New("not this board's agent session")

// noticeTarget is the exact session a notice about project may be typed into: sessionName
// must be an agent session ("<type>-<id>"), subscribed on project, and live as that type.
// Anything else, or a failed lookup, refuses.
func (h *BoardHandler) noticeTarget(ctx context.Context, project, sessionName string) (string, string, error) {
	agentType, sessionID := logparse.ParseSessionName(sessionName)
	if sessionID == "" || h.bs == nil {
		return "", "", fmt.Errorf("%w: %q is not an agent session", errNoticeTarget, sessionName)
	}
	on, err := h.bs.SessionSubscribedOn(ctx, project, sessionName)
	if err != nil {
		return "", "", err
	}
	if !on {
		return "", "", fmt.Errorf("%w: the session is not subscribed on this board", errNoticeTarget)
	}
	if h.liveSessionType != nil {
		liveType, ok, err := h.liveSessionType(ctx, sessionID)
		if err != nil {
			return "", "", err
		}
		if !ok || !strings.EqualFold(liveType, agentType) {
			return "", "", fmt.Errorf("%w: no live %s session with that id", errNoticeTarget, agentType)
		}
	}
	return agentType, sessionID, nil
}

// deliverAutomated is how every automated sender in this package types into an
// agent (#3431): not into an exited agent's shell or a terminal agent
// (automatedInputBlocked), and only when the agent isn't waiting on a prompt
// (ptymanager.DeliverAutomated holds it until the prompt is gone).
func deliverAutomated(ctx context.Context, term ptymanager.SessionTerminal, name, agentType, sessionID, text, what string) error {
	return deliverAutomatedWhile(ctx, term, name, agentType, sessionID, text, what, nil)
}

func deliverAutomatedWhile(ctx context.Context, term ptymanager.SessionTerminal, name, agentType, sessionID, text, what string, wanted func(context.Context) error) error {
	_, err := deliverAutomatedOutcome(ctx, term, name, agentType, sessionID, text, what, wanted)
	return err
}

// deliverAutomatedOutcome is deliverAutomatedWhile that also says whether the text was typed (ptymanager.Sent) or the gate skipped it.
func deliverAutomatedOutcome(ctx context.Context, term ptymanager.SessionTerminal, name, agentType, sessionID, text, what string, wanted func(context.Context) error) (ptymanager.Delivery, error) {
	check := func(ctx context.Context) error {
		if wanted != nil {
			if err := wanted(ctx); err != nil {
				return err
			}
		}
		if automatedInputBlocked(ctx, term, name, agentType, sessionID, what) {
			return errAgentExited
		}
		return nil
	}
	if err := check(ctx); err != nil {
		return ptymanager.Skipped, err
	}
	return ptymanager.DeliverAutomated(ctx, ptymanager.AutomatedInput{
		Term: term, Name: name, AgentType: agentType, SessionID: sessionID,
		Text: text, What: what,
		// As a bracketed paste where the agent takes one: a menu ignores it (#3457).
		Paste: true,
		Ready: check,
		Send: func(ctx context.Context) error {
			// Re-checked at send time too: a held send may be typed much later.
			if err := check(ctx); err != nil {
				return err
			}
			return term.SendInput(ctx, terminalinput.Coral, name, text, agentType, sessionID) // Coral's own text
		},
	})
}

// sendAutomatedHTTP sends input an automated HTTP caller asked for, through the
// gate. When it is held it answers 202 itself and reports true; on an error it
// answers it and reports true; when it was typed it reports false and the
// handler answers as usual.
func (h *SessionsHandler) sendAutomatedHTTP(w http.ResponseWriter, r *http.Request, name, agentType, sessionID, text, what string, send func(context.Context) error) bool {
	delivery, err := ptymanager.DeliverAutomated(r.Context(), ptymanager.AutomatedInput{
		Term: h.terminal, Name: name, AgentType: agentType, SessionID: sessionID,
		Text: text, What: "automated " + what, Send: send,
	})
	if err != nil {
		writeTerminalError(w, err)
		return true
	}
	if delivery == ptymanager.Skipped {
		// Nothing was typed (a prompt or menu is open, the input box holds a person's text, or the screen could not be read): the caller is told, and nothing is kept.
		writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "skipped": true,
			"note": "nothing was typed: " + skippedWhy(name)})
		return true
	}
	return false
}

// Retrying a notice that must follow a key Coral sent (the dialog timeout's close, the recommended pick): the gate held it for a passing reason, so the gate is asked again every
// noticeRetryEvery for up to noticeRetryFor. A lasting reason (a cmd shell, notices paused, unsent text, a draft) ends it at once. It never types outside the gate: each try is a whole
// deliverAutomatedOutcome. The caller says "not told" only after the tries end.
var (
	noticeRetryEvery = 1500 * time.Millisecond // a test shortens it
	noticeRetryFor   = 20 * time.Second
)

// passingHoldReasons are the gate's reasons that pass by themselves: a program the agent started is reading the terminal (a hook, a short tool), or the agent is not in the foreground yet.
var passingHoldReasons = []string{tmux.ReasonChildReads, tmux.ReasonForeground, tmux.ReasonBackground}

// deliverNoticeRetrying is deliverAutomatedOutcome, asked again while the gate holds the text for a passing reason (Security's #6911).
func deliverNoticeRetrying(ctx context.Context, term ptymanager.SessionTerminal, name, agentType, sessionID, text, what string) (ptymanager.Delivery, error) {
	deadline := time.Now().Add(noticeRetryFor)
	for {
		d, err := deliverAutomatedOutcome(ctx, term, name, agentType, sessionID, text, what, nil)
		if err == nil && d == ptymanager.Sent {
			return d, nil
		}
		if !heldForAPassingReason(name) || time.Now().Add(noticeRetryEvery).After(deadline) {
			return d, err
		}
		select {
		case <-ctx.Done():
			return d, ctx.Err()
		case <-time.After(noticeRetryEvery):
		}
	}
}

// heldForAPassingReason says the gate's last hold of the session's text was for a passing reason.
func heldForAPassingReason(name string) bool {
	s, ok := ptymanager.SkippedOf(name)
	if !ok {
		return false
	}
	for _, r := range passingHoldReasons {
		if strings.Contains(s.Why, r) {
			return true
		}
	}
	return false
}
