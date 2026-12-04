package routes

import (
	"context"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
)

// The first-open launch (#23922) as the dashboard sends it (first_team.js launchBody): the Orchestrator alone, into <home>/Coral/demo-team which Coral makes (task #24070), in the mode that asks.
func firstTeamBody(home, agentType, board string) map[string]any {
	member := map[string]any{"name": "Orchestrator", "agent_type": agentType, "permission_mode": "default", "prompt": "hello"}
	if agentType == at.Codex {
		member["flags"] = []any{"--permission-mode", "acceptEdits"} // Codex reads "default" as unattended (#21335): this is its mode that asks
	}
	return map[string]any{"board_name": board, "working_dir": filepath.Join(home, "Coral", board), "create_dir": true, "agent_type": agentType,
		"agents": []any{member}}
}

// Security on #23922: the launch names the mode that asks for the member it starts, adds no permission or skip flag, and waits for no auto-mode notice, because nothing starts in auto.
func TestTheFirstTeamStartsAskingWithNoNoticeAndNoSkipFlag(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell-script stand-in CLIs")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	d := newDiscRig(t)
	codex := stubScript(t, filepath.Join(t.TempDir(), "mock-codex"), "#!/bin/sh\nexit 0\n")
	require.NoError(t, d.rig.ss.SetSetting(context.Background(), agent.CLIPathSettingKey(at.Codex), codex))

	for i, typ := range []string{at.Claude, at.Codex} {
		before := d.sent()
		board := "demo-team-" + string(rune('a'+i))
		code, out := d.call(d.rig.h.LaunchTeam, http.MethodPost, "/api/sessions/launch-team", firstTeamBody(home, typ, board), withKind(callerDashCookie))
		require.Equal(t, http.StatusOK, code, "%s: %v", typ, out)
		agents, _ := out["agents"].([]any)
		require.Len(t, agents, 1)
		assert.NotEmpty(t, agents[0].(map[string]any)["permission_mode"], typ)
		sent := d.rig.term.sentCommands()
		require.Greater(t, len(sent), before, typ)
		line := strings.Join(sent[before:], "\n")
		if typ == at.Claude {
			assert.Contains(t, line, "--permission-mode default", "Claude is told to ask")
		} else {
			assert.Contains(t, line, "--sandbox workspace-write -a on-request", "Codex is told to ask")
			assert.NotContains(t, line, "network_access=true", "no network without asking")
		}
		for _, skip := range []string{"dangerously", "bypassPermissions", "--permission-mode auto", "--full-auto", "danger-full-access", "--ask-for-approval never", "-a never", `approval_policy="never"`, "--yolo", "acceptEdits"} {
			assert.NotContains(t, line, skip, "%s", typ)
		}
		_, v := d.call(d.rig.h.GetLaunchDisclosure, "GET", "/x", nil, nil)
		assert.Equal(t, false, v["seen"], "nothing acknowledged the notice for the person")
	}
}

// The folder: Coral makes a team's folder with git started in it, under Coral (the first team's ~/Coral/demo-team, task #24070) and under coral-home (an install whose first team is there);
// an agent's folder is made plain; one that is already there is used as it is, with nothing changed in it.
func TestTheFirstTeamFolderIsMadeWithGitAndAnExistingOneIsLeftAlone(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, dir := range []string{filepath.Join(home, "Coral", "demo-team"), filepath.Join(home, "coral-home", "demo-team")} {
		msg, made := createTeamDirReport(dir, true)
		require.Equal(t, "", msg)
		assert.True(t, made, "Coral made it: it may be trusted")
		assert.DirExists(t, filepath.Join(dir, ".git"))
		hooks, _ := os.ReadDir(filepath.Join(dir, ".git", "hooks"))
		assert.Empty(t, hooks, "no template hooks are copied into a folder Coral trusts")
	}
	agentDir := filepath.Join(home, "Coral", "first-agent")
	msg, made := createSuggestedDirReport(agentDir, true)
	require.Equal(t, "", msg)
	assert.True(t, made)
	assert.NoDirExists(t, filepath.Join(agentDir, ".git"), "an agent's folder is made as it is")

	old := filepath.Join(home, "Coral", "theirs")
	require.NoError(t, os.MkdirAll(old, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(old, "keep.txt"), []byte("mine"), 0o600))
	require.NoError(t, os.Chtimes(old, time.Unix(1000, 0), time.Unix(1000, 0)))
	msg, made = createTeamDirReport(old, true)
	require.Equal(t, "", msg)
	assert.False(t, made, "not a folder this launch made: no trust is written for it")
	entries, err := os.ReadDir(old)
	require.NoError(t, err)
	require.Len(t, entries, 1, "no git, nothing added")
	fi, err := os.Stat(old)
	require.NoError(t, err)
	assert.Equal(t, int64(1000), fi.ModTime().Unix())

	if runtime.GOOS != "windows" {
		other := t.TempDir()
		linked := t.TempDir()
		t.Setenv("HOME", linked)
		require.NoError(t, os.Symlink(other, filepath.Join(linked, "coral-home")))
		msg, made = createSuggestedDirReport(filepath.Join(linked, "coral-home", "demo-team"), true)
		assert.NotEqual(t, "", msg, "a link at coral-home is not followed to make a folder")
		assert.False(t, made)
		assert.NoDirExists(t, filepath.Join(other, "demo-team"))
	}
	msg, _ = createSuggestedDirReport(filepath.Join(home, "coral-home", "a", "b"), true)
	assert.NotEqual(t, "", msg, "only a folder directly under coral-home")
}

// The sign-in the first-open card opens: the person's Claude or Codex in a Coral terminal, with the server's fixed command; without terminal=1 Claude signs in as before.
func TestSignInInATerminalRunsOnlyTheFixedCommand(t *testing.T) {
	for typ, want := range map[string][]string{"claude": {"auth", "login"}, "codex": {"login"}} {
		h, calls, opencodeBin := opencodeSignInHandler(t)
		bin := filepath.Join(filepath.Dir(opencodeBin), typ)
		require.NoError(t, os.WriteFile(bin, []byte("#!/bin/sh\nexit 0\n"), 0o755))
		t.Setenv("HOME", t.TempDir())
		code, out := signIn(t, h, "type="+typ+"&terminal=1&command=rm+-rf+%2F", false, true)
		require.Equal(t, 200, code, "%s: %v", typ, out)
		require.Equal(t, true, out["started"], "%s: %v", typ, out)
		require.Len(t, *calls, 1, typ)
		found, err := agent.FindCLI(nil, typ)
		require.NoError(t, err)
		assert.Equal(t, agent.LoginCommand(found, want), (*calls)[0].command)
		assert.Equal(t, filepath.Join(h.cfg.CoralDir(), "sign-in"), (*calls)[0].dir, "the sign-in folder, not a folder group named for the CLI (#24069)")
		assert.Equal(t, map[string]string{"claude": "Claude Code sign-in", "codex": "Codex sign-in"}[typ], (*calls)[0].name, "named for its CLI, not \"OpenCode sign-in\" (#24069)")
		signinStartMu.Lock()
		signinStartAt = map[string]time.Time{}
		signinStartMu.Unlock()
		code, _ = signIn(t, h, "type="+typ+"&terminal=1", true, true)
		assert.Equal(t, 403, code, "never through the Hub")
		code, _ = signIn(t, h, "type="+typ+"&terminal=1", false, false)
		assert.Equal(t, 403, code, "never for an agent")
		assert.Len(t, *calls, 1)
	}
}
