package ptymanager

import (
	"regexp"
	"strings"
)

// agyQueuedRe is the end of a line agy draws for each message it holds in its queue while it works: "▸ <the start of the message>... (alt+m to send immediately)". The message is cut to the line's width, and the
// input box below it stays empty (task #28771: the Operator's chat message reached the queue, and the chat said the agent had not confirmed it).
var agyQueuedRe = regexp.MustCompile(`\(alt\+m to send immediately\)`)

// agyWorkingLines is how many lines from the bottom of the screen are read: the queue sits between the spinner and the box, a few lines for a few messages.
const agyWorkingLines = 14

// AgyWorkingOnScreen reports whether the bottom of the screen shows agy working on a turn: its spinner line ("⣷  Working..."), or a message of the person's held in its queue ("(alt+m to send immediately)").
// A message typed then is taken when the turn ends, with no hook until then, and is not in the box: the box is empty and the text is on a queue line, cut to the width.
func AgyWorkingOnScreen(screen string) bool {
	lines := strings.Split(strings.TrimRight(screen, "\n \t"), "\n")
	if len(lines) > agyWorkingLines {
		lines = lines[len(lines)-agyWorkingLines:]
	}
	return busyOnScreen(lines) || agyQueuedRe.MatchString(strings.Join(lines, "\n"))
}
