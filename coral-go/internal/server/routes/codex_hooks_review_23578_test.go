package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
)

// Task #23578 (beta walk 8): three Codex agents opened on "Hooks need review"; answering "Review hooks" from the Inbox marked each item Answered, but the pane sat in Codex's own hooks browser and every
// held message waited until a person pressed Esc twice in each terminal. The captures are of Codex 0.172.0 (a clean CODEX_HOME, a fake key, nothing sent): the dialog, the browser's detail screen
// (Enter on "Review hooks"), its event list (Esc), and the input box (Esc again); and Coral's real launch, which opens with no dialog, and the same launch with one hook Coral did not pass.

func renderedHooksCapture(t *testing.T, name string) string {
	t.Helper()
	return ptymanager.RenderScreen([]byte(codexHookTrust(t, name)), 120, 40)
}

func TestCodexHooksBrowserIsAnOpenPromptAndTheRestAreNot(t *testing.T) {
	for _, name := range []string{"pty172_review_opened_detail.raw", "pty172_review_opened_list.raw"} {
		screen := renderedHooksCapture(t, name)
		open, why := ptymanager.PromptOnScreen(screen)
		assert.True(t, open, "%s: Codex's hooks browser holds the agent: a message typed into it would be read as its keys\n%s", name, screen)
		assert.Equal(t, ptymanager.CodexHooksBrowserHold, why, name)
		assert.True(t, ptymanager.CodexHooksBrowserOnScreen(screen), name)
	}
	for _, name := range []string{"pty172_review_closed.raw", "pty172_coral_launch_trusted.raw"} {
		screen := renderedHooksCapture(t, name)
		assert.False(t, ptymanager.CodexHooksBrowserOnScreen(screen), "%s: the input box is back, no browser\n%s", name, screen)
		open, _ := ptymanager.PromptOnScreen(screen)
		assert.False(t, open, name)
		assert.True(t, ptymanager.InputBoxOnScreen(screen), name)
	}
	// Coral's own launch is trusted on 0.172: no dialog at all. The same launch with one more hook asks about that one only ("1 hook").
	assert.False(t, ptymanager.CodexHooksReviewOnScreen(renderedHooksCapture(t, "pty172_coral_launch_trusted.raw")))
	foreign := renderedHooksCapture(t, "pty172_foreign_hook_open.raw")
	assert.True(t, ptymanager.CodexHooksReviewOnScreen(foreign), foreign)
	assert.Contains(t, foreign, "1 hook is new or changed")
}

// The Inbox cannot drive Codex's hooks browser, so "Review hooks" is not pressed from there: the answer says to open the agent, nothing is sent, and the dialog stays on the pane to be answered.
func TestAnsweringReviewHooksFromTheInboxLeavesThePaneAtItsPrompt(t *testing.T) {
	const sid = "00000000-0000-0000-0000-000000023578"
	server, handler, term, ss := setupSessionsTestServer(t)
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "codex", AgentName: "codex-hooks", WorkingDir: "/tmp/test"}))
	term.addSession("codex-hooks", "/tmp/test")
	handler.terminal = ptyTerminal{term}
	fastPromptChecks(t)
	term.mu.Lock()
	term.outputs["codex-hooks"] = codexHookTrust(t, "pty172_open.raw")
	term.mu.Unlock()
	b, _ := json.Marshal(map[string]any{"n": 1, "label": "Review hooks", "session_id": sid, "agent_type": "codex"})
	resp, err := postAsDashboard(server.URL+"/api/sessions/live/codex-hooks/answer-prompt", "application/json", bytes.NewReader(b))
	require.NoError(t, err)
	defer resp.Body.Close()
	var body map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&body))
	assert.Equal(t, http.StatusConflict, resp.StatusCode, "%v", body)
	assert.Equal(t, "hooks_review_in_terminal", body["code"])
	assert.Contains(t, body["error"], "terminal", "it says where the review is done")
	term.mu.Lock()
	defer term.mu.Unlock()
	assert.Empty(t, term.raw["codex-hooks"], "no key was pressed")
	assert.Zero(t, term.enters["codex-hooks"], "no Enter was pressed")
	assert.Equal(t, codexHookTrust(t, "pty172_open.raw"), term.outputs["codex-hooks"], "the pane still shows the dialog")
}

// A message Coral held behind the hooks browser is delivered by itself once the pane is back at its input box, however the person got out (Esc in the terminal, no hook event, no Inbox answer).
func TestAHeldNudgeFlowsOnceTheHooksBrowserIsLeft(t *testing.T) {
	_, h, mock, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	sid := uuid.NewString()
	name := "codex-" + sid
	project := "hooks-browser-board"
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentName: name, AgentType: "codex", WorkingDir: "/fixture", BoardName: &project}))
	mock.addSession(name, "/fixture")
	term := &agentTerm{mockSessionTerminal: mock}
	h.terminal = term
	t.Cleanup(func() { ptymanager.ForgetSession(name) })
	var typed, kicks atomic.Int64
	deliver := func() {
		_, err := ptymanager.DeliverAutomated(ctx, ptymanager.AutomatedInput{Term: term, Name: name, AgentType: "codex", SessionID: sid, Text: "You have 1 unread message", What: "board nudge", Send: func(context.Context) error { typed.Add(1); return nil }})
		if err != nil {
			t.Errorf("deliver: %v", err)
		}
	}
	bh := NewBoardHandler(h.bs)
	bh.SetNotifyFn(func(string) { kicks.Add(1); deliver() })
	h.SetBoardHandler(bh)

	both := func(screen string) { // the delivery reads AgentScreen, the pass reads the pane's output
		term.show(screen)
		mock.mu.Lock()
		mock.outputs[name] = screen
		mock.mu.Unlock()
	}
	both(renderedHooksCapture(t, "pty172_review_opened_list.raw"))
	deliver()
	require.Zero(t, typed.Load(), "nothing is typed into Codex's hooks browser")
	memo, ok := ptymanager.SkippedOf(name)
	require.True(t, ok, "the held message is remembered")
	require.Equal(t, "board nudge", memo.What)

	h.dialogPass(ctx, time.Now())
	require.Zero(t, kicks.Load(), "still in the browser: nothing to retry")

	both(renderedHooksCapture(t, "pty172_review_closed.raw")) // the person pressed Esc twice
	h.dialogPass(ctx, time.Now().Add(15*time.Second))
	assert.EqualValues(t, 1, kicks.Load(), "the pass saw the input box and woke the board's notifier")
	assert.EqualValues(t, 1, typed.Load(), "and the held message was typed")
}
