package agent

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/psquote"
)

// #153: Coral's trust for its own Codex hooks must be exactly what Codex computes, or Codex ignores it and asks. These
// are the keys and hashes Codex 0.161.0 wrote to a scratch CODEX_HOME when the person picked "Trust all and continue" for
// the hooks Coral passed (a scratch Coral whose tools were in D:\coral-team-cache\codex153-272787701\bin).
func TestCodexHookTrustMatchesWhatCodexWrites(t *testing.T) {
	command := "& 'D:/coral-team-cache/codex153-272787701/bin/coral-hook-agentic-state.exe'"
	written := map[string]string{ // key -> trusted_hash, as Codex wrote them
		`C:\<session-flags>\config.toml:session_start:0:0`:      "sha256:5879fde0d95f21d8cc2691fb3911cb94dfd032645097cf13c05bfacc95ebbd41",
		`C:\<session-flags>\config.toml:pre_tool_use:0:0`:       "sha256:1401b821aaf89cedbbfd9f35ec363180998679b93883d176d16832d0f36341e3",
		`C:\<session-flags>\config.toml:post_tool_use:0:0`:      "sha256:37ee971ab65817cdad6105260453b8c0b9a64f12de3549e7712b00d86b3096e3",
		`C:\<session-flags>\config.toml:user_prompt_submit:0:0`: "sha256:94bbd95f8dede581f1308f476aca5f9e97b37a15d44700ec4e089d052ab01e03",
		`C:\<session-flags>\config.toml:stop:0:0`:               "sha256:a3ef88f5a89a73f016b0c9abc911ca9551f3b1e80d4a9f06cecc04c3d8255789",
	}
	require.Len(t, codexHookEvents, len(written), "one trust entry per hook Coral passes")
	for _, event := range codexHookEvents {
		key := codexHookStateKey("windows", event)
		want, ok := written[key]
		require.True(t, ok, "%s: key %s", event, key)
		assert.Equal(t, want, codexHookTrustHash(event, command), event)
	}
	assert.Equal(t, "/<session-flags>/config.toml:stop:0:0", codexHookStateKey("linux", "Stop"), "elsewhere the synthetic path is made against /")

	// A changed command (another tools folder) is another hash: Codex then asks again, it never trusts a different hook.
	assert.NotEqual(t, codexHookTrustHash("Stop", command), codexHookTrustHash("Stop", strings.Replace(command, "codex153", "elsewhere", 1)))
}

// The flag is one -c setting hooks.state to an inline table: Codex splits a -c key on every "." and the keys hold
// "config.toml", so each key is a TOML literal string inside the value, and the hash a basic string.
func TestCodexHookTrustArgsShape(t *testing.T) {
	command := "& 'C:/Program Files (x86)/Coral/coral-hook-agentic-state.exe'"
	args := codexHookTrustArgs("windows", command)
	require.Len(t, args, 2)
	assert.Equal(t, "-c", args[0])
	assert.True(t, strings.HasPrefix(args[1], "hooks.state={'C:\\<session-flags>\\config.toml:session_start:0:0'={trusted_hash='sha256:"), args[1])
	assert.True(t, strings.HasSuffix(args[1], "'}}"), args[1])
	assert.NotContains(t, args[1], `"`, "#16207: no double quote, so a .cmd that starts Codex reads the whole argument as quoted text once it is wrapped (psquote.CmdArg)")
	_, wraps := psquote.CmdArg(args[1])
	assert.True(t, wraps, "the < > in the key are quoted for cmd.exe")
	for _, event := range codexHookEvents {
		assert.Contains(t, args[1], "'"+codexHookStateKey("windows", event)+"'={trusted_hash='"+codexHookTrustHash(event, command)+"'}")
	}
	assert.Equal(t, len(codexHookEvents), strings.Count(args[1], "trusted_hash="))
	assert.NotContains(t, strings.Join(args, " "), "bypass", "never Codex's --dangerously-bypass-hook-trust")
}

// The trust is given on every OS while the switch is on (#16008), whatever folder the hook tool is in; off, there is none and
// Codex shows its dialog as before. The hooks themselves are always passed.
func TestCodexHookTrustFollowsTheSwitchOnEveryOS(t *testing.T) {
	t.Cleanup(func() { codexTrustSwitch.Store(nil) })
	withHookTool(t)

	for _, on := range []bool{true, false} {
		SetCodexHookTrust(func() bool { return on })
		trusted, why := CodexHookTrust()
		args := strings.Join(codexHookArgs("sid"), " ")
		assert.Equal(t, on, trusted, "switch %v: %s", on, why)
		assert.Equal(t, on, strings.Contains(args, "hooks.state={"), "switch %v", on)
		assert.NotContains(t, args, "bypass", "never Codex's --dangerously-bypass-hook-trust")
		assert.Contains(t, args, "hooks.SessionStart=", "the hooks themselves are always passed")
		if !on {
			assert.Contains(t, why, "turned off in Settings")
		}
	}
	codexTrustSwitch.Store(nil)
	trusted, _ := CodexHookTrust()
	assert.False(t, trusted, "unwired is off: a launch nobody told the person's choice never trusts (#16128)")
	assert.NotContains(t, strings.Join(codexHookArgs("sid"), " "), "hooks.state={", "and passes no trust")
}

// Task #23578: Codex 0.172.0 accepts this hash and key. Coral's real LaunchCommand for 0.172.0 (all six hooks and this trust, the command in double quotes as macOS gives it) was run in a clean CODEX_HOME and
// opened on the input box with no "Hooks need review" (the capture is routes/testdata/codex_hook_trust/pty172_coral_launch_trusted.raw); the same launch with one more hook asked about that one only. These are
// the values that run was given, so a change to the hash or the key format that 0.172 would not accept fails here before it reaches a person.
func TestCodexTrustMatchesWhat0172Accepted(t *testing.T) {
	command := `"/Volumes/Coral 7/Coral.app/Contents/MacOS/coral-hook-agentic-state"`
	accepted := map[string]string{
		"SessionStart":      "sha256:5581f3f24c747d992d76ed671aac2919c6149fb0e1b4c4db972f9d4346d72a52",
		"UserPromptSubmit":  "sha256:e8d5fbc7ea945fdd8e4f434d724231768c86dcd5b6cdc5b9a047f15bc2b1efdf",
		"PreToolUse":        "sha256:50690869ba8f23a12e50feaaf74e7300cd946aedb5958b2571bc1524ce7ddfbb",
		"PostToolUse":       "sha256:e65601bc209ba5c00abb11907009ac3db593559164c23964e37f4485d4b67d45",
		"Stop":              "sha256:88ed814ef922460643b8ce2fabecd6ecd071caee27ccfc1988f9015cc5328025",
		"PermissionRequest": "sha256:ad4a35f4ecbfc876287fded115e28f4880f0d6bf8300613fe7471b631c2bc0ae",
	}
	events := codexHookEventsFor("0.172.0")
	require.Len(t, events, len(accepted), "0.172 gets the six hooks")
	flag := codexHookTrustArgsFor("darwin", command, events)[1]
	for _, event := range events {
		assert.Equal(t, accepted[event], codexHookTrustHash(event, command), event)
		assert.Contains(t, flag, "'"+codexHookStateKey("darwin", event)+"'={trusted_hash=\""+accepted[event]+"\"}", event)
	}
}

func TestCodexWakeAndRestartCarryTheLaunchHookTrust(t *testing.T) {
	withHookTool(t)
	previousProbe := CodexVersionProbe
	t.Cleanup(func() { CodexVersionProbe = previousProbe; codexTrustSwitch.Store(nil) })
	CodexVersionProbe = func(string) string { return "0.173.0" }
	for _, enabled := range []bool{true, false} {
		SetCodexHookTrust(func() bool { return enabled })
		for _, params := range []LaunchParams{
			{SessionID: "trust-launch"},
			{SessionID: "trust-wake", ResumeSessionID: "saved-thread", NoStartPrompt: true},
			{SessionID: "trust-restart", RestartNote: "\n\nContinue your assigned task."},
		} {
			cmd, err := (&CodexAgent{}).LaunchCommand(params)
			require.NoError(t, err)
			command, ok := ResolvePowerShellHookCommand("coral-hook-agentic-state")
			require.True(t, ok)
			if enabled {
				for _, event := range codexHookEventsFor("0.173.0") {
					require.Contains(t, cmd, codexHookTrustHash(event, command), params.SessionID)
				}
			} else {
				require.NotContains(t, cmd, "trusted_hash", params.SessionID)
			}
			require.NotContains(t, cmd, "dangerously-bypass-hook-trust")
		}
	}
}

// An app update may move its tools. Every new launch/resume must hash the
// command it actually installs rather than retain the old app's path/hash.
func TestCodexResumeTrustRecomputedAfterAppToolsMove(t *testing.T) {
	withHookTool(t)
	previousProbe := CodexVersionProbe
	t.Cleanup(func() { CodexVersionProbe = previousProbe; codexTrustSwitch.Store(nil) })
	CodexVersionProbe = func(string) string { return "0.174.0" }
	SetCodexHookTrust(func() bool { return true })
	before, ok := ResolvePowerShellHookCommand("coral-hook-agentic-state")
	require.True(t, ok)
	dir := t.TempDir()
	tool := "coral-hook-agentic-state"
	if runtime.GOOS == "windows" {
		tool += ".exe"
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, tool), nil, 0700))
	t.Setenv(HookDirEnv, dir)
	after, ok := ResolvePowerShellHookCommand("coral-hook-agentic-state")
	require.True(t, ok)
	require.NotEqual(t, before, after)
	for _, resume := range []string{"", "saved-thread"} {
		cmd, err := (&CodexAgent{}).LaunchCommand(LaunchParams{SessionID: "moved-app", ResumeSessionID: resume})
		require.NoError(t, err)
		for _, event := range codexHookEventsFor("0.174.0") {
			require.Contains(t, cmd, codexHookTrustHash(event, after))
			require.NotContains(t, cmd, codexHookTrustHash(event, before))
		}
		require.NotContains(t, cmd, "posthog")
		require.NotContains(t, cmd, "bypass-hook-trust")
	}
}
