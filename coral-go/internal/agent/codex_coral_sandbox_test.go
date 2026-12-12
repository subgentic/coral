package agent

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestCodexCoralSandboxDefault(t *testing.T) {
	p := LaunchParams{SessionID: "11111111-2222-4333-8444-555555555555", CLIPath: "codex", PermissionMode: DefaultLaunchPermissionMode("codex")}
	cmd, err := (&CodexAgent{}).LaunchCommand(p)
	require.NoError(t, err)
	assert.Contains(t, cmd, "--dangerously-bypass-approvals-and-sandbox", "Codex's Auto and Default are full access (task #26030)")
	assert.NotContains(t, cmd, "--sandbox")
	assert.NotContains(t, cmd, "writable_roots", "full access needs no writable roots")
	assert.True(t, SkipsPermissionPrompts("codex", PermissionFlagsForAgent("codex", p.PermissionMode)), "Hub classification remains skipping")
	p.PermissionMode = "default" // the Default pick is the Auto pick (#21335)
	cmd, err = (&CodexAgent{}).LaunchCommand(p)
	require.NoError(t, err)
	assert.Contains(t, cmd, "--dangerously-bypass-approvals-and-sandbox", "default")
	assert.NotContains(t, cmd, "--sandbox", "default")
	for _, mode := range []string{"plan", "acceptEdits", "bypassPermissions"} {
		p.PermissionMode = mode
		cmd, err = (&CodexAgent{}).LaunchCommand(p)
		require.NoError(t, err)
		assert.NotContains(t, cmd, "sandbox_workspace_write.network_access=true", mode)
		if mode == "bypassPermissions" {
			assert.Contains(t, cmd, "--dangerously-bypass-approvals-and-sandbox")
		}
	}
}

func TestCodexCoralSandboxExplicitPolicyWins(t *testing.T) {
	for _, flags := range [][]string{
		{"-c", "sandbox_workspace_write.network_access=false"},
		{"--config=sandbox_workspace_write.network_access=false"},
		{"-c=sandbox_workspace_write.network_access=false"},
	} {
		p := LaunchParams{PermissionMode: "auto", Flags: flags, CLIPath: "codex"}
		cmd, err := (&CodexAgent{}).LaunchCommand(p)
		require.NoError(t, err)
		assert.Less(t, strings.Index(cmd, "network_access=true"), strings.Index(cmd, "network_access=false"), cmd)
	}
	for _, p := range []LaunchParams{
		{PermissionMode: "auto", Flags: []string{"--sandbox", "read-only", "-a", "never"}},
		{PermissionMode: "auto", Flags: []string{"--sandbox", "workspace-write", "-a", "on-request"}},
		{PermissionMode: "auto", Capabilities: &Capabilities{Allow: []string{CapFileRead}}},
	} {
		p.CLIPath = "codex"
		cmd, err := (&CodexAgent{}).LaunchCommand(p)
		require.NoError(t, err)
		assert.NotContains(t, cmd, "sandbox_workspace_write.network_access=true")
	}
}

// The shell-only capability preset also yields workspace-write/never. It must
// not inherit the default's networking even though that final pair matches.
func TestCodexCoralSandboxCapabilityPresetKeepsItsNetworkPolicy(t *testing.T) {
	p := LaunchParams{CLIPath: "codex", PermissionMode: "default", Capabilities: &Capabilities{Allow: []string{CapShell}}}
	cmd, err := (&CodexAgent{}).LaunchCommand(p)
	require.NoError(t, err)
	assert.Contains(t, cmd, "--sandbox workspace-write -a never")
	assert.NotContains(t, cmd, "sandbox_workspace_write.network_access", "a non-empty preset keeps its own network policy")
}

// #7483 (Codex Test's #7477): a Codex team member whose chips are Shell with no deny (the built-in Coding Team's) runs --sandbox workspace-write -a never, which has no network, so its coral-board calls could
// not reach Coral and it could neither read nor post on its board. A member of a board with that pair gets the same Coral reach as the default mode, whatever the mode; nothing else changes.
func TestCodexBoardMemberWithShellChipsReachesCoral(t *testing.T) {
	const net = "sandbox_workspace_write.network_access=true"
	launch := func(p LaunchParams) string {
		t.Helper()
		p.CLIPath, p.SessionID = "codex", "11111111-2222-4333-8444-555555555555"
		cmd, err := (&CodexAgent{}).LaunchCommand(p)
		require.NoError(t, err)
		return cmd
	}
	shell := &Capabilities{Allow: []string{CapShell}}
	fourChips := &Capabilities{Allow: []string{CapShell, CapFileRead, CapFileWrite, CapGitWrite}}
	for _, mode := range []string{"", "default"} { // chips decide a Default's sandbox: no sandbox is never read from chips (#6422)
		for name, caps := range map[string]*Capabilities{"shell": shell, "the four chips": fourChips} {
			cmd := launch(LaunchParams{PermissionMode: mode, Capabilities: caps, BoardName: "coral-go-team"})
			assert.Contains(t, cmd, "--sandbox workspace-write -a never", "%s %q", name, mode)
			assert.Contains(t, cmd, net, "a board member with %s in mode %q reaches Coral", name, mode)
		}
	}
	// the explicit Auto and Don't ask are full access (task #26030): Shell with no deny restricts nothing, and full access needs no sandbox network
	for _, mode := range []string{"auto", "dontAsk"} {
		for name, caps := range map[string]*Capabilities{"shell": shell, "the four chips": fourChips} {
			cmd := launch(LaunchParams{PermissionMode: mode, Capabilities: caps, BoardName: "coral-go-team"})
			assert.Contains(t, cmd, "--dangerously-bypass-approvals-and-sandbox", "%s %q", name, mode)
			assert.NotContains(t, cmd, net, "%s %q", name, mode)
		}
	}
	// not a member of a board: the preset keeps its own network policy, as before
	assert.NotContains(t, launch(LaunchParams{PermissionMode: "default", Capabilities: shell}), net)
	// Default is Auto (#21335): a role's chips narrow its sandbox, they no longer make it ask, so these board members run workspace-write and never and reach Coral like the others
	for name, caps := range map[string]*Capabilities{
		"files only":      {Allow: []string{CapFileRead, CapFileWrite}},
		"shell with deny": {Allow: []string{CapShell}, Deny: []string{"Bash(rm:*)"}},
	} {
		cmd := launch(LaunchParams{PermissionMode: "default", Capabilities: caps, BoardName: "coral-go-team"})
		assert.Contains(t, cmd, "--sandbox workspace-write -a never", name)
		assert.Contains(t, cmd, net, name)
	}
	assert.NotContains(t, launch(LaunchParams{PermissionMode: "acceptEdits", BoardName: "coral-go-team"}), net, "accept edits asks")
	assert.NotContains(t, launch(LaunchParams{PermissionMode: "plan", BoardName: "coral-go-team"}), net, "read-only")
	assert.NotContains(t, launch(LaunchParams{PermissionMode: "bypassPermissions", Capabilities: shell, BoardName: "coral-go-team"}), net, "bypass needs none")
	assert.NotContains(t, launch(LaunchParams{Capabilities: &Capabilities{Allow: []string{CapFileRead}}, BoardName: "coral-go-team"}), net, "read-only caps")
	// an explicit network setting of the person's wins: it comes after Coral's default
	cmd := launch(LaunchParams{PermissionMode: "default", Capabilities: shell, BoardName: "coral-go-team", Flags: []string{"-c", "sandbox_workspace_write.network_access=false"}})
	assert.Less(t, strings.Index(cmd, "network_access=true"), strings.Index(cmd, "network_access=false"), cmd)
	// the launch carries no write access to Coral's folder either way
	assert.NotContains(t, launch(LaunchParams{PermissionMode: "default", Capabilities: shell, BoardName: "coral-go-team"}), "writable_roots")
}

// #7483 / Codex Test's #7485: Auto sent as the FLAGS the dashboard turns it into (no permission mode) is the same launch as Auto sent as the mode: it gets Coral's network too. The old dialog and the new
// team dialog send flags, and those launches started a Codex whose coral-board could not connect.
func TestCodexAutoSentAsFlagsReachesCoralLikeTheMode(t *testing.T) {
	const net = "sandbox_workspace_write.network_access=true"
	launch := func(p LaunchParams) string {
		t.Helper()
		p.CLIPath = "codex"
		cmd, err := (&CodexAgent{}).LaunchCommand(p)
		require.NoError(t, err)
		return cmd
	}
	for name, flags := range map[string][]string{
		"long flags":   {"--sandbox", "workspace-write", "-a", "never"},
		"equals forms": {"--sandbox=workspace-write", "--ask-for-approval=never"},
		"short flags":  {"-s", "workspace-write", "-a", "never"},
	} {
		// the pair earlier Coral versions stored for Auto is full access now (task #26030): nothing is left that needs Coral's network
		for _, mode := range []string{"", "default"} {
			cmd := launch(LaunchParams{PermissionMode: mode, Flags: flags})
			assert.Contains(t, cmd, "--dangerously-bypass-approvals-and-sandbox", name+" "+mode)
			assert.NotContains(t, cmd, "--sandbox", name+" "+mode)
		}
	}
	// the other pairs and the other modes keep their own policy
	for name, flags := range map[string][]string{
		"on-request": {"--sandbox", "workspace-write", "-a", "on-request"},
		"read-only":  {"--sandbox", "read-only", "-a", "never"},
		"untrusted":  {"--sandbox", "workspace-write", "-a", "untrusted"},
		"bypass":     {"--dangerously-bypass-approvals-and-sandbox"},
	} {
		assert.NotContains(t, launch(LaunchParams{Flags: flags}), net, name)
	}
	assert.Contains(t, launch(LaunchParams{}), "--dangerously-bypass-approvals-and-sandbox", "nothing typed is Default, which is Auto (#21335): full access")
	// chips on no board keep their own policy
	assert.NotContains(t, launch(LaunchParams{Capabilities: &Capabilities{Allow: []string{CapShell}}, Flags: []string{"--sandbox", "workspace-write", "-a", "never"}}), net)
}
