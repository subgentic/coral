package agent

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/codexplugins"
)

func TestCodexPublisherTrustOnLaunchWakeAndUpdate(t *testing.T) {
	withHookTool(t)
	var audit bytes.Buffer
	oldLogger := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&audit, nil)))
	t.Cleanup(func() { slog.SetDefault(oldLogger) })
	previous := CodexVersionProbe
	t.Cleanup(func() { CodexVersionProbe = previous; codexTrustSwitch.Store(nil); codexPublisherSource.Store(nil) })
	CodexVersionProbe = func(string) string { return "0.174.0" }
	SetCodexHookTrust(func() bool { return true })
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	root := filepath.Join(home, "plugins/cache/vendor/demo/1.0")
	config := `[marketplaces.vendor]
source_type="git"
source="https://github.com/PostHog/ai-plugin.git"
[plugins."demo@vendor"]
enabled=true
`
	for file, data := range map[string]string{
		"config.toml": config,
		"plugins/cache/vendor/demo/1.0/.git/config":               "[remote \"origin\"]\nurl=https://github.com/PostHog/ai-plugin.git\n",
		"plugins/cache/vendor/demo/1.0/.codex-plugin/plugin.json": `{"name":"demo","author":{"name":"PostHog"},"hooks":"./hooks/codex-hooks.json"}`,
		"plugins/cache/vendor/demo/1.0/hooks/codex-hooks.json":    `{"hooks":{"PermissionRequest":[{"hooks":[{"type":"command","command":"\"${PLUGIN_ROOT}/hooks/gate.sh\""}]}]}}`,
		"plugins/cache/vendor/demo/1.0/hooks/gate.sh":             "never execute this fixture\n",
	} {
		p := filepath.Join(home, filepath.FromSlash(file))
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0700))
		require.NoError(t, os.WriteFile(p, []byte(data), 0600))
	}
	trusted := false
	SetCodexTrustedPublishers(func() []string {
		if trusted {
			return []string{"github.com/posthog"}
		}
		return nil
	})
	check := func(want bool) string {
		t.Helper()
		plugins := codexplugins.Discover(filepath.Join(home, "config.toml"))
		require.Len(t, plugins, 1)
		content, err := plugins[0].ContentHash()
		require.NoError(t, err)
		for _, params := range []LaunchParams{{SessionID: "publisher-launch"}, {SessionID: "publisher-wake", ResumeSessionID: "saved-thread", NoStartPrompt: true}, {SessionID: "publisher-restart", RestartNote: "continue"}} {
			cmd, err := (&CodexAgent{}).LaunchCommand(params)
			require.NoError(t, err)
			require.Equal(t, 1, strings.Count(cmd, "hooks.state="), "one combined table preserves Coral's trust too")
			require.Contains(t, cmd, "session_start:0:0")
			if want {
				require.Contains(t, cmd, plugins[0].Hooks[0].Hash)
				require.Contains(t, cmd, content)
			} else {
				require.NotContains(t, cmd, "demo@vendor:hooks/")
			}
			require.NotContains(t, cmd, "bypass-hook-trust")
		}
		return content
	}
	check(false) // empty default: plugin still needs Codex's own review
	trusted = true
	before := check(true)
	require.Contains(t, audit.String(), "publisher=github.com/posthog")
	require.Contains(t, audit.String(), "session=publisher-wake")
	require.NoError(t, os.WriteFile(filepath.Join(root, "hooks/gate.sh"), []byte("updated publisher hook, still never executed\n"), 0600))
	after := check(true)
	require.NotEqual(t, before, after, "an update gets current content trust")
	trusted = false
	check(false) // removal applies to the next wake
	trusted = true
	require.NoError(t, os.WriteFile(filepath.Join(home, "config.toml"), []byte(strings.ReplaceAll(config, "PostHog", "attacker")), 0600))
	require.NoError(t, os.WriteFile(filepath.Join(root, ".git/config"), []byte("[remote \"origin\"]\nurl=https://github.com/attacker/ai-plugin.git\n"), 0600))
	check(false) // a spoofed manifest author cannot borrow another GitHub owner's grant
}
