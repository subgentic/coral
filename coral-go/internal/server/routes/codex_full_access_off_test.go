package routes

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/ptr"
)

// Task #26137: a Codex row says, quietly, when Full access is turned off on this computer: its launch would be full access and the requirements forbid it, or Codex's own warning was on its
// screen. No other pick and no other agent type gets the note.
func TestCodexRowSaysFullAccessIsOff(t *testing.T) {
	t.Cleanup(func() { codexRefusedOnScreen.Clear() })
	off := false
	probe := func() bool { return off }
	note := func(sid string, ex liveExtra) any { return codexFullAccessOffNoteWith(sid, ex, probe) }
	offChip := map[string]any{"key": "Mode: ", "text": "Approve for me", "title": agent.CodexFullAccessOffNote, "policy": true}
	mode := func(m string) liveExtra { return liveExtra{PermissionMode: ptr.NonEmpty(m)} }

	assert.Nil(t, note("s1", mode("auto")), "Full access allowed: nothing to say")
	off = true
	assert.Equal(t, offChip, note("s1", mode("auto")))
	assert.Equal(t, offChip, note("s1", liveExtra{}), "Default is Auto for Codex")
	assert.Equal(t, offChip, note("s1", liveExtra{PermissionMode: ptr.NonEmpty("plan"), KeepFull: true}), "a kept Full access is full access")
	assert.Nil(t, note("s1", mode("plan")), "Plan keeps its sandbox")
	assert.Nil(t, note("s1", mode("acceptEdits")), "Accept edits keeps its sandbox")

	probe = nil // no probe: only Codex's own word counts
	noteCodexScreen("s2", "claude", "Configured value for `sandbox_mode` is disallowed by requirements")
	noteCodexScreen("s3", "codex", "› Ask for approval")
	assert.Nil(t, note("s2", mode("auto")), "not a Codex")
	assert.Nil(t, note("s3", mode("auto")), "no warning on screen")
	noteCodexScreen("s3", "codex", "⚠ Configured value for `sandbox_mode` is disallowed by requirements; falling back to required value ReadOnly.")
	assert.Equal(t, offChip, note("s3", mode("plan")), "Codex said it refused: said whatever the pick")
	keepCodexScreens(map[string]bool{"s1": true})
	assert.Nil(t, note("s3", mode("plan")), "an agent no longer awake is forgotten")
}

func TestCodexFullAccessOffIsTheOperatorsAlone(t *testing.T) {
	assert.Contains(t, personTextFields, codexFullAccessOffField)
}
