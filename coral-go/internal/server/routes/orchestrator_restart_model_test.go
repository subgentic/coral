package routes

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
)

// Task #28310: the Orchestrator restarts an agent of its board onto another model (coral-board restart <member> --model <id>), and nothing else changes.

// launchedAs gives Dev2 the settings it was launched with: a model, a mode, a prompt and a flag of its own.
func (r *orchRig) launchedAs(member, model string) {
	r.t.Helper()
	_, err := r.h.db.ExecContext(context.Background(), `UPDATE live_sessions SET model = ?, permission_mode = 'plan', prompt = 'Keep the docs tidy', flags = '["--verbose"]' WHERE session_id = ?`, model, r.sid[member])
	require.NoError(r.t, err)
}

// typedStarts is every start command typed so far, in order.
func (r *orchRig) typedStarts() []string {
	r.term.mu.Lock()
	defer r.term.mu.Unlock()
	var out []string
	for _, c := range r.term.sentOrder {
		if startedClaude.MatchString(c) {
			out = append(out, c)
		}
	}
	return out
}

func (r *orchRig) boardSaid(text string) bool {
	r.t.Helper()
	msgs, err := r.h.bs.ListMessages(context.Background(), orchBoard, 50, 0, 0)
	require.NoError(r.t, err)
	for _, m := range msgs {
		if m.Content == text {
			return true
		}
	}
	return false
}

func TestTheOrchestratorRestartsAnAgentOntoAFullModelIDAndNothingElseChanges(t *testing.T) {
	for _, queued := range []bool{false, true} {
		name := "now"
		if queued {
			name = "when idle"
		}
		t.Run(name, func(t *testing.T) {
			r := newOrchRig(t)
			r.usualBoard()
			r.launchedAs("Dev2", "claude-opus-5-5")
			code, _ := r.operatorGrant("Orchestrator", nil)
			require.Equal(t, http.StatusOK, code)
			old := r.sid["Dev2"]
			body := `{"model": "claude-sonnet-5-5"}`
			if queued {
				prev := restartIdleEvery
				restartIdleEvery = 20 * time.Millisecond
				t.Cleanup(func() { restartIdleEvery = prev })
				bash := "Bash"
				_, err := r.h.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{AgentName: "Dev2", SessionID: &old, EventType: "tool_use", ToolName: &bash, Summary: "Bash", RefID: &bash, CreatedAt: time.Now().UTC().Add(-30 * time.Second).Format(store.ISOFormat)})
				require.NoError(t, err)
				code, out := r.do("POST", "/api/board/"+orchBoard+"/agents/Dev2/restart?when_idle=1", body, nil, r.tok["Orchestrator"])
				require.Equal(t, http.StatusOK, code, "%v", out)
				assert.Equal(t, "claude-sonnet-5-5", out["model"])
				_, err = r.h.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{AgentName: "Dev2", SessionID: &old, EventType: "stop", Summary: "stop", CreatedAt: time.Now().UTC().Format(store.ISOFormat)})
				require.NoError(t, err)
				require.Eventually(t, func() bool { return !r.liveSessionIDs()[old] }, 5*time.Second, 20*time.Millisecond)
				// The old session is archived before the new one is started, typed to and announced: the board line is the last step.
				require.Eventually(t, func() bool { return r.boardSaid("[Coral] Orchestrator restarted Dev2 onto model claude-sonnet-5-5") }, 5*time.Second, 20*time.Millisecond, "the queued restart finished")
			} else {
				code, out := r.agentPost("Orchestrator", "restart", "Dev2", body)
				require.Equal(t, http.StatusOK, code, "%v", out)
				assert.Equal(t, "Dev2", out["restarted"])
				assert.Equal(t, "claude-sonnet-5-5", out["model"])
			}

			// the real session id and settings file, and the full model ID, on the line typed (task #28307's empty --session-id and --settings must not happen here)
			id, settings := restartCommandTyped(t, r, old)
			assert.NotEqual(t, old, id, "a new session id")
			assert.True(t, r.liveSessionIDs()[id], "the new session is the live one")
			assert.NotEmpty(t, strings.TrimSpace(settings), "a settings file")
			starts := r.typedStarts()
			require.Len(t, starts, 1)
			assert.Contains(t, starts[0], "--model claude-sonnet-5-5")
			assert.NotContains(t, starts[0], "claude-opus-5-5", "the old model is gone from the line")
			assert.Contains(t, starts[0], "--verbose", "its own flag is kept")
			assert.Contains(t, starts[0], "--permission-mode plan", "its mode is kept")

			// stored: the new model, everything else as launched
			ls := r.liveRow("Dev2")
			assert.Equal(t, "claude-sonnet-5-5", ptr.Value(ls.Model))
			assert.Equal(t, "plan", ptr.Value(ls.PermissionMode))
			assert.Equal(t, "Keep the docs tidy", ptr.Value(ls.Prompt))
			assert.Equal(t, r.work, ls.WorkingDir)
			assert.Equal(t, "claude", ls.AgentType)
			assert.True(t, r.boardSaid("[Coral] Orchestrator restarted Dev2 onto model claude-sonnet-5-5"), "the board says who, whom and which model")

			// a later plain restart keeps the new model
			if !queued {
				code, out := r.agentPost("Orchestrator", "restart", "Dev2", "")
				require.Equal(t, http.StatusOK, code, "%v", out)
				starts = r.typedStarts()
				require.Len(t, starts, 2)
				assert.Contains(t, starts[1], "--model claude-sonnet-5-5", "later restarts keep the model")
				assert.True(t, r.boardSaid("[Coral] Orchestrator restarted Dev2"))
			}
		})
	}
}

func TestARestartOntoAModelRefusesAliasesUnknownIDsAndAnyOtherSetting(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	r.launchedAs("Dev2", "claude-opus-5-5")
	code, _ := r.operatorGrant("Orchestrator", map[string]any{"max_per_hour": 1})
	require.Equal(t, http.StatusOK, code)
	old := r.sid["Dev2"]
	for _, c := range []struct{ body, code, says string }{
		{`{"model": "sonnet"}`, "unknown_model", "alias"},
		{`{"model": "opus[1m]"}`, "unknown_model", "alias"},
		{`{"model": "default"}`, "unknown_model", "alias"},
		{`{"model": "claude-sonnet-9-9"}`, "unknown_model", "claude-sonnet-5-5"},
		{`{"model": "gpt-5.6-sol"}`, "unknown_model", "openai"},
		{`{"model": "--dangerously-skip-permissions"}`, "unknown_model", "not a model ID"},
		{`{"model": ""}`, "bad_restart_body", "name the model"},
		{`{"model": "claude-sonnet-5-5", "permission_mode": "bypassPermissions"}`, "bad_restart_body", "nothing else"},
		{`{"prompt": "do something else"}`, "bad_restart_body", "nothing else"},
		{`{"model": "claude-sonnet-5-5"} {"model": "claude-haiku-5-5"}`, "bad_restart_body", "nothing else"},
		{`not json`, "bad_restart_body", "nothing else"},
	} {
		code, out := r.agentPost("Orchestrator", "restart", "Dev2", c.body)
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", c.body, out)
		assert.Equal(t, c.code, out["code"], c.body)
		assert.Contains(t, out["message"], c.says, c.body)
	}
	assert.True(t, r.liveSessionIDs()[old], "nothing was restarted")
	assert.Empty(t, r.typedStarts(), "nothing was typed")

	// a refused model used none of the hour's cap of one: the good one goes through
	code, out := r.agentPost("Orchestrator", "restart", "Dev2", `{"model": "claude-haiku-5-5"}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	// and it counts toward the cap shared with wake
	code, out = r.agentPost("Orchestrator", "wake", "Dev", "")
	assert.Equal(t, http.StatusTooManyRequests, code, "%v", out)
}

func TestARestartOntoAModelIsTheOrchestratorsOnlyUnderTheSwitch(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	old := r.sid["Dev2"]
	body := `{"model": "claude-sonnet-5-5"}`

	code, out := r.agentPost("Orchestrator", "restart", "Dev2", body)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "orchestrator_switch_off", out["code"])

	code, _ = r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code)
	code, out = r.agentPost("Dev2", "restart", "Dev", body)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "not_the_seat", out["code"])
	code, out = r.agentPost("Orchestrator", "restart", "Orchestrator", body)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "not_itself", out["code"])
	assert.True(t, r.liveSessionIDs()[old], "nothing was restarted")
	assert.Empty(t, r.typedStarts())
}

func TestAFullModelIDIsNotAnAlias(t *testing.T) {
	for m, full := range map[string]bool{
		"claude-sonnet-5-5": true, "claude-opus-5-5[1m]": true, "gpt-5.6-sol": true, "openai/gpt-4o": true, "gemini-3.8-flash-high": true,
		"sonnet": false, "opus": false, "opus[1m]": false, "default": false, "best": false, "sonnet:high": false,
	} {
		assert.Equal(t, full, fullModelID(m), m)
	}
}
