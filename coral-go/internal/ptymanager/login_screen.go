package ptymanager

import (
	"regexp"
	"strings"
)

// claudeLoginRe matches the lines of Claude Code's sign-in screens (#3830, captured from
// 2.1.301 in testdata/screens/claude/2.1.301): the first-run login method menu, and the OAuth
// step that shows a URL and waits for the code. Both are drawn before the CLI writes a
// transcript, so no CLI signal reports them; once a transcript exists, its API errors do.
var claudeLoginRe = regexp.MustCompile(`^\s*(Select login method:|Paste code here if prompted|Browser didn't open\? Use the url below to sign in)`)

// loginScreenLines: the bottom lines read. The OAuth screen's URL wraps over several lines
// between its first line and the code prompt; an earlier screen still in the scrollback above a
// finished login is never read.
const loginScreenLines = 14

// ClaudeLoginOnScreen reports whether the bottom of a Claude agent's screen is one of its
// sign-in screens, and which line said so. Only what is below the agent's input box counts: a
// reply that quotes a login line sits above the box (the login method menu's "❯ 1." marker is
// a menu option, not the box).
func ClaudeLoginOnScreen(screen string) (bool, string) {
	lines := tailLines(screenText(screen), loginScreenLines)
	for i := len(lines) - 1; i >= 0; i-- {
		l := lines[i]
		if isInputBoxLine(l) {
			break
		}
		if m := claudeLoginRe.FindStringSubmatch(l); m != nil {
			return true, strings.TrimSuffix(m[1], ":")
		}
	}
	return false, ""
}

var (
	claudeAccountCopyRe = regexp.MustCompile(`^\W*\d?\.?\s*Copy to .+ and continue`)
	claudeAccountExitRe = regexp.MustCompile(`^\W*\d?\.?\s*Exit Claude Code\s*$`)
)

// ClaudeAccountMenuOnScreen reports whether the bottom of a Claude agent's screen is the menu Claude draws when a session another account started is
// resumed (#26465): "Exit Claude Code", "Copy to <account> and continue" and the other account choices. The agent waits for the person, who picks the
// account in the terminal. Only what is below the input box counts, like the sign-in screens: a reply that quotes the menu sits above the box.
func ClaudeAccountMenuOnScreen(screen string) bool {
	var copyTo, exit bool
	lines := tailLines(screenText(screen), loginScreenLines)
	for i := len(lines) - 1; i >= 0; i-- {
		l := lines[i]
		if claudeAccountCopyRe.MatchString(l) {
			copyTo = true
			continue
		}
		if claudeAccountExitRe.MatchString(l) { // the selected choice starts with the same arrow as the input box: check the menu lines first
			exit = true
			continue
		}
		if isInputBoxLine(l) {
			break
		}
	}
	return copyTo && exit
}
