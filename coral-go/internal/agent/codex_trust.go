package agent

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"runtime"
	"strings"
	"sync/atomic"

	"github.com/subgentic/coral/internal/codexplugins"
	"github.com/subgentic/coral/internal/foldertrust"
)

// Trusting Coral's own Codex hooks (#153). Codex 0.161 runs a hook only once the person has trusted it: until then a
// Coral-launched Codex opens on "Hooks need review" and Coral gets no hook events from it (#147). Codex reads that trust,
// a hooks.state.<key>.trusted_hash entry, from the user's config.toml and from the session's -c flags only (never from a
// project, a plugin or managed config: a repository can't trust its own hooks), so Coral gives it per launch with -c, for
// exactly the hooks it passes, and never writes CODEX_HOME. Every other hook Codex loads (the person's own, a repository's,
// a plugin's) still asks. Codex's --dangerously-bypass-hook-trust is never used: it skips the review for all of them.
//
// Coral trusts its own hooks by default on every OS (the Operator's decision, #16008): the person asked not to be asked on
// each launch. The trust covers only Coral's exact hook commands, hashed as Codex hashes them; the switch "Trust Coral's
// hooks in Codex" turns it off. A hook tool that could be swapped by anything running as this user would run outside Codex's
// sandbox: that is the accepted trade-off of this default, and the reason the trust never extends past those commands.

// codexHookEventLabel is Codex's key label for each event Coral installs a hook for (hook_event_key_label).
var codexHookEventLabel = map[string]string{
	"SessionStart":      "session_start",
	"UserPromptSubmit":  "user_prompt_submit",
	"PreToolUse":        "pre_tool_use",
	"PermissionRequest": "permission_request",
	"PostToolUse":       "post_tool_use",
	"Stop":              "stop",
}

// codexSessionFlagsSource is the key source Codex gives hooks set with -c: synthetic_layer_path("<session-flags>/config.toml"),
// an absolute path made against C:\ on Windows and / elsewhere.
func codexSessionFlagsSource(goos string) string {
	if goos == "windows" {
		return `C:\<session-flags>\config.toml`
	}
	return "/<session-flags>/config.toml"
}

// codexHookStateKey is Codex's hook_key for Coral's hook on event: the source, the event's label, then the matcher group and
// the handler's indexes (Coral passes one group with one handler per event).
func codexHookStateKey(goos, event string) string {
	return codexSessionFlagsSource(goos) + ":" + codexHookEventLabel[event] + ":0:0"
}

// codexHookTrustHash is Codex's hash of Coral's hook on event (version_for_toml of NormalizedHookIdentity): the sha256 of
// the compact JSON, keys sorted, of the event's label and the matcher group as Codex normalizes it, the handler with its
// default timeout (600 s) and async false, and no matcher, commandWindows or statusMessage, as codexHookArgs passes it.
// The JSON is written without HTML escaping, as serde_json writes it ("&" stays "&").
func codexHookTrustHash(event, command string) string {
	identity := map[string]any{
		"event_name": codexHookEventLabel[event],
		"hooks": []any{map[string]any{
			"type":    "command",
			"command": command,
			"timeout": 600,
			"async":   false,
		}},
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(identity) // maps encode with sorted keys
	sum := sha256.Sum256(bytes.TrimSuffix(b.Bytes(), []byte("\n")))
	return "sha256:" + hex.EncodeToString(sum[:])
}

// codexHookTrustArgs is the -c flag that trusts Coral's hook command on each of codexHookEvents, for this launch only:
// hooks.state set to an inline table of the five entries. One flag for the table, because Codex splits a -c key on every "."
// (apply_toml_override) and the entries' keys hold one ("config.toml"); inside the value the TOML parser reads them as
// literal ('...') keys, backslashes and all.
func codexHookTrustArgs(goos, command string) []string {
	return codexHookTrustArgsFor(goos, command, codexHookEvents)
}

// codexHookTrustArgsFor is codexHookTrustArgs for the hooks (events) installed.
func codexHookTrustArgsFor(goos, command string, events []string) []string {
	entries := make([]string, 0, len(events))
	for _, event := range events {
		hash := tomlString(codexHookTrustHash(event, command))
		if goos == "windows" { // no double quote in the value: a .cmd that starts Codex reads the < > in the key as redirects unless the whole argument is quoted, and cmd.exe counts every " (#16207)
			hash = "'" + codexHookTrustHash(event, command) + "'" // a TOML literal string: the hash is "sha256:" and hex, nothing to escape
		}
		entries = append(entries, fmt.Sprintf("'%s'={trusted_hash=%s}", codexHookStateKey(goos, event), hash))
	}
	return []string{"-c", "hooks.state={" + strings.Join(entries, ",") + "}"}
}

// codexTrustSwitch reads the setting "Trust Coral's hooks in Codex" (codex_trust_coral_hooks): set once at startup from the
// settings store, read on each launch. nil is on (the default).
var codexTrustSwitch atomic.Pointer[func() bool]

// Publisher grants are independent of the switch for Coral's own hooks. The
// setting is wired by startup; nil or a failed settings read grants nothing.
var codexPublisherSource atomic.Pointer[func() []string]

func SetCodexTrustedPublishers(source func() []string) { codexPublisherSource.Store(&source) }

// SetCodexHookTrust sets the switch codexHookArgs reads.
func SetCodexHookTrust(on func() bool) { codexTrustSwitch.Store(&on) }

func codexTrustOn() bool {
	if f := codexTrustSwitch.Load(); f != nil && *f != nil {
		return (*f)()
	}
	return false // unwired: nobody told the launch what the person chose, so it never trusts (#16128)
}

// CodexHookTrust says whether Coral would trust its Codex hooks on a launch now, and why not: the switch, or a hook tool
// with no absolute path. For the settings page and the launch.
func CodexHookTrust() (trusted bool, why string) {
	if !codexTrustOn() {
		return false, "turned off in Settings"
	}
	if hookToolPath("coral-hook-agentic-state") == "" {
		return false, "the hook tool has no absolute path (no tools folder, or no tool in it)"
	}
	return true, ""
}

// codexHookTrustFor is the trust flags for command on this launch, or none with one log line saying why.
func codexHookTrustFor(sessionID, command string, events []string) []string {
	var entries []string
	if ok, why := CodexHookTrust(); !ok {
		slog.Info("codex asks the person to review Coral's hooks: Coral doesn't trust them for it", "session", sessionID, "why", why)
	} else if command != "" && len(events) > 0 {
		own := codexHookTrustArgsFor(runtime.GOOS, command, events)[1]
		entries = append(entries, strings.TrimSuffix(strings.TrimPrefix(own, "hooks.state={"), "}"))
	}
	if source := codexPublisherSource.Load(); source != nil && *source != nil {
		allowed := map[string]bool{}
		for _, id := range (*source)() {
			allowed[id] = true
		}
		if len(allowed) > 0 {
			home, _ := os.UserHomeDir()
			for _, plugin := range codexplugins.Discover(foldertrust.CodexConfigPath(home)) {
				if !allowed[plugin.PublisherID] {
					continue
				}
				content, err := plugin.ContentHash()
				if err != nil {
					slog.Warn("Codex publisher hook trust skipped", "session", sessionID, "publisher", plugin.PublisherID, "plugin", plugin.ID, "error", err)
					continue
				}
				for _, hook := range plugin.Hooks {
					// Every component of this key is checked by discovery, including
					// the manifest hook path. Values are only sha256 hex, so literal
					// strings also preserve Windows cmd-shim argument quoting.
					entries = append(entries, fmt.Sprintf("'%s'={trusted_hash='%s',trusted_content_hash='%s'}", hook.Key, hook.Hash, content))
				}
				slog.Info("Codex plugin hooks trusted by the person's publisher grant", "session", sessionID, "publisher", plugin.PublisherID, "plugin", plugin.ID)
			}
		}
	}
	if len(entries) == 0 {
		return nil
	}
	return []string{"-c", "hooks.state={" + strings.Join(entries, ",") + "}"}
}
