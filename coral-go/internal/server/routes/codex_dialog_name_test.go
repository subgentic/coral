package routes

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24510: Codex's folder-trust dialog at launch is headed "Codex asks: trust this folder?" with its whole text under it, whether the paragraph
// came off the screen wrapped by Codex (each line indented) or by the terminal (one long line cut at the width, no indent after the first).
const codexTrustParagraph = "Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust this folder."

func codexTrustScreen(lines []string) string {
	return strings.Join(lines, "\n") + "\n\n› 1. Trust and continue\n  2. Back to Agent Command Center\n\n  Press enter to continue\n"
}

func TestCodexTrustDialogIsNamedInPlainWords(t *testing.T) {
	codexWrapped := codexTrustScreen([]string{
		"  Trust this folder? Codex can read, edit, and run files here, subject to your",
		"  permission settings. Folder settings can run code automatically, even without",
		"  a model request. Continue only if you trust this folder.",
	})
	full := "  " + codexTrustParagraph
	terminalWrapped := codexTrustScreen([]string{full[:80], full[80:160], full[160:240], full[240:]})
	for name, screen := range map[string]string{"wrapped by Codex": codexWrapped, "wrapped by the terminal": terminalWrapped} {
		t.Run(name, func(t *testing.T) {
			raw, ok := parsePromptScreenFor("codex", screen)
			require.True(t, ok)
			s := namedCodexDialog(raw)
			assert.Equal(t, "Codex asks: trust this folder?", s.Question)
			assert.Empty(t, s.Title)
			assert.Equal(t, codexTrustParagraph, strings.Join(strings.Fields(s.Target), " "), "the whole text, nothing cut")
			assert.Equal(t, []string{"Trust and continue", "Back to Agent Command Center"}, labels(s.Options), "the person's own answers stay")
			assert.Equal(t, raw.AskID, s.AskID, "an answer is still checked against the screen itself")
		})
	}
}

func TestOtherDialogsKeepTheirOwnHeading(t *testing.T) {
	for name, screen := range map[string]string{
		"codex update":                    screenCodexUpdate,
		"a request that quotes the words": "  Run echo 'trust this folder' in the shell?\n\n› 1. Yes, proceed\n  2. No, and tell Codex what to do differently\n\n  Press enter to confirm or esc to cancel\n",
	} {
		t.Run(name, func(t *testing.T) {
			raw, ok := parsePromptScreenFor("codex", screen)
			require.True(t, ok)
			assert.Equal(t, raw, namedCodexDialog(raw))
		})
	}
}
