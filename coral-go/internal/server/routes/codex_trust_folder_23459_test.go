package routes

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #23459: Codex 0.172 asks "Trust this folder?" with "Trust and continue" as its first option. It is a trust dialog by its question, so an answer to it lists under Permissions like Codex's older trust question;
// an agent's own question that says "trust" is none.
func TestCodexTrustThisFolderIsATrustDialog(t *testing.T) {
	q := "Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust this folder."
	s := promptScreen{Question: q, Options: []promptOption{{N: 1, Label: "Trust and continue"}, {N: 2, Label: "Back to Agent Command Center"}}}
	assert.True(t, trustDialogOf(s))
	assert.Equal(t, activityTrustDialog, trustDialogTitle(s))
	assert.False(t, trustDialogOf(promptScreen{Question: "Trust this plan? Pick one", Options: []promptOption{{N: 1, Label: "Yes"}}}))
	assert.False(t, isFolderTrustMenu(s), "it is not Claude's menu: no Yes is ever offered for it (only labelled)")
}
