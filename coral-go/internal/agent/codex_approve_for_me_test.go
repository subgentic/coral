package agent

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #15780 made Codex's Auto its own auto-review (--approve-for-me); task #26030 (the Operator) made it full access. Only a pick that capabilities narrowed to a sandbox still gets the review.
func codexAutoLaunch(t *testing.T, version string, params LaunchParams) string {
	t.Helper()
	old := CodexVersionProbe
	t.Cleanup(func() { CodexVersionProbe = old })
	CodexVersionProbe = func(string) string { return version }
	params.SessionID = "11111111-2222-3333-4444-555555555555"
	params.SessionName = "codex-11111111-2222-3333-4444-555555555555"
	params.WorkingDir = t.TempDir()
	cmd, err := (&CodexAgent{}).LaunchCommand(params)
	require.NoError(t, err)
	return cmd
}

func TestCodexAutoIsFullAccessAndOnlyANarrowedPickKeepsTheAutoReview(t *testing.T) {
	autoFlags := []string{"--sandbox", "workspace-write", "-a", "never"}
	for _, c := range []struct {
		name   string
		params LaunchParams
	}{
		{"mode", LaunchParams{PermissionMode: "auto"}},
		{"dontAsk", LaunchParams{PermissionMode: "dontAsk"}},
		{"the flags the dashboard sends", LaunchParams{Flags: autoFlags}},
		{"--full-auto", LaunchParams{Flags: []string{"--full-auto"}}},
		{"permission-mode flag", LaunchParams{Flags: []string{"--permission-mode", "auto"}}},
		{"resume", LaunchParams{PermissionMode: "auto", ResumeSessionID: "99999999-2222-3333-4444-555555555555"}},
		// #21335 (the Operator): Default is Auto, so it gets the auto-review too, whatever its capabilities, whose Shell rule used to make it ask
		{"Default (no mode)", LaunchParams{}},
		{"Default, named", LaunchParams{PermissionMode: "default"}},
		{"Default with Shell and no deny", LaunchParams{Capabilities: &Capabilities{Allow: []string{"shell"}}}},
		{"Default with a role's Shell deny list", LaunchParams{PermissionMode: "default", Capabilities: &Capabilities{Allow: []string{"shell"}, Deny: []string{"git_write"}}}},
		{"Default with coral-hub's narrow shell list (#21335)", LaunchParams{PermissionMode: "default", Capabilities: &Capabilities{Allow: []string{"file_read", "file_write", "web_access", "shell:npm *", "shell:npx *", "shell:coral-board *"}}}},
		{"Auto narrowed by a role's Shell rule", LaunchParams{PermissionMode: "auto", Capabilities: &Capabilities{Allow: []string{"shell"}, Deny: []string{"git_write"}}}},
	} {
		if c.params.Capabilities == nil { // task #26030 (the Operator): Codex's Auto is full access, so no review stands in and no sandbox is left to review for
			for _, v := range []string{"0.100.1", "0.162.9", "0.163.0", "0.166.0", "", "unreadable"} {
				cmd := codexAutoLaunch(t, v, c.params)
				assert.Contains(t, cmd, "--dangerously-bypass-approvals-and-sandbox", c.name+" "+v)
				assert.NotContains(t, cmd, "--approve-for-me", c.name+" "+v)
				assert.NotContains(t, cmd, "--sandbox", c.name+" "+v+": nothing else sets a sandbox")
				assert.Equal(t, 1, strings.Count(cmd, "--dangerously-bypass-approvals-and-sandbox"), c.name+" "+v)
			}
			continue
		}
		cmd := codexAutoLaunch(t, "0.163.0", c.params) // capabilities narrowed the pick to a sandbox: Codex's own review still judges what would have asked
		assert.Contains(t, cmd, "--approve-for-me", c.name)
		assert.NotContains(t, cmd, "--sandbox", c.name+": --approve-for-me carries the sandbox")
		assert.NotContains(t, cmd, "--dangerously-bypass-approvals-and-sandbox", c.name+": a role's chips never leave the sandbox (#6422)")
		assert.NotContains(t, cmd, " never", c.name+": and the approval policy")
		assert.Equal(t, 1, strings.Count(cmd, "--approve-for-me"), c.name)
		for _, v := range []string{"0.162.9", "0.162.0", "0.100.1"} { // a version READ as older keeps today's pair
			old := codexAutoLaunch(t, v, c.params)
			assert.NotContains(t, old, "--approve-for-me", c.name+": Codex "+v+" keeps today's pair")
			assert.Contains(t, old, "--sandbox workspace-write -a never", c.name+" "+v)
		}
		for _, v := range []string{"0.163.0", "0.166.0", "", "unreadable"} { // #16007 (the Operator): a version that cannot be read is the newest
			cur := codexAutoLaunch(t, v, c.params)
			assert.Contains(t, cur, "--approve-for-me", c.name+": Codex "+v)
			assert.NotContains(t, cur, "--sandbox", c.name+" "+v)
		}
	}
}

func TestCodexAutoReviewLeavesEveryOtherPickAlone(t *testing.T) {
	for _, c := range []struct {
		name   string
		params LaunchParams
		want   string
	}{
		{"Plan", LaunchParams{PermissionMode: "plan"}, "--sandbox read-only -a on-request"},
		{"Accept edits", LaunchParams{PermissionMode: "acceptEdits"}, "--sandbox workspace-write -a on-request"},
		{"Bypass", LaunchParams{PermissionMode: "bypassPermissions"}, "--dangerously-bypass-approvals-and-sandbox"},
		{"Full access kept", LaunchParams{PermissionMode: "auto", KeepFullAccess: true}, "--dangerously-bypass-approvals-and-sandbox"},
		{"Default with read-only capabilities: narrowed, and no longer asking (#21335)", LaunchParams{Capabilities: &Capabilities{Allow: []string{"file_read"}}}, "--sandbox read-only -a never"},
	} {
		cmd := codexAutoLaunch(t, "0.170.0", c.params)
		assert.Contains(t, cmd, c.want, c.name)
		assert.NotContains(t, cmd, "--approve-for-me", c.name)
	}
}

func TestCodexAutoNoteSaysWhichAutoRuns(t *testing.T) {
	on := CodexAutoNote([]string{"--approve-for-me"}, nil, "auto", false)
	assert.Contains(t, on, "auto-review")
	assert.Contains(t, on, "outside the sandbox, such as writing outside the workspace, without asking you", "Security's #15795: the widening is said plainly")
	assert.Contains(t, on, "Shell rule", "a role's Shell rule may still narrow it, said in the note")
	off := CodexAutoNote([]string{"--sandbox", "workspace-write", "-a", "never"}, nil, "auto", false)
	assert.Contains(t, off, "older than 0.163.0")
	assert.Empty(t, CodexAutoNote([]string{"--sandbox", "workspace-write", "-a", "on-request"}, nil, "auto", false), "narrowed: CodexModeNote speaks")
	assert.Empty(t, CodexAutoNote([]string{"--sandbox", "read-only", "-a", "on-request"}, nil, "plan", false))
	assert.Empty(t, CodexAutoNote([]string{"--dangerously-bypass-approvals-and-sandbox"}, nil, "auto", true))
	assert.Contains(t, CodexAutoNote([]string{"--dangerously-bypass-approvals-and-sandbox"}, nil, "auto", false), "full access", "task #26030: Auto says what it is")
}

// #21335: Default is Auto, so a person's Accept edits (a choice to be asked) must not be recorded as Default: it stays Accept edits through a restart, a wake and a resurrect, and launches on-request.
func TestCodexAcceptEditsIsRecordedAsAcceptEditsAndNeverRunsAuto(t *testing.T) {
	assert.Equal(t, "acceptEdits", PermissionModeForCLI("codex", "acceptEdits"))
	cmd := codexAutoLaunch(t, "0.170.0", LaunchParams{PermissionMode: PermissionModeForCLI("codex", "acceptEdits")})
	assert.Contains(t, cmd, "--sandbox workspace-write -a on-request")
	assert.NotContains(t, cmd, "--approve-for-me")
	assert.NotContains(t, cmd, " -a never")
}

// task #26030 (the Codex walk, task #25966): in Auto a Codex could not dial Coral on 127.0.0.1 ("operation not permitted") and every board call and every git commit asked for an approval. Auto
// is full access now: its launch carries no sandbox flag and no approval flag at all, so loopback calls and writes to the repo's git config are not blocked, on every start.
func TestCodexAutoLaunchCarriesNoSandboxOrApprovalFlag(t *testing.T) {
	for _, p := range []LaunchParams{
		{PermissionMode: "auto"}, {PermissionMode: "dontAsk"}, {}, {PermissionMode: "default"},
		{PermissionMode: "auto", ResumeSessionID: "99999999-2222-3333-4444-555555555555"},        // a wake or a restart
		{PermissionMode: "auto", Flags: []string{"--sandbox", "workspace-write", "-a", "never"}}, // what an earlier Coral stored for Auto
	} {
		cmd := codexAutoLaunch(t, "0.170.0", p)
		for _, bad := range []string{" --sandbox", " -s ", " -a ", "--ask-for-approval", "--full-auto", "--approve-for-me", "sandbox_workspace_write"} {
			assert.NotContains(t, cmd, bad, "%+v", p)
		}
		assert.Equal(t, 1, strings.Count(cmd, "--dangerously-bypass-approvals-and-sandbox"), "%+v", p)
	}
}
