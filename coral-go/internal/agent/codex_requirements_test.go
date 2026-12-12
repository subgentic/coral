package agent

import (
	"bytes"
	"encoding/base64"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26137: Full access turned off on a computer by Codex's requirements. Coral reads the same sources Codex reads and launches Approve for me instead of a full-access Codex that falls
// back to asking at every command. These tests use their own files only: no real /etc/codex, managed preferences or CODEX_HOME, and no Codex is run.

// codexPolicyFiles points every source at t's own folder: system files, managed-preference plists (read through the stand-in), and a CODEX_HOME.
func codexPolicyFiles(t *testing.T, system []string, prefs map[string]string) string {
	t.Helper()
	home := t.TempDir()
	oldSys, oldPrefs, oldHome, oldRead := codexSystemRequirementFiles, codexManagedPrefsFiles, codexHomeDir, codexManagedPrefsRead
	t.Cleanup(func() {
		codexSystemRequirementFiles, codexManagedPrefsFiles, codexHomeDir, codexManagedPrefsRead = oldSys, oldPrefs, oldHome, oldRead
	})
	codexSystemRequirementFiles = func() []string { return system }
	var plists []string
	for path := range prefs {
		plists = append(plists, path)
	}
	codexManagedPrefsFiles = func() []string { return plists }
	codexManagedPrefsRead = func(path string) (string, error) { return prefs[path], nil }
	codexHomeDir = func() string { return home }
	return home
}

func writeFile(t *testing.T, dir, name, body string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	require.NoError(t, os.WriteFile(p, []byte(body), 0o644))
	return p
}

func TestCodexRequirementsSayWhenFullAccessIsOff(t *testing.T) {
	for _, c := range []struct {
		name string
		toml string
		off  bool
	}{
		{"nothing set", "", false},
		{"other keys only", "[features]\nweb_search = false\n", false},
		{"every sandbox allowed", `allowed_sandbox_modes = ["read-only", "workspace-write", "danger-full-access"]`, false},
		{"no danger-full-access sandbox", `allowed_sandbox_modes = ["read-only", "workspace-write"]`, true},
		{"never allowed", `allowed_approval_policies = ["on-request", "never"]`, false},
		{"never left out", `allowed_approval_policies = ["on-request", "untrusted"]`, true},
		{"user reviewer allowed", `allowed_approvals_reviewers = ["user", "auto_review"]`, false},
		{"only the auto reviewer", `allowed_approvals_reviewers = ["auto_review"]`, true},
		{"profiles allow full access", `allowed_permission_profiles = { ":workspace" = true, ":danger-full-access" = true }`, false},
		{"profiles leave it out", `allowed_permission_profiles = { ":workspace" = true, ":read-only" = true }`, true},
		{"profiles turn it off", `allowed_permission_profiles = { ":danger-full-access" = false }`, true},
		{"not TOML: says nothing", `allowed_sandbox_modes = [`, false},
	} {
		assert.Equal(t, c.off, codexRequirementsForbidFullAccess("test.toml", []byte(c.toml)), c.name)
	}
}

func TestCodexFullAccessOffFromEachSource(t *testing.T) {
	const off = `allowed_sandbox_modes = ["read-only", "workspace-write"]`
	const allowed = `allowed_sandbox_modes = ["read-only", "workspace-write", "danger-full-access"]`

	t.Run("no source at all", func(t *testing.T) {
		dir := t.TempDir()
		codexPolicyFiles(t, []string{filepath.Join(dir, "requirements.toml"), filepath.Join(dir, "managed_config.toml")}, nil)
		got, _ := CodexFullAccessDisallowed()
		assert.False(t, got)
	})
	t.Run("system file allows it", func(t *testing.T) {
		dir := t.TempDir()
		codexPolicyFiles(t, []string{writeFile(t, dir, "requirements.toml", allowed)}, nil)
		got, _ := CodexFullAccessDisallowed()
		assert.False(t, got)
	})
	t.Run("system file turns it off", func(t *testing.T) {
		dir := t.TempDir()
		p := writeFile(t, dir, "requirements.toml", off)
		codexPolicyFiles(t, []string{p}, nil)
		got, source := CodexFullAccessDisallowed()
		assert.True(t, got)
		assert.Equal(t, p, source)
	})
	t.Run("legacy managed_config turns it off", func(t *testing.T) {
		dir := t.TempDir()
		codexPolicyFiles(t, []string{filepath.Join(dir, "requirements.toml"), writeFile(t, dir, "managed_config.toml", off)}, nil)
		got, _ := CodexFullAccessDisallowed()
		assert.True(t, got)
	})
	t.Run("unreadable file says nothing", func(t *testing.T) {
		if runtime.GOOS == "windows" || os.Geteuid() == 0 {
			t.Skip("file modes do not stop this reader here")
		}
		dir := t.TempDir()
		p := writeFile(t, dir, "requirements.toml", off)
		require.NoError(t, os.Chmod(p, 0o000))
		t.Cleanup(func() { _ = os.Chmod(p, 0o644) })
		codexPolicyFiles(t, []string{p}, nil)
		got, _ := CodexFullAccessDisallowed()
		assert.False(t, got, "a policy Coral cannot see is not guessed: the launch stays as it was")
	})
	t.Run("macOS managed preferences turn it off", func(t *testing.T) {
		dir := t.TempDir()
		plist := writeFile(t, dir, "com.openai.codex.plist", "stand-in")
		codexPolicyFiles(t, nil, map[string]string{plist: base64.StdEncoding.EncodeToString([]byte(off))})
		got, source := CodexFullAccessDisallowed()
		assert.True(t, got)
		assert.Equal(t, plist, source)
	})
	t.Run("managed preferences with no requirements", func(t *testing.T) {
		dir := t.TempDir()
		plist := writeFile(t, dir, "com.openai.codex.plist", "stand-in")
		codexPolicyFiles(t, nil, map[string]string{plist: ""})
		got, _ := CodexFullAccessDisallowed()
		assert.False(t, got)
	})
	t.Run("a business plan's cached cloud requirements turn it off", func(t *testing.T) {
		home := codexPolicyFiles(t, nil, nil)
		writeFile(t, home, "cloud-config-bundle-cache.json", `{"signed_payload":{"version":1,"bundle":{"config_toml":{"enterprise_managed":[]},"requirements_toml":{"enterprise_managed":[{"id":"a","name":"Org","contents":"allowed_approval_policies = [\"on-request\"]\n"}]}}},"signature":"x"}`)
		got, _ := CodexFullAccessDisallowed()
		assert.True(t, got)
	})
	t.Run("cached cloud requirements that allow it", func(t *testing.T) {
		home := codexPolicyFiles(t, nil, nil)
		writeFile(t, home, "managed-config-org.json", `{"signed_payload":{"bundle":{"requirements_toml":{"enterprise_managed":[{"id":"a","name":"Org","contents":"[features]\nweb_search = true\n"}]}}}}`)
		got, _ := CodexFullAccessDisallowed()
		assert.False(t, got)
	})
	t.Run("a cache that is not JSON says nothing", func(t *testing.T) {
		home := codexPolicyFiles(t, nil, nil)
		writeFile(t, home, "cloud-config-bundle-cache.json", "{")
		got, _ := CodexFullAccessDisallowed()
		assert.False(t, got)
	})
}

// codexPolicyLaunch is a Codex launch on a computer whose Full access is off (or on).
func codexPolicyLaunch(t *testing.T, off bool, version string, params LaunchParams) string {
	t.Helper()
	old := CodexFullAccessProbe
	t.Cleanup(func() { CodexFullAccessProbe = old })
	CodexFullAccessProbe = func() bool { return off }
	return codexAutoLaunch(t, version, params)
}

func TestCodexLaunchIsApproveForMeWhenFullAccessIsOff(t *testing.T) {
	for _, c := range []struct {
		name   string
		params LaunchParams
	}{
		{"Auto", LaunchParams{PermissionMode: "auto"}},
		{"Don't ask", LaunchParams{PermissionMode: "dontAsk"}},
		{"Default", LaunchParams{}},
		{"Bypass", LaunchParams{PermissionMode: "bypassPermissions"}},
		{"Keep Full access", LaunchParams{PermissionMode: "plan", KeepFullAccess: true}},
		{"Auto on a board", LaunchParams{PermissionMode: "auto", BoardName: "team"}},
		{"resume", LaunchParams{PermissionMode: "auto", ResumeSessionID: "99999999-2222-3333-4444-555555555555"}},
	} {
		on := codexPolicyLaunch(t, false, "0.177.1", c.params)
		assert.Contains(t, on, "--dangerously-bypass-approvals-and-sandbox", c.name+": Full access allowed: as before")
		assert.NotContains(t, on, "--approve-for-me", c.name)

		cmd := codexPolicyLaunch(t, true, "0.177.1", c.params)
		assert.NotContains(t, cmd, "--dangerously-bypass-approvals-and-sandbox", c.name)
		assert.Equal(t, 1, strings.Count(cmd, "--approve-for-me"), c.name+": Approve for me")
		assert.NotContains(t, cmd, "--sandbox", c.name+": --approve-for-me carries its sandbox (Codex refuses both)")
		assert.NotContains(t, cmd, " never", c.name)
		assert.Contains(t, cmd, "sandbox_workspace_write.network_access=true", c.name+": the workspace sandbox can still reach Coral")
	}
}

func TestCodexOlderThanApproveForMeAsksWhenFullAccessIsOff(t *testing.T) {
	cmd := codexPolicyLaunch(t, true, "0.150.0", LaunchParams{PermissionMode: "auto"})
	assert.NotContains(t, cmd, "--dangerously-bypass-approvals-and-sandbox")
	assert.NotContains(t, cmd, "--approve-for-me", "this Codex has no auto-review")
	assert.Contains(t, cmd, "--sandbox workspace-write")
	assert.Contains(t, cmd, "-a on-request", "where Codex itself would fall back")
}

func TestCodexPicksThatKeepASandboxAreUnchangedWhenFullAccessIsOff(t *testing.T) {
	for _, mode := range []string{"plan", "acceptEdits"} {
		before := codexPolicyLaunch(t, false, "0.177.1", LaunchParams{PermissionMode: mode})
		after := codexPolicyLaunch(t, true, "0.177.1", LaunchParams{PermissionMode: mode})
		assert.Equal(t, sameLaunch(before), sameLaunch(after), mode)
		assert.NotContains(t, after, "--approve-for-me", mode)
	}
	// a role whose capabilities narrowed Auto already gets the review: unchanged
	caps := &Capabilities{Allow: []string{"shell"}, Deny: []string{"git_write"}}
	assert.Equal(t, sameLaunch(codexPolicyLaunch(t, false, "0.177.1", LaunchParams{PermissionMode: "auto", Capabilities: caps})),
		sameLaunch(codexPolicyLaunch(t, true, "0.177.1", LaunchParams{PermissionMode: "auto", Capabilities: caps})))
}

// sameLaunch is a launch line without its instructions file's random name.
func sameLaunch(cmd string) string {
	return regexp.MustCompile(`coral_codex_instructions_[^']*\.md`).ReplaceAllString(cmd, "INSTRUCTIONS")
}

func TestCodexPolicyLaunchLeavesAPromptThatLooksLikeTheFlag(t *testing.T) {
	cmd := codexPolicyLaunch(t, true, "0.177.1", LaunchParams{PermissionMode: "plan", Prompt: "--dangerously-bypass-approvals-and-sandbox"})
	assert.NotContains(t, cmd, "--approve-for-me", "the prompt after -- is the prompt, not a flag")
}

// Security INFO on task #26137: one requirements source is read at most 1 MiB; a larger file is left out like an unreadable one, never read whole or cut into a different policy.
func TestCodexRequirementsSourceIsReadAtMostOneMiB(t *testing.T) {
	dir := t.TempDir()
	forbid := "allowed_sandbox_modes = [\"read-only\"]\n"
	small := writeFile(t, dir, "small.toml", forbid+"# "+strings.Repeat("x", 512<<10)+"\n")
	big := writeFile(t, dir, "big.toml", forbid+"# "+strings.Repeat("x", codexSourceMaxBytes)+"\n")
	codexPolicyFiles(t, []string{big}, nil)
	off, _ := CodexFullAccessDisallowed()
	assert.False(t, off, "a source over 1 MiB is left out")
	codexPolicyFiles(t, []string{small}, nil)
	off, src := CodexFullAccessDisallowed()
	assert.True(t, off, "a source under the cap is read")
	assert.Equal(t, small, src)
	_, err := readCodexSource(big)
	assert.ErrorIs(t, err, errCodexSourceTooBig)
}

// Security INFO from task #26197 (task #26198): a source Coral cannot read is logged with its path as logsafe shows it (home as "~", the user's name hidden) and only the error's kind,
// never the fs error's own text, which repeats the raw path.
func TestCodexPolicyReadFailureKeepsTheRawPathOutOfTheLog(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("file modes do not stop this reader here")
	}
	home := filepath.Join(t.TempDir(), "fd6person")
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", "")
	require.NoError(t, os.MkdirAll(filepath.Join(home, ".codex"), 0o700))
	p := writeFile(t, filepath.Join(home, ".codex"), "cloud-config-bundle-cache.json", "{}")
	require.NoError(t, os.Chmod(p, 0o000))
	t.Cleanup(func() { _ = os.Chmod(p, 0o644) })
	codexPolicyFiles(t, nil, nil)
	codexHomeDir = func() string { return filepath.Join(home, ".codex") }

	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	got, _ := CodexFullAccessDisallowed()
	require.False(t, got)

	out := buf.String()
	require.Contains(t, out, "could not read a Codex requirements source", "the unreadable cache is logged")
	assert.NotContains(t, out, home, "the raw path is not logged")
	assert.NotContains(t, out, "fd6person", "nor the user's name")
	assert.Contains(t, out, "path=~/.codex/cloud-config-bundle-cache.json")
	assert.Contains(t, out, "permission denied", "the error's kind is kept")
}
