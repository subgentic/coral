package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/store"
)

// Task #23378 (an Operator ask): coral-agent launch --permission-mode names a built-in mode, and --allow/--deny send capabilities. The Operator's launch gets the type's own flags for the mode, the
// same translation as a team's mode (agent.PermissionFlagsForAgent); an agent's launch (an Orchestrator adding a member) is held to the agent's own mode and capabilities, and a wider ask is refused
// with the reason and nothing started. A mode and the CLI's own permission flags together are refused: two answers to one question.
func TestANamedPermissionModeIsTranslatedPerTypeAndAnAgentsIsCapped(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake CLI is a shell script")
	}
	rig := setupAgyTestRig(t)
	ctx := context.Background()
	for _, typ := range []string{at.Claude, at.Codex} {
		fake := filepath.Join(t.TempDir(), typ)
		require.NoError(t, os.WriteFile(fake, []byte("#!/bin/sh\nexit 0\n"), 0o755))
		require.NoError(t, rig.ss.SetSetting(ctx, agent.CLIPathSettingKey(typ), fake))
	}
	// The Orchestrator: a Claude in Auto that may read, write and run the shell, and may not push.
	const parent = "23378000-2222-4333-8444-555555555555"
	mode, caps := "auto", `{"allow":["file_read","file_write","shell"],"deny":["git_write"]}`
	require.NoError(t, rig.ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: parent, AgentType: at.Claude, AgentName: "orchestrator", WorkingDir: rig.workdir, PermissionMode: &mode, Capabilities: &caps}))
	started := func() int { rig.term.mu.Lock(); defer rig.term.mu.Unlock(); return len(rig.term.sent) }
	launch := func(fromAgent bool, body map[string]any) (rec *httptest.ResponseRecorder, cmd, stored string) {
		t.Helper()
		body["working_dir"] = rig.workdir
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/sessions/launch", bytes.NewReader(b))
		if fromAgent {
			req = req.WithContext(context.WithValue(req.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: parent, SessionName: "claude-" + parent}))
		}
		rec = httptest.NewRecorder()
		rig.h.Launch(rec, req)
		if rec.Code != http.StatusOK {
			return rec, "", ""
		}
		var res map[string]any
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &res))
		sid := res["session_id"].(string)
		if ls, err := rig.ss.GetLiveSession(ctx, sid); err == nil && ls != nil && ls.PermissionMode != nil {
			stored = *ls.PermissionMode
		}
		rig.term.mu.Lock()
		defer rig.term.mu.Unlock()
		for name, cmds := range rig.term.sent {
			if strings.Contains(name, sid) && len(cmds) > 0 {
				cmd = cmds[len(cmds)-1]
			}
		}
		return rec, cmd, stored
	}

	// The Operator's launch: the mode as the type's own flags, recorded under its name.
	rec, cmd, stored := launch(false, map[string]any{"agent_type": at.Claude, "permission_mode": "plan"})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Contains(t, cmd, "--permission-mode plan")
	assert.Equal(t, "plan", stored)
	rec, cmd, _ = launch(false, map[string]any{"agent_type": at.Codex, "permission_mode": "plan"})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Contains(t, cmd, "--sandbox read-only", "Codex's Plan is its read-only sandbox, as a team's Plan is")
	assert.NotContains(t, cmd, "--permission-mode", "Codex has no --permission-mode flag: the mode is never sent to it by that name")

	// A mode and the CLI's own permission flags: refused, nothing started.
	before := started()
	rec, _, _ = launch(false, map[string]any{"agent_type": at.Claude, "permission_mode": "plan", "flags": []string{"--permission-mode", "bypassPermissions"}})
	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Contains(t, rec.Body.String(), "not both")
	assert.Equal(t, before, started(), "nothing started")

	// The Orchestrator's launch: at or below its own mode is started in that mode, with its capabilities at most the Orchestrator's and its deny list carried.
	rec, cmd, stored = launch(true, map[string]any{"agent_type": at.Claude, "permission_mode": "acceptEdits", "capabilities": map[string]any{"allow": []string{"file_read", "shell:npm *"}}})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Contains(t, cmd, "--permission-mode acceptEdits")
	assert.Equal(t, "acceptEdits", stored)

	// Above it: refused with the reason, nothing started. Bypass only when the Orchestrator itself is.
	for _, ask := range []map[string]any{
		{"agent_type": at.Claude, "permission_mode": "bypassPermissions"},
		{"agent_type": at.Claude, "capabilities": map[string]any{"allow": []string{"web_access"}}},
		{"agent_type": at.Claude, "capabilities": map[string]any{"allow": []string{"git_write"}}},
	} {
		before := started()
		rec, _, _ = launch(true, ask)
		assert.Equal(t, http.StatusForbidden, rec.Code, "%v: %s", ask, rec.Body.String())
		assert.Equal(t, agentLaunchAboveCallerCode, jsonCode(t, rec), "%v", ask)
		assert.Contains(t, rec.Body.String(), "itself", "%v: the answer says why", ask)
		assert.Equal(t, before, started(), "%v: nothing started", ask)
	}
}
