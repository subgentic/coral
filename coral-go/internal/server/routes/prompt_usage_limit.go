package routes

import (
	"net/http"
	"regexp"
	"strings"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/terminalinput"
)

// Claude Code's usage-limit menu (task #26131): when its weekly or 5-hour limit is hit, the CLI draws "You've hit your weekly limit · resets Dec 16 at 6pm (America/Los_Angeles)", "What do you want to do?" and
// numbered choices (stop and wait, wait here and continue by itself, switch to usage credits), and waits for one. It sends no hook, so it is found by its STRUCTURE on the screen: the CLI's own "hit your ... limit"
// line above a numbered menu that offers to stop or wait. The labels are the screen's own; only each option's role is judged, from its words, so a CLI that words them a little differently still gets its buttons,
// and a screen without the limit line is never this menu (the agent's own text cannot make one: the line must sit among the few lines above the question).

// usageLimitMenu is what a card draws above the choices: the kind of limit, and when it resets as the screen says it.
type usageLimitMenu struct {
	Kind    string `json:"kind"`               // "weekly", "5-hour", or the words the screen puts between "your" and "limit"
	Reset   string `json:"reset,omitempty"`    // as the screen words it: "Dec 16 at 6pm (America/Los_Angeles)"
	ResetAt string `json:"reset_at,omitempty"` // RFC 3339, when the words name a time that reads as one
}

var limitLineRe = regexp.MustCompile(`(?i)you(?:'|’)ve hit your ([a-z0-9][a-z0-9 -]{0,30}?) limit\b(?:\s*[·•|-]\s*(resets?\b.*))?`)
var limitResetWordsRe = regexp.MustCompile(`(?i)^resets?\s+`)

// markUsageLimitMenu sets the usage-limit mark and each option's role on s when the capture is that menu.
func markUsageLimitMenu(s *promptScreen, capture string) {
	if s.Multi || s.Unnumbered || len(s.Options) < 2 || len(s.Options) > 4 {
		return
	}
	roles := make([]string, len(s.Options))
	stopOrWait := false
	for i, o := range s.Options {
		l := normalizeLabel(o.Label)
		switch {
		case strings.Contains(l, "credit"):
			roles[i] = "credits"
		case strings.HasPrefix(l, "wait") || strings.Contains(l, "continue automatically"):
			roles[i], stopOrWait = "wait", true
		case strings.HasPrefix(l, "stop"):
			roles[i], stopOrWait = "stop", true
		}
	}
	if !stopOrWait {
		return
	}
	// the CLI's own line: among the few lines above the question, never further up where the agent's words can be
	var line []string
	lines := strings.Split(strings.ReplaceAll(capture, "\r", ""), "\n")
	first := -1
	for i, l := range lines {
		if promptOptionRe.MatchString(l) {
			first = i
			break
		}
	}
	if first < 0 {
		return
	}
	for i := first - 1; i >= 0 && first-i <= 6; i-- {
		if t := strings.TrimSpace(lines[i]); t != "" {
			line = append(line, t)
		}
	}
	var m []string
	for _, l := range line {
		if m = limitLineRe.FindStringSubmatch(l); m != nil {
			break
		}
	}
	if m == nil {
		return
	}
	menu := &usageLimitMenu{Kind: strings.ToLower(strings.TrimSpace(m[1]))}
	if m[2] != "" {
		menu.Reset = strings.TrimSpace(limitResetWordsRe.ReplaceAllString(strings.TrimSpace(m[2]), ""))
		if at, ok := (jsonl.ClaudeAPIError{Text: "You've hit your " + menu.Kind + " limit · resets " + menu.Reset, At: time.Now()}).ResetsAt(); ok {
			menu.ResetAt = at.UTC().Format(time.RFC3339)
		}
	}
	s.UsageLimit = menu
	for i := range s.Options {
		s.Options[i].Role = roles[i]
	}
}

// cancelUsageLimitMenu is Esc on the menu, for the card's quiet "Not now": it leaves the choice to the terminal. Only while the screen is still that menu (read again inside the agent's lock); anything else is
// refused with nothing sent, so a late click can never Esc an agent's turn.
func (h *SessionsHandler) cancelUsageLimitMenu(w http.ResponseWriter, r *http.Request, name, agentType, sessionID string, screen promptScreen, ok bool) {
	if !ok || screen.UsageLimit == nil || agentType != at.Claude {
		errConflict(w, "The usage-limit menu is no longer open. Check the terminal.")
		return
	}
	if err := h.terminal.SendRawInput(r.Context(), terminalinput.Unclassified, name, []string{"Escape"}, agentType, sessionID); err != nil {
		writeTerminalError(w, err)
		return
	}
	h.hints.forget(sessionID)
	h.forgetPromptReads(sessionID, name, agentType)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "cancelled": true})
}
