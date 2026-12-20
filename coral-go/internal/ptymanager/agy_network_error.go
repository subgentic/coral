package ptymanager

import (
	"regexp"
	"strings"
)

// Antigravity (agy) stops on a transient banner when it cannot reach its server: "There was a network issue connecting to the server" (task #28368). It says so only on its own screen and fires no hook, so a
// scheduled watcher that hit it sat frozen for ~30 hours looking like an agent with nothing to do. The health monitor reads the screen, as it does for a usage limit (agy_quota.go) and a refused Codex model.

// agyNetworkErrorRe: the banner starts its line (behind any bullet or box mark agy draws); a program's echo of the sentence inside other text is not the banner. The sentence can wrap, so only its start is matched.
var agyNetworkErrorRe = regexp.MustCompile(`(?i)^\s*[^\pL\pN\s]{0,3}\s*(?:error:?\s*)?there\s+was\s+a\s+network\s+issue\s+connecting\b`)

// agyNetworkErrorLines is how much of the screen's bottom counts: the banner scrolls away once agy works again.
const agyNetworkErrorLines = 12

// AgyNetworkErrorOnScreen reports whether agy's screen shows its network-error banner near the bottom.
func AgyNetworkErrorOnScreen(screen string) bool {
	lines := tailLines(screenText(screen), agyNetworkErrorLines)
	for i := len(lines) - 1; i >= 0; i-- {
		if agyNetworkErrorRe.MatchString(lines[i]) {
			return true
		}
	}
	return false
}

// ScreenTail is the last n non-empty lines of a terminal screen, escape sequences stripped, for a health item that shows what the agent's terminal says (task #28368). The lines are the agent's own screen text: the caller
// must sanitise them (teamhealth.TerminalTail) before showing them anywhere.
func ScreenTail(screen string, n int) []string {
	if n <= 0 {
		return nil
	}
	var out []string
	for _, l := range strings.Split(strings.ReplaceAll(screenText(screen), "\r", ""), "\n") {
		if t := strings.TrimRight(l, " \t\u00a0"); strings.TrimSpace(t) != "" {
			out = append(out, t)
		}
	}
	if len(out) > n {
		out = out[len(out)-n:]
	}
	return out
}
