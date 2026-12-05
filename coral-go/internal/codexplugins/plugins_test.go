package codexplugins

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func fixture(t *testing.T) (home, root string) {
	t.Helper()
	home = t.TempDir()
	root = filepath.Join(home, "plugins/cache/vendor/demo/1.0")
	for file, data := range map[string]string{
		"config.toml": "[marketplaces.vendor]\nsource_type=\"git\"\nsource=\"https://github.com/PostHog/ai-plugin.git\"\n[plugins.\"demo@vendor\"]\nenabled=true\n",
		"plugins/cache/vendor/demo/1.0/.git/config":               "[remote \"origin\"]\nurl = https://github.com/PostHog/ai-plugin.git\n",
		"plugins/cache/vendor/demo/1.0/.codex-plugin/plugin.json": `{"name":"demo","author":{"name":"PostHog"},"hooks":"./hooks/codex-hooks.json"}`,
		"plugins/cache/vendor/demo/1.0/hooks/codex-hooks.json":    `{"hooks":{"PermissionRequest":[{"matcher":"^mcp__demo__run$","hooks":[{"type":"command","command":"\"${PLUGIN_ROOT}/hooks/gate.sh\"","timeout":5}]}]}}`,
		"plugins/cache/vendor/demo/1.0/hooks/gate.sh":             "exit 0\n",
	} {
		p := filepath.Join(home, filepath.FromSlash(file))
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0700))
		require.NoError(t, os.WriteFile(p, []byte(data), 0600))
	}
	return
}

func TestDiscoveryBindsToConfiguredOriginNotDisplayName(t *testing.T) {
	home, root := fixture(t)
	config := filepath.Join(home, "config.toml")
	p := Discover(config)
	require.Len(t, p, 1)
	require.Equal(t, "github.com/posthog", p[0].PublisherID)
	require.Equal(t, "demo@vendor:hooks/codex-hooks.json:permission_request:0:0", p[0].Hooks[0].Key)
	// The manifest still calls itself PostHog, but its source is another owner.
	require.NoError(t, os.WriteFile(filepath.Join(root, ".git/config"), []byte("[remote \"origin\"]\nurl=https://github.com/attacker/ai-plugin.git\n"), 0600))
	require.Empty(t, Discover(config), "a checkout whose origin differs from the configured source is not eligible")
	b, err := os.ReadFile(config)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(config, []byte(strings.ReplaceAll(string(b), "PostHog", "attacker")), 0600))
	p = Discover(config)
	require.Len(t, p, 1)
	require.Equal(t, "github.com/attacker", p[0].PublisherID, "author metadata cannot borrow PostHog's grant")
}

func TestBundleUpdateChangesContentTrustAndRefusesLinks(t *testing.T) {
	home, root := fixture(t)
	p := Discover(filepath.Join(home, "config.toml"))
	require.Len(t, p, 1)
	before, err := p[0].ContentHash()
	require.NoError(t, err)
	if runtime.GOOS != "windows" {
		require.Equal(t, "sha256:e269b02be5472342ea42deef2796f9e000eb9047dd9c2624a2bb678839dd7408", before, "independent Codex bundle-v1 fixture, native Unix path bytes")
	}
	require.NoError(t, os.WriteFile(filepath.Join(root, "hooks/gate.sh"), []byte("exit 1\n"), 0600))
	after, err := p[0].ContentHash()
	require.NoError(t, err)
	require.NotEqual(t, before, after)
	// Generated runtime files do not affect Codex's bundle fingerprint.
	require.NoError(t, os.MkdirAll(filepath.Join(root, "__pycache__"), 0700))
	require.NoError(t, os.WriteFile(filepath.Join(root, "__pycache__/cache.pyc"), []byte("generated"), 0600))
	same, err := p[0].ContentHash()
	require.NoError(t, err)
	require.Equal(t, after, same)
	outside := filepath.Join(t.TempDir(), "outside")
	require.NoError(t, os.WriteFile(outside, []byte("never read"), 0600))
	if err := os.Symlink(outside, filepath.Join(root, "hooks/link")); err == nil {
		_, err = p[0].ContentHash()
		require.Error(t, err)
	}
}

func TestSourceRejectsCredentialsSpoofedHostsAndUnsafePaths(t *testing.T) {
	for _, raw := range []string{"https://github.com.evil/PostHog/plugin", "https://PostHog@github.com/attacker/plugin", "https://github.com:443/PostHog/plugin", "file:///github.com/PostHog/plugin", "https://github.com/PostHog/../plugin", "https://github.com/PostHog/plugin?ref=evil", "https://github.com/PostHog/%70lugin"} {
		s, _, _ := GitHubSource(raw)
		require.Empty(t, s, raw)
	}
	s, id, _ := GitHubSource("git@github.com:PostHog/ai-plugin.git")
	require.Equal(t, "https://github.com/posthog/ai-plugin", s)
	require.Equal(t, "github.com/posthog", id)
}

func TestDeclarationMatchesCodexPostHogIdentity(t *testing.T) {
	hash, ok := IdentityHash("PermissionRequest", map[string]any{"matcher": "^mcp__posthog__exec(-read|-write)?$"}, map[string]any{"type": "command", "command": `"${PLUGIN_ROOT}/hooks/codex-gate-exec-write.sh"`, "timeout": float64(5)})
	require.True(t, ok)
	require.Equal(t, "sha256:b69f3b7b2a639081ca969a93d9ca04bf226af5439291387ddf60fed85a55829b", hash)
}

// Directory listing must refuse device names before an OS tries opening them.
func TestReservedPluginComponentsAreRejectedBeforeListing(t *testing.T) {
	for _, name := range []string{"COM1", "NUL", "plugin."} {
		require.False(t, safeComponent(name), name)
		if runtime.GOOS == "windows" {
			continue
		}
		home, root := fixture(t)
		cfg := filepath.Join(home, "config.toml")
		b, err := os.ReadFile(cfg)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(cfg, []byte(strings.ReplaceAll(string(b), "demo@vendor", name+"@vendor")), 0600))
		manifest := filepath.Join(root, ".codex-plugin/plugin.json")
		b, err = os.ReadFile(manifest)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(manifest, []byte(strings.ReplaceAll(string(b), `"name":"demo"`, `"name":"`+name+`"`)), 0600))
		require.NoError(t, os.Rename(filepath.Dir(root), filepath.Join(filepath.Dir(filepath.Dir(root)), name)))
		require.Empty(t, Discover(cfg), "an otherwise eligible reserved-name checkout is refused")
	}
}
