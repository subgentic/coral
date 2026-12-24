package agent

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// #28979: the screen the Operator sent after "Update now": Codex says to restart it and the shell's prompt follows.
func TestCodexUpdatedAtBottom(t *testing.T) {
	done := "Codex CLI 0.180.0 installed successfully.\n\n🎉 Update ran successfully! Please restart Codex.\n"
	for name, screen := range map[string]string{
		"zsh":              done + "me@Mac coralhub-site % \n\n",
		"bash":             done + "me@box:~/w$ ",
		"powershell, CRLF": "🎉 Update ran successfully! Please restart Codex.\r\nPS D:\\w> ",
		"wrapped message":  "🎉 Update ran successfully! Please\nrestart Codex.\n% ",
		"two-line prompt":  done + "me@Mac in ~/code\n❯ ",
	} {
		assert.True(t, CodexUpdatedAtBottom(screen), name)
	}
	for name, screen := range map[string]string{
		"empty":                   "",
		"prompt alone":            "me@Mac w % ",
		"still running, no shell": done,
		"other output after":      done + "me@Mac w % ls\nREADME.md\nme@Mac w % ",
		"a command typed":         done + "me@Mac w % codex",
		"a plain exit":            "To continue this session, run codex resume abc\nme@Mac w % ",
		"a failed update":         "Error: update failed. Please restart Codex.\nme@Mac w % ",
		"words higher up":         "Update ran successfully! Please restart Codex.\na\nb\nc\nd\nme@Mac w % ",
	} {
		assert.False(t, CodexUpdatedAtBottom(screen), name)
	}
}
