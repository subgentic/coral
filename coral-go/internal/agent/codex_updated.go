package agent

import "strings"

// codexUpdatedEnd is how Codex's self-update ends before the process exits ("Update ran successfully! Please restart Codex."), with no spaces, so a wrapped line reads the same.
const codexUpdatedEnd = "updateransuccessfully!pleaserestartcodex."

// CodexUpdatedAtBottom reports whether the screen ends with Codex's "Update ran successfully! Please restart Codex." and then the shell's prompt (#28979): Codex's "Update now" installs the new
// version and exits, leaving the agent's terminal at its shell. Only the bottom is read: the same words higher up, or followed by other output or a typed command, are not the shell's latest answer.
func CodexUpdatedAtBottom(screen string) bool {
	rows := strings.Split(strings.ReplaceAll(screen, "\r\n", "\n"), "\n")
	for len(rows) > 0 && strings.TrimSpace(rows[len(rows)-1]) == "" {
		rows = rows[:len(rows)-1]
	}
	if len(rows) < 2 || !looksLikePrompt(rows[len(rows)-1]) {
		return false
	}
	rows = rows[:len(rows)-1]
	// A prompt wrapped over two rows leaves its first piece above; the message itself may wrap over up to three rows in a narrow pane.
	for skip := 0; skip <= 1; skip++ {
		tail := ""
		for i, taken := len(rows)-1-skip, 0; i >= 0 && taken < 3; i-- {
			if strings.TrimSpace(rows[i]) == "" {
				if tail == "" {
					continue
				}
				break
			}
			tail = strings.ToLower(strings.Join(strings.Fields(rows[i]), "")) + tail
			taken++
			if strings.HasSuffix(tail, codexUpdatedEnd) {
				return true
			}
		}
	}
	return false
}
