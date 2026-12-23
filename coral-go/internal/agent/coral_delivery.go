package agent

import (
	"regexp"
	"strings"
)

// IsCoralDelivery reports whether a user turn's text is something Coral itself typed into the agent (#10046): the unread-messages nudge, a task notice, the health check, a wait notice, a Coral
// notice, Claude Code's stop-hook block. The transcript records these as the user's own turns, but they are not what a person asked: a session's first prompt, and the goal made from its requests,
// must skip them. It mirrors the dashboard's isCoralNudge (pending_messages.js), which reads the same words for the chat; the server's own flag (coral_notice) is used where a message carries one.
func IsCoralDelivery(content string) bool {
	text := normalizeDelivery(content)
	if text == "" {
		return false
	}
	if _, typed := SplitNudge(content); typed != "" {
		return false // the nudge and a person's lines in one turn: the turn is the person's (#19534)
	}
	return matchesDelivery(text)
}

func matchesDelivery(text string) bool {
	for _, re := range coralDeliveryRes {
		if re.MatchString(text) {
			return true
		}
	}
	return false
}

var (
	coralDeliveryRes = []*regexp.Regexp{
		regexp.MustCompile(`(?i)^You have (?:\d+ )?unread messages? on the message board`),
		regexp.MustCompile(`(?i)^You have tasks available`),
		regexp.MustCompile(`(?i)^You have a new task in Coral \(#\d+:`),
		regexp.MustCompile(`(?i)^\[Task #\d+[^\]]*\]`),
		regexp.MustCompile(`(?i)^\[New Task #\d+[^\]]*\]`),
		regexp.MustCompile(`(?i)^\[Wait resolved\]`),
		regexp.MustCompile(`(?i)^\[Coral\b[^\]]*\]`),
		regexp.MustCompile(`(?i)^Stop hook feedback:`),
	}
	pastedRe        = regexp.MustCompile(`(?s)^<pasted_content(?:\s+id="[^"<>]*")?\s*>(.*)</pasted_content(?:\s+id="[^"<>]*")?\s*>$`) // Claude Code closes a paste with the id again, </pasted_content id="1"> (the dashboard's pasted_content.js reads both forms)
	leadingSlashRe  = regexp.MustCompile(`^(?:/[a-zA-Z0-9_-]+\s*)+`)
	healthPrefixRe  = regexp.MustCompile(`(?i)^\[Coral health check\]\s*`)
	notifyPrefixRe  = regexp.MustCompile(`(?i)^@[^@\n\r]+?\s+(?:You have|\[Task #|\[New Task #|\[Wait resolved\]|\[Coral\b)`)
	notifyKeepStart = regexp.MustCompile(`(?i)(?:You have|\[Task #|\[New Task #|\[Wait resolved\]|\[Coral\b)`)
)

// normalizeDelivery reads a turn the way the dashboard does: a long notice reaches the agent as a paste, which Claude Code records wrapped in pasted_content tags; an agent that prefixes its
// input with a slash command ("/plan ") and a notification tag ("@QA Engineer ") are looked through.
func normalizeDelivery(content string) string {
	text := strings.TrimSpace(content)
	if m := pastedRe.FindStringSubmatch(text); m != nil {
		text = strings.TrimSpace(m[1])
	}
	text = strings.TrimSpace(leadingSlashRe.ReplaceAllString(text, ""))
	if loc := notifyPrefixRe.FindStringIndex(text); loc != nil && strings.HasPrefix(text, "@") {
		if k := notifyKeepStart.FindStringIndex(text[1:]); k != nil {
			text = text[1+k[0]:]
		}
	}
	return text
}

// deliveryLineRes are the notices Coral types as ONE fixed line (routes/typed_notices.go: every label in them is cut to one line, nothing else is free text): the unread-messages nudge, a task completed, a wait
// resolved, a task reminder or stall, the review pool. A turn that starts with any number of these lines and goes on with other text is a person's turn that the agent was too busy to take at once (#19534, #28728).
// They are matched whole, to the end of the line: a notice with a body (a task with its description, a stop-hook block) is never taken apart.
var deliveryLineRes = []*regexp.Regexp{
	regexp.MustCompile(`^You have (?:\d+ )?unread messages? on the message board\.(?: Run 'coral-board read' to see them\.` + crossBoardNudgeTail + `)?$`),
	regexp.MustCompile(`^\[Task #\d+ completed by [^\]\r\n]+\] Outcome: [a-z]+\. Run 'coral-board task detail \d+' to see the message\.$`),
	regexp.MustCompile(`^\[Wait resolved\] [^\r\n]+ Run 'coral-board (?:read|task detail \d+)' to (?:see the message|review)\.` + crossBoardNudgeTail + `$`), // the wait notice for a message from another board ends with the same sentence (routes/typed_notices.go, task #28778)
	regexp.MustCompile(`^\[Task #\d+ (?:reminder|stalled)\] [^\r\n]+\.$`),
	regexp.MustCompile(`^\[Coral review pool\] A review is waiting\. [^\r\n]+$`),
}

// gluedNudgeRe finds the full unread-messages nudge at the start of a line with words typed straight after it on the SAME line, no line break between (#28737: a nudge whose Enter had not gone yet when the person's chat message was typed into the same box). Only the
// complete wording is cut (it ends in "see them.", or in the cross-board sentence after it), so a sentence that merely begins like a nudge is left whole.
var gluedNudgeRe = regexp.MustCompile(`^(You have (?:\d+ )?unread messages? on the message board\. Run 'coral-board read' to see them\.` + crossBoardNudgeTail + `)[ \t]*(\S.*)$`)

// crossBoardNudgeTail is the sentence the nudge ends with when the newest unread message is from another board (background/notifier.go, #9054): part of Coral's nudge, so it stays in the
// Coral reminder and is never read as a person's words (the Operator on v2.1.58, task #28760). Optional; whatever is typed after it is still the person's.
const crossBoardNudgeTail = `(?: Message #\d+ is from another board; 'coral-board read' shows how to answer it\.)?`

// unglueNudge puts the line break back between each leading nudge and the words typed right after it on the same line (the leading lines only: a nudge quoted further down is not touched).
func unglueNudge(text string) string {
	lines := strings.Split(text, "\n")
	var out []string
	for i, l := range lines {
		t := strings.TrimSpace(l)
		if t == "" || isDeliveryLine(t) { // a whole notice first: the cross-board sentence is optional in gluedNudgeRe, so it would otherwise be cut off as if typed (task #28760)
			out = append(out, l)
			continue
		}
		if m := gluedNudgeRe.FindStringSubmatch(t); m != nil {
			out = append(out, m[1])
			lines[i] = m[2]
			// the rest of the line may start with another glued nudge: look at it again
			rest := unglueNudge(m[2])
			out = append(out, strings.Split(rest, "\n")...)
			return strings.Join(append(out, lines[i+1:]...), "\n")
		}
		break
	}
	return text
}

func isDeliveryLine(line string) bool {
	for _, re := range deliveryLineRes {
		if re.MatchString(line) {
			return true
		}
	}
	return false
}

// SplitNudge separates the one-line notices Coral typed at the start of a turn from what a person typed after them (#19534, #28728): when the agent was busy, Coral's nudges and the person's typed lines were sent together
// and are one user turn in the transcript, which was read as a delivery and skipped whole, so the person's words vanished from the chat or sat inside the "Coral reminder" box. nudge is the notice lines, one per line; typed is ""
// (and nudge too) when the turn is not notice lines followed by more text.
func SplitNudge(content string) (nudge, typed string) {
	text := strings.TrimSpace(content)
	if m := pastedRe.FindStringSubmatch(text); m != nil {
		text = strings.TrimSpace(m[1])
	}
	lines := strings.Split(unglueNudge(text), "\n")
	var notices []string
	i := 0
	for ; i < len(lines); i++ {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		if !isDeliveryLine(line) {
			break
		}
		notices = append(notices, line)
	}
	if len(notices) == 0 || i >= len(lines) {
		return "", ""
	}
	typed = strings.TrimSpace(strings.Join(lines[i:], "\n"))
	if typed == "" || matchesDelivery(normalizeDelivery(typed)) {
		return "", "" // notice lines followed by another Coral delivery are still all Coral's, not the person's
	}
	return strings.Join(notices, "\n"), typed
}

// PersonText is the turn's text without a leading nudge line: what a person typed.
func PersonText(content string) string {
	if _, typed := SplitNudge(content); typed != "" {
		return typed
	}
	return content
}
