package ptymanager

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #23459: Codex 0.172's folder-trust question ("Trust this folder? ... 1. Trust and continue"). The text is the one the Inbox row showed in beta walk 7 (task #23403, screenshot 20-inbox-trust); no live Codex was run.
const codexTrustThisFolder = "  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust this folder.\n\n› 1. Trust and continue\n  2. Back to Agent Command Center\n\n  Press enter to continue\n"

func TestCodexTrustThisFolderIsAnOpenStartupTrustQuestion(t *testing.T) {
	open, why := PromptOnScreen(codexTrustThisFolder)
	assert.True(t, open, why)
	assert.True(t, isPromptHold(why), "a person's question holds an agent: %s", why)
	assert.Equal(t, StartupTrust, StartupPromptOnScreen(codexTrustThisFolder))
	assert.False(t, InputBoxOnScreen(codexTrustThisFolder))
}
