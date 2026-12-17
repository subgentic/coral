package background

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #27280: an agent held at a prompt only the Operator may answer (a sign-in or account menu) is "waiting on the Operator" in the check and has one Needs you item, never "silent on its task"; the item is closed when the
// prompt goes. Fake screens and a scratch board only: no live agent.
func TestAnOperatorPromptIsOneNeedsYouItemAndNotSilence(t *testing.T) {
	h := newCheckHarness(t)
	ctx := context.Background()
	h.member("Orchestrator", "Orchestrator", 1, 0)
	h.member("Dev", "Developer", 2, 40*time.Minute) // idle for 40 minutes: it would be named idle or silent
	_, err := h.s.Subscribe(ctx, "team", "Operator", "Operator", "", nil, "all")
	require.NoError(t, err)
	kind := "sign-in"
	h.m.operatorPrompt = func(_ context.Context, a AgentInfo) string {
		if a.SessionID == h.sid(2) {
			return kind
		}
		return ""
	}
	asks := func() []string {
		open, err := h.s.OpenAsks(ctx, "team", h.now)
		require.NoError(t, err)
		var out []string
		for _, a := range open {
			out = append(out, a.Content)
		}
		return out
	}

	for i := 0; i < 4; i++ { // the screen is read at every scan: the same prompt is one item
		h.now = h.now.Add(11 * time.Minute)
		h.m.scan(ctx)
	}
	got := asks()
	require.Len(t, got, 1, "one Needs you item for the prompt, not one per scan: %q", got)
	assert.Contains(t, got[0], "@Operator")
	assert.Contains(t, got[0], "Dev")
	assert.Contains(t, got[0], "sign-in")
	assert.Equal(t, 1, strings.Count(got[0], "@"), "only the @Operator mention: no account or address (the screen's never gets this far)")

	check := h.check()
	assert.Contains(t, check, "waiting on the Operator: sign-in")
	assert.Contains(t, check, "WAITING ON THE OPERATOR")
	assert.NotContains(t, check, "idle 4", "it is not named idle")
	assert.NotContains(t, check, "silent on #", "and not silent on its task")
	h.mu.Lock()
	assert.Empty(t, h.sent["Dev"], "nothing is typed to an agent at that prompt")
	h.mu.Unlock()

	kind = "" // the prompt is answered
	h.now = h.now.Add(11 * time.Minute)
	h.m.scan(ctx)
	assert.Empty(t, asks(), "the item leaves Needs you when the prompt goes")
	kind = "API key" // a later prompt is a new item
	h.now = h.now.Add(11 * time.Minute)
	h.m.scan(ctx)
	got = asks()
	require.Len(t, got, 1)
	assert.Contains(t, got[0], "API key")
}

// Task #27280: no status nudge is typed to an agent held at a prompt only the Operator answers, and it is never escalated as "silent on" its task; once the prompt is gone the nudge rules apply as before.
func TestNoStatusNudgeOrSilenceWhileTheAgentIsHeldAtAnOperatorPrompt(t *testing.T) {
	n := newNudgeHarness(t, "")
	ctx := context.Background()
	sid := "66666666-6666-6666-6666-666666666666"
	n.agent("Dev", sid)
	task, err := n.bs.CreateTask(ctx, "team", "work", "", "high", "Operator", "Dev")
	require.NoError(t, err)
	_, err = n.bs.ClaimTask(ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	n.sig[sid] = agentSignal{Since: n.now, LastEvent: n.now}
	kind := "sign-in"
	n.h.prompt = func(context.Context, AgentInfo) string { return kind }
	n.h.limit = blockedOrAtPrompt(nil, n.h.prompt)

	n.run(40 * time.Minute)
	n.run(40 * time.Minute)
	assert.Empty(t, n.sentTo("Dev"), "nothing is typed into a sign-in")
	assert.NotContains(t, strings.Join(n.lines(), "\n"), "silent on #", "held at a prompt is not silence")

	kind = "" // answered: the rules apply again
	n.run(40 * time.Minute)
	assert.Len(t, n.sentTo("Dev"), 1, "the status nudge goes out once the prompt is gone")
}
