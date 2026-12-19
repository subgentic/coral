package routes

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
)

// #27972: the beta walk's plain final plan-approval request, not a permission box.
// A scripted rollout stands in for Codex; no live CLI or real account is used.
func TestCodexPlanQuestionReachesNeedsYouAfterTurnEnds(t *testing.T) {
	server, h, terminal, ss := setupSessionsTestServer(t)
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	dir := filepath.Join(home, "sessions", "2026", "12", "19")
	require.NoError(t, os.MkdirAll(dir, 0700))
	sid := uuid.NewString()
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentName: "Orchestrator", AgentType: "codex", WorkingDir: t.TempDir()}))
	terminal.addSession("codex-"+sid, "/tmp")
	question := "Please approve this plan before I post the assignment."
	now := time.Now().UTC()
	var data []byte
	for i, payload := range []map[string]any{
		{"type": "task_started"},
		{"type": "agent_message", "message": "Proposed delegation:\n1. Assign Lead the implementation.\n\n" + question},
		{"type": "task_complete", "last_agent_message": "Proposed delegation:\n1. Assign Lead the implementation.\n\n" + question},
	} {
		line, err := json.Marshal(map[string]any{"timestamp": now.Add(time.Duration(i) * time.Second).Format(time.RFC3339Nano), "type": "event_msg", "payload": payload})
		require.NoError(t, err)
		data = append(data, append(line, '\n')...)
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "rollout-"+sid+".jsonl"), data, 0600))
	httpState, wsState := httpAndWSState(t, server, h, sid)
	require.Equal(t, httpState, wsState)
	require.Equal(t, true, httpState["waiting_for_input"], "the plan approval request must reach Needs you")
	// A hook event makes the input gate use signal state, rather than its no-hook fallback.
	_, err := h.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{SessionID: &sid, AgentName: "Orchestrator", EventType: "prompt_submit", CreatedAt: now.Add(-time.Second).Format(time.RFC3339Nano)})
	require.NoError(t, err)
	st := h.deriveSingleSessionState(context.Background(), sid, 0)
	require.True(t, st.NeedsInput)
	require.False(t, st.OwnRequest, "plain chat is not a native blocking dialog")
	gate, known := h.gateState(context.Background(), "codex-"+sid, "codex", sid)
	require.True(t, known, "the hooked gate is exercised")
	require.Equal(t, ptymanager.StateIdle, gate.State)
	native := SessionStateInput{Events: []StateEvent{{Type: "permission_request", Kind: "permission", Summary: "Native permission", At: now.Add(2 * time.Second)}}}
	h.applyCodexFinalQuestion(&native, sid)
	require.Equal(t, "permission", DeriveSessionState(native).WaitingKind)
	require.True(t, DeriveSessionState(native).OwnRequest)
	for _, hook := range []struct {
		kind   string
		offset time.Duration
		want   bool
	}{
		{"stop", time.Second, true},
		{"prompt_submit", time.Second, false},
		{"tool_use", time.Second, false},
		{"session_end", time.Second, false},
		{"stop", 3 * time.Second, false},
	} {
		in := SessionStateInput{Events: []StateEvent{{Type: hook.kind, At: now.Add(2*time.Second + hook.offset)}}}
		h.applyCodexFinalQuestion(&in, sid)
		require.Equal(t, hook.want, in.ReplyQuestion != "", hook.kind)
	}

	require.False(t, h.blockedOnBox(context.Background(), "codex-"+sid, "codex", sid), "the person can answer in chat")
	require.Equal(t, "question", st.WaitingKind)
	require.Contains(t, st.WaitingSummary, question)
	require.False(t, st.Working)
	require.False(t, st.NotStarted, "a waiting agent is not queued")
	items, err := h.NeedsYouAgents(httptest.NewRequest("GET", "/api/needs-you", nil))
	require.NoError(t, err)
	require.Len(t, items, 1, "the agent question reaches the actual Needs you feed")
	require.Contains(t, items[0].Line, question)
	// The next user message starts a real turn. The cached question must disappear.
	f, err := os.OpenFile(filepath.Join(dir, "rollout-"+sid+".jsonl"), os.O_APPEND|os.O_WRONLY, 0600)
	require.NoError(t, err)
	line, err := json.Marshal(map[string]any{"timestamp": now.Add(3 * time.Second).Format(time.RFC3339Nano), "type": "event_msg", "payload": map[string]any{"type": "user_message", "message": "Approved, go ahead."}})
	require.NoError(t, err)
	_, err = f.Write(append(line, '\n'))
	require.NoError(t, err)
	require.NoError(t, f.Close())
	st = h.deriveSingleSessionState(context.Background(), sid, 0)
	require.False(t, st.NeedsInput)
	require.True(t, st.Working)
	require.False(t, st.NotStarted)
	items, err = h.NeedsYouAgents(httptest.NewRequest("GET", "/api/needs-you", nil))
	require.NoError(t, err)
	require.Empty(t, items)

}

func TestCodexConversationalQuestionHasAnEnd(t *testing.T) {
	for _, age := range []time.Duration{10 * time.Minute, 31 * time.Minute} {
		t.Run(age.String(), func(t *testing.T) {
			_, h, terminal, ss := setupSessionsTestServer(t)
			home := t.TempDir()
			t.Setenv("CODEX_HOME", home)
			dir := filepath.Join(home, "sessions", "2026", "12", "19")
			require.NoError(t, os.MkdirAll(dir, 0700))
			sid := uuid.NewString()
			ctx := context.Background()
			require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentName: "Orchestrator", AgentType: "codex", WorkingDir: t.TempDir()}))
			terminal.addSession("codex-"+sid, "/tmp")
			line, err := json.Marshal(map[string]any{"timestamp": time.Now().Add(-age).UTC().Format(time.RFC3339Nano), "type": "event_msg", "payload": map[string]any{"type": "task_complete", "last_agent_message": "Please approve this plan before I proceed."}})
			require.NoError(t, err)
			require.NoError(t, os.WriteFile(filepath.Join(dir, "rollout-"+sid+".jsonl"), append(line, '\n'), 0600))
			// Native prompts keep their existing lifetime, even when the
			// conversational fallback from the same old rollout has expired.
			native := SessionStateInput{Events: []StateEvent{{Type: "permission_request", Kind: "permission", Summary: "Native permission", At: time.Now().Add(-age)}}}
			h.applyCodexFinalQuestion(&native, sid)
			require.True(t, DeriveSessionState(native).NeedsInput)
			require.True(t, DeriveSessionState(native).OwnRequest)
			want := age < 30*time.Minute
			require.Equal(t, want, h.deriveSingleSessionState(ctx, sid, 0).NeedsInput)
			items, err := h.NeedsYouAgents(httptest.NewRequest("GET", "/api/needs-you", nil))
			require.NoError(t, err)
			if want {
				require.Len(t, items, 1)
			} else {
				require.Empty(t, items)
			}
		})
	}
}
