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
	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
)

// #28047: mock-agent's Claude transcript shape with the beta walk's exact ask.
// Neither a real Claude binary nor private transcript files are used.
func TestClaudePlainPlanQuestionReachesNeedsYou(t *testing.T) {
	server, h, terminal, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	sid := uuid.NewString()
	home := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", home)
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentName: "Orchestrator", AgentType: "claude", WorkingDir: "/tmp/project"}))
	terminal.addSession("claude-"+sid, "/tmp/project")
	question := "Should I go ahead with this plan?"
	now := time.Now().UTC().Add(-5 * time.Second)
	var transcript []byte
	records := []map[string]any{
		{"type": "user", "message": map[string]any{"role": "user", "content": "Make a packing list; ask before starting."}},
		{"type": "assistant", "message": map[string]any{"role": "assistant", "model": "claude-haiku-5-5", "stop_reason": "end_turn", "content": []map[string]any{{"type": "text", "text": "Plan: build the packing list.\n\n" + question}}}},
		{"type": "system", "subtype": "turn_duration", "durationMs": 1100},
	}
	for i, record := range records {
		record["timestamp"] = now.Add(time.Duration(i) * time.Second).Format(time.RFC3339Nano)
		record["version"] = "2.1.300"
		b, err := json.Marshal(record)
		require.NoError(t, err)
		transcript = append(transcript, append(b, '\n')...)
	}
	for _, folder := range []string{"-tmp-project", "-private-tmp-project"} {
		dir := filepath.Join(home, folder)
		require.NoError(t, os.MkdirAll(dir, 0700))
		require.NoError(t, os.WriteFile(filepath.Join(dir, sid+".jsonl"), transcript, 0600))
	}
	for i, kind := range []string{"prompt_submit", "stop"} {
		_, err := h.ts.InsertAgentEvent(ctx, &store.AgentEvent{SessionID: &sid, AgentName: "Orchestrator", EventType: kind, CreatedAt: now.Add(time.Duration(i*3) * time.Second).Format(time.RFC3339Nano)})
		require.NoError(t, err)
	}
	httpState, wsState := httpAndWSState(t, server, h, sid)
	require.Equal(t, httpState, wsState)
	require.Equal(t, true, httpState["waiting_for_input"], "the direct Claude plan question must reach Needs you")
	state := h.deriveSingleSessionState(ctx, sid, 0)
	require.Equal(t, "question", state.WaitingKind)
	require.Contains(t, state.WaitingSummary, question)
	require.False(t, state.OwnRequest, "plain chat is answered in chat, not a fabricated blocking dialog")
	// Direct fixture inserts bypass the hook handler that advertises this revision.
	h.hooksRev.Store(sid, agent.ClaudeHooksRev)
	gate, known := h.gateState(ctx, "claude-"+sid, "claude", sid)
	require.True(t, known)
	require.Equal(t, ptymanager.StateIdle, gate.State)
	items, err := h.NeedsYouAgents(httptest.NewRequest("GET", "/api/needs-you", nil))
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Contains(t, items[0].Line, question)
}

func TestClaudeFinalQuestionLifetimeAndNativePriority(t *testing.T) {
	for _, tc := range []struct {
		name, text string
		age        time.Duration
		want       bool
	}{
		{"fresh plan", "Should I go ahead with this plan?", 10 * time.Minute, true},
		{"separate turn end", "Should I go ahead with this plan?", time.Minute, true},
		{"expired plan", "Should I go ahead with this plan?", 31 * time.Minute, false},
		{"trailing offer", "Done.\n\nWould you like me to add more tests?", time.Minute, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, h, terminal, ss := setupSessionsTestServer(t)
			ctx := context.Background()
			sid := uuid.NewString()
			home := t.TempDir()
			t.Setenv("CLAUDE_PROJECTS_DIR", home)
			require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentName: "Orchestrator", AgentType: "claude", WorkingDir: "/tmp/project"}))
			terminal.addSession("claude-"+sid, "/tmp/project")
			stamp := time.Now().Add(-tc.age).UTC()
			line, err := json.Marshal(map[string]any{"type": "assistant", "timestamp": stamp.Format(time.RFC3339Nano), "version": "2.1.300", "message": map[string]any{"model": "claude-haiku-5-5", "stop_reason": "end_turn", "content": []map[string]any{{"type": "text", "text": tc.text}}}})
			require.NoError(t, err)
			if tc.name == "separate turn end" {
				var record map[string]any
				require.NoError(t, json.Unmarshal(line, &record))
				record["message"].(map[string]any)["stop_reason"] = nil
				line, err = json.Marshal(record)
				require.NoError(t, err)
				end, err := json.Marshal(map[string]any{"type": "system", "subtype": "turn_duration", "timestamp": stamp.Add(100 * time.Millisecond).Format(time.RFC3339Nano)})
				require.NoError(t, err)
				line = append(append(line, '\n'), end...)
			}
			for _, folder := range []string{"-tmp-project", "-private-tmp-project"} {
				dir := filepath.Join(home, folder)
				require.NoError(t, os.MkdirAll(dir, 0700))
				require.NoError(t, os.WriteFile(filepath.Join(dir, sid+".jsonl"), append(line, '\n'), 0600))
			}
			_, err = h.ts.InsertAgentEvent(ctx, &store.AgentEvent{SessionID: &sid, AgentName: "Orchestrator", EventType: "stop", CreatedAt: stamp.Add(time.Second).Format(time.RFC3339Nano)})
			require.NoError(t, err)
			require.Equal(t, tc.want, h.deriveSingleSessionState(ctx, sid, 0).NeedsInput)
			// Native requests keep their lifetime and their blocking semantics.
			native := SessionStateInput{Events: []StateEvent{{Type: "permission_request", Kind: "permission", Summary: "Native permission", At: stamp.Add(2 * time.Second)}}}
			h.applyTranscriptState(&native, nil, "claude", "claude-"+sid, sid, "/tmp/project")
			require.True(t, DeriveSessionState(native).NeedsInput)
			require.True(t, DeriveSessionState(native).OwnRequest)
			require.Equal(t, "permission", DeriveSessionState(native).WaitingKind)
			// Newer work always outranks an old final question.
			_, err = h.ts.InsertAgentEvent(ctx, &store.AgentEvent{SessionID: &sid, AgentName: "Orchestrator", EventType: "prompt_submit", CreatedAt: time.Now().UTC().Format(time.RFC3339Nano)})
			require.NoError(t, err)
			current := h.deriveSingleSessionState(ctx, sid, 0)
			require.False(t, current.NeedsInput)
			require.True(t, current.Working)
		})
	}
}
