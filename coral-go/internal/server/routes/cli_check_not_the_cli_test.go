package routes

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/store"
)

// A stand-in "CLI" that prints what the script says for --version.
func standIn(t *testing.T, name, body string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell-script stand-in")
	}
	p := filepath.Join(t.TempDir(), name)
	require.NoError(t, os.WriteFile(p, []byte("#!/bin/sh\n"+body+"\n"), 0o755))
	return p
}

// #24752 (the Operator-approved Mac walk, finding 1): /bin/echo was saved as the Claude CLI path and the check said "found, version --version", so Needs you showed the green tick and Launch sat at
// "waiting in the terminal". A path whose --version answer is not that CLI's is not found, with a plain message and the fix; a real CLI's format at a custom path still is.
func TestCLICheckDoesNotCallAFileThatIsNotTheCLIFound(t *testing.T) {
	cases := []struct {
		name, agentType, script string
		found                   bool
	}{
		{"echo-like prints its argument", at.Claude, `echo "$@"`, false},
		{"empty answer", at.Claude, `exit 0`, false},
		{"words and no version", at.Codex, `echo "hello there"`, false},
		{"real Claude format", at.Claude, `echo "2.1.300 (Claude Code)"`, true},
		{"real Codex format", at.Codex, `echo "codex-cli 0.155.1"`, true},
		{"Coral's test double", at.Claude, `echo "mock-agent (a test double: it has no version)"`, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cli := standIn(t, c.agentType, c.script)
			h := newSystemHandlerForTest(t)
			require.NoError(t, store.NewSessionStore(h.db).SetSetting(context.Background(), agent.CLIPathSettingKey(c.agentType), cli))
			out := cliCheck(t, h, "type="+c.agentType)
			assert.Equal(t, c.found, out["found"], "%v", out)
			if c.found {
				assert.NotEqual(t, "missing", out["status"])
				return
			}
			assert.Equal(t, "missing", out["status"])
			assert.Equal(t, true, out["configured"])
			assert.Equal(t, agent.CLIPathSettingKey(c.agentType), out["setting"])
			msg, _ := out["message"].(string)
			what := map[string]string{at.Claude: "Claude Code", at.Codex: "Codex"}[c.agentType]
			assert.Contains(t, msg, "This is not "+what)
			assert.Contains(t, msg, "Settings > Providers", "the fix is in the message")
			assert.NotContains(t, msg, cli, "the message names no path")
		})
	}
}

// Settings > Providers refuses to save such a path with the same words; a real CLI's format saves; a program that cannot be asked (fails) is saved as before, the check card says so.
func TestSavingACLIPathRefusesAFileThatIsNotTheCLI(t *testing.T) {
	server, handler := setupSystemTestServer(t)
	saved := func(k string) string {
		s, err := handler.ss.GetSettings(context.Background())
		require.NoError(t, err)
		return s[k]
	}
	echo := standIn(t, "claude", `echo "$@"`)
	code, msg := putSettingsJSON(t, server.URL, map[string]any{"cli_path_claude": echo})
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Contains(t, msg, "cli_path_claude")
	assert.Contains(t, msg, "This is not Claude Code")
	assert.Empty(t, saved("cli_path_claude"), "not saved")

	real := standIn(t, "claude", `echo "2.1.300 (Claude Code)"`)
	code, _ = putSettingsJSON(t, server.URL, map[string]any{"cli_path_claude": real})
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, real, saved("cli_path_claude"))

	broken := standIn(t, "codex", `exit 3`)
	code, _ = putSettingsJSON(t, server.URL, map[string]any{"cli_path_codex": broken})
	assert.Equal(t, http.StatusOK, code, "a program that fails its --version is not 'not the CLI': it is saved and the check says it cannot be run")

	other := standIn(t, "agy", `echo "$@"`)
	code, _ = putSettingsJSON(t, server.URL, map[string]any{"cli_path_agy": other})
	assert.Equal(t, http.StatusOK, code, "only Claude and Codex are checked")
}
