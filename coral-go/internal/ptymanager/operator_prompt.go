package ptymanager

import (
	"regexp"
	"strings"
)

// The kinds of prompt only the Operator may answer (task #27280). A kind is a fixed phrase: nothing the screen shows (an account name, an address, an organisation, a URL, a code) is ever carried in one.
const (
	OperatorSignIn      = "sign-in"            // the CLI asks which account to use, or for the person to sign in
	OperatorTrust       = "folder trust"       // the CLI asks whether to trust the folder it was started in
	OperatorAPIKey      = "API key"            // the CLI asks for an API key
	OperatorUsageChoice = "usage-limit choice" // the CLI asks what to do about a usage limit (wait, switch model, upgrade)
	OperatorPermission  = "permission"         // the CLI asks the person to approve something that widens what it may do
)

var (
	apiKeyEntryRe  = regexp.MustCompile(`(?i)^\W*(enter|paste|provide|input)\b.*\bapi[ _-]?key\b`)
	usageChoiceRe  = regexp.MustCompile(`(?i)(stop and wait for limit to reset|wait for (your )?limit to reset|upgrade your plan|switch to (extra|pay)[- ]?(as[- ]you[- ]go )?usage)`)
	numberedRowRe  = regexp.MustCompile(`(?m)^\W*[1-9][.)]\s+\S`)
	selectedRowRe  = regexp.MustCompile(`(?m)^\s*[❯›>]\s+\S`)
	apiKeyPromptRe = regexp.MustCompile(`(?i)\bapi[ _-]?key\b`)
)

// OperatorPromptOnScreen is the kind of prompt open on an agent's screen that only the Operator may answer, or "" when there is none. It reads the bottom of the screen only, and not what is above the agent's input box,
// so a reply that quotes a prompt is not one. It never answers: its caller shows the Operator a fixed kind, and types nothing.
func OperatorPromptOnScreen(agentType, screen string) string {
	if ok, _ := ClaudeLoginOnScreen(screen); ok || ClaudeAccountMenuOnScreen(screen) {
		return OperatorSignIn
	}
	if CodexRateLimitNoticeOnScreen(screen) {
		return OperatorUsageChoice
	}
	if CodexHooksReviewOnScreen(screen) || CodexFullAccessConfirmOnScreen(screen) {
		return OperatorPermission
	}
	lines := tailLines(screenText(screen), loginScreenLines)
	for i := len(lines) - 1; i >= 0; i-- {
		if isInputBoxLine(lines[i]) {
			break
		}
		if apiKeyEntryRe.MatchString(lines[i]) {
			return OperatorAPIKey
		}
	}
	open, _ := PromptOnScreen(screen)
	if !open {
		return ""
	}
	text := strings.Join(tailLines(screenText(screen), 25), "\n")
	switch {
	case usageChoiceRe.MatchString(text) && numberedRowRe.MatchString(text):
		return OperatorUsageChoice
	case StartupPromptOnScreen(screen) == StartupTrust:
		return OperatorTrust
	case apiKeyPromptRe.MatchString(text) && (numberedRowRe.MatchString(text) || selectedRowRe.MatchString(text)):
		return OperatorAPIKey
	}
	return ""
}
