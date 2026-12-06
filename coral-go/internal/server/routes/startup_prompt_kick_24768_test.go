package routes

import (
	"context"
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// Task #24768: a Codex agent's first screen read can come before its CLI has drawn the folder-trust dialog. That reading ("not waiting") was in the shared
// /ws/coral list, which is rebuilt only every few seconds, so a page that opened just after the dialog came up kept a row with no startup line and a chat
// card with no text until the next tick. A reading that changes kicks the feed; one that says the same, or a first one, does not.
func TestStartupReadingThatChangesKicksTheFeed(t *testing.T) {
	t.Setenv("CLAUDE_PROJECTS_DIR", t.TempDir())
	t.Setenv("CODEX_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	_, h, mock, ss := setupSessionsTestServer(t)
	h.terminal = paneScreenTerminal{mock}
	ctx := context.Background()
	sid := "eeeeeeee-2476-8000-8000-000000024768"
	name := naming.SessionName("codex", sid)
	mock.addSession(name, "/tmp/project")
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "codex", AgentName: "starting", WorkingDir: "/tmp/project"}))
	kicks := func() uint64 { h.wsList.mu.Lock(); defer h.wsList.mu.Unlock(); return h.wsList.kickGen }
	screen := func(s string) {
		mock.mu.Lock()
		mock.outputs[name] = s
		mock.mu.Unlock()
	}
	expire := func() { // the reading is older than loginScreenTTL: the next state reads the screen again
		h.startupScreens.mu.Lock()
		defer h.startupScreens.mu.Unlock()
		for k, r := range h.startupScreens.m {
			r.at = r.at.Add(-2 * loginScreenTTL)
			h.startupScreens.m[k] = r
		}
	}
	dialog := codexTrustScreen(wrapAtSpaces("  "+codexTrustParagraph, 80))

	screen("\n\n\n")
	k0 := kicks()
	st := h.deriveSingleSessionState(ctx, sid, 0)
	assert.NotEqual(t, "startup", st.WaitingKind, "nothing drawn yet")
	assert.Equal(t, k0, kicks(), "a first reading with no dialog changes nothing")

	screen(dialog)
	st = h.deriveSingleSessionState(ctx, sid, 0)
	assert.NotEqual(t, "startup", st.WaitingKind, "the blank reading is still young")
	assert.Equal(t, k0, kicks())

	expire()
	st = h.deriveSingleSessionState(ctx, sid, 0)
	assert.Equal(t, "startup", st.WaitingKind)
	assert.Equal(t, "Codex asks: trust this folder?", st.WaitingSummary)
	assert.Equal(t, k0+1, kicks(), "the dialog came up: the feed is rebuilt now")

	h.deriveSingleSessionState(ctx, sid, 0)
	expire()
	h.deriveSingleSessionState(ctx, sid, 0)
	assert.Equal(t, k0+1, kicks(), "the same reading again (kept or read again) kicks nothing")

	expire()
	screen("\n\n\n")
	st = h.deriveSingleSessionState(ctx, sid, 0)
	assert.NotEqual(t, "startup", st.WaitingKind)
	assert.Equal(t, k0+2, kicks(), "the dialog went: the feed is rebuilt now")

	// A first reading kicks nothing, whatever it finds: every list built after it has it (an answer to a dialog reads it first, and a refused answer must not refresh the feed, #8040).
	h.startupScreens = loginScreens{stampDecides: true}
	screen(dialog)
	h.deriveSingleSessionState(ctx, sid, 0)
	assert.Equal(t, k0+2, kicks())
}
