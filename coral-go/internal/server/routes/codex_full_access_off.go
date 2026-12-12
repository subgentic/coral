package routes

import (
	"strings"
	"sync"

	"github.com/subgentic/coral/internal/agent"
)

// codexFullAccessOffField is the row key that says, once and quietly, why a Codex agent runs as Approve for me and not with the full access its mode stands for (task #26137): Full access
// is turned off on this computer (agent.CodexFullAccessDisallowed). It is there when a launch of the row would be full access and the computer's requirements forbid it (the launch builder
// turned it into Approve for me), or when Codex's own warning that a launch value is disallowed by requirements was seen on the agent's screen. Like the other keys that say who runs with
// what access it is the Operator's alone (personTextFields, dropOwnerOnlyCodexFields).
const codexFullAccessOffField = "codex_full_access_off"

// codexRefusedOnScreen holds the Codex sessions whose screen showed Codex's "disallowed by requirements" warning, by session id. The dialog watch fills it and drops the agents that are
// no longer awake.
var codexRefusedOnScreen sync.Map

// noteCodexScreen records a Codex agent's screen that shows Codex's refusal.
func noteCodexScreen(sid, agentType, text string) {
	if agentType == "codex" && strings.Contains(text, agent.CodexFullAccessRefusedMarker) {
		codexRefusedOnScreen.Store(sid, true)
	}
}

// keepCodexScreens forgets the agents that are not in live.
func keepCodexScreens(live map[string]bool) {
	codexRefusedOnScreen.Range(func(k, _ any) bool {
		if sid, _ := k.(string); !live[sid] {
			codexRefusedOnScreen.Delete(k)
		}
		return true
	})
}

// codexFullAccessOffNote is the key's value for a Codex row: the chip the dashboard draws as it is ({key, text, title, policy}: a quiet note, not a warning), or nil.
func codexFullAccessOffNote(sid string, ex liveExtra) any {
	return codexFullAccessOffNoteWith(sid, ex, agent.CodexFullAccessProbe)
}

// codexFullAccessOffNoteWith is codexFullAccessOffNote with the computer's Full access probe passed in (nil: no policy known), so a test gives its own without changing the package's shared one.
func codexFullAccessOffNoteWith(sid string, ex liveExtra, probe func() bool) any {
	if !codexFullAccessOff(sid, ex, probe) {
		return nil
	}
	return map[string]any{"key": "Mode: ", "text": "Approve for me", "title": agent.CodexFullAccessOffNote, "policy": true}
}

func codexFullAccessOff(sid string, ex liveExtra, probe func() bool) bool {
	if _, seen := codexRefusedOnScreen.Load(sid); seen {
		return true
	}
	if probe == nil || !probe() {
		return false
	}
	sandbox, approval := codexLaunchPair(ex.Flags, ex.Capabilities, ex.PermissionMode, ex.KeepFull)
	return sandbox == "danger-full-access" && approval == "never"
}
