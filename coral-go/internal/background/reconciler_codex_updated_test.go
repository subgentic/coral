package background

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

const codexUpdatedScreen = "🎉 Update ran successfully! Please restart Codex.\nme@Mac w % "

func codexUpdatedFixture(t *testing.T, agentType, fg, screen string) (*store.SessionStore, *missingCLIRuntime, *SessionReconciler, *[]string) {
	t.Helper()
	ss, rt, r := newMissingCLIFixture(t)
	registerAwake(t, ss, agentType, testUUID)
	rt.listed = []AgentInfo{{AgentType: agentType, SessionID: testUUID}}
	name := FormatSessionName(agentType, testUUID)
	rt.set(name, fg)
	rt.screens[name] = screen
	var got []string
	r.SetOnCodexUpdated(func(_ context.Context, sid string) { got = append(got, sid) })
	return ss, rt, r, &got
}

// #28979: Codex's "Update now" exits to the shell, usually seconds after launch: it is handed to the relaunch on the first pass, inside the launch grace, with no exit notice and nothing typed by the pass.
func TestReconciler_CodexThatUpdatedItselfIsRelaunchedOnce(t *testing.T) {
	ss, rt, r, got := codexUpdatedFixture(t, "codex", "zsh", codexUpdatedScreen)
	var slept []string
	r.SetOnSlept(func(_ context.Context, ids []string) { slept = append(slept, ids...) })
	ctx := context.Background()
	for i := 0; i < 4; i++ {
		r.reconcileOnce(ctx)
	}
	assert.Equal(t, []string{testUUID}, *got, "once, although the message stays on the screen: no loop")
	ls, err := ss.GetLiveSession(ctx, testUUID)
	require.NoError(t, err)
	require.NotNil(t, ls.SleepReason)
	assert.Equal(t, store.SleepReasonAgentExited, *ls.SleepReason, "a relaunch that fails leaves it ended and wakeable")
	assert.Empty(t, slept, "no exit notice and no auto-resume beside the relaunch")
	assert.Zero(t, rt.sends)

	r.now = func() time.Time { return time.Now().Add(codexRelaunchCooldown + time.Minute) }
	r.reconcileOnce(ctx)
	assert.Len(t, *got, 2, "a later update is handled again")
}

// A send to the agent can mark it ended before the reconciler's pass reads the screen.
func TestReconciler_CodexAlreadyMarkedExitedAfterAnUpdateIsStillRelaunched(t *testing.T) {
	ss, _, r, got := codexUpdatedFixture(t, "codex", "zsh", codexUpdatedScreen)
	ctx := context.Background()
	require.NoError(t, ss.SetSessionSleepingFor(ctx, testUUID, store.SleepReasonAgentExited))
	r.reconcileOnce(ctx)
	assert.Equal(t, []string{testUUID}, *got)
}

func TestReconciler_OnlyAnUpdatedCodexAtItsShellIsRelaunched(t *testing.T) {
	for name, tc := range map[string]struct{ agentType, fg, screen string }{
		"a plain exit or crash": {"codex", "zsh", "panic: boom\nme@Mac w % "},
		"codex still running":   {"codex", "node", codexUpdatedScreen},
		"another agent":         {"claude", "zsh", codexUpdatedScreen},
	} {
		t.Run(name, func(t *testing.T) {
			_, _, r, got := codexUpdatedFixture(t, tc.agentType, tc.fg, tc.screen)
			r.now = func() time.Time { return time.Now().Add(10 * time.Minute) }
			for i := 0; i < 4; i++ {
				r.reconcileOnce(context.Background())
			}
			assert.Empty(t, *got)
		})
	}
}
