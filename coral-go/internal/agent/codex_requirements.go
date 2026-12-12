package agent

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/pelletier/go-toml/v2"

	"github.com/subgentic/coral/internal/executil"
	"github.com/subgentic/coral/internal/logsafe"
)

// Full access turned off on a computer (task #26137). An administrator can forbid Codex's Full Access with requirements: a requirements.toml that leaves danger-full-access out of
// allowed_sandbox_modes (or never out of allowed_approval_policies, :danger-full-access out of allowed_permission_profiles, user out of allowed_approvals_reviewers). Codex then shows
// "Full Access (disabled)" in /permissions, and a launch with --dangerously-bypass-approvals-and-sandbox falls back to Ask for approval: the agent stops on every command. So before a
// Codex launch that would be full access, Coral reads the same requirement sources Codex reads (codex-rs/config/src/loader, 0.174 to 0.177) and, when Full access is not allowed, launches
// with --approve-for-me instead, the "Approve for me" pick: the workspace-write sandbox, with Codex's own reviewer judging what would ask. Coral only reads these files; it never edits
// Codex's config or weakens a policy.
//
// The sources, each a requirements TOML:
//   - /etc/codex/requirements.toml (Windows: %ProgramData%\OpenAI\Codex\requirements.toml), and the legacy /etc/codex/managed_config.toml;
//   - macOS device management: the com.openai.codex domain's requirements_toml_base64 in /Library/Managed Preferences (the user's own folder first);
//   - a ChatGPT business plan's cloud requirements, as Codex last cached them in CODEX_HOME (cloud-config-bundle-cache.json, managed-config-*.json). Codex fetches them at each start and
//     keeps them an hour; a cache Coral finds older than that still says what the plan required, and is the best word before a launch.

// CodexFullAccessOffNote is what the person reads beside the agent, once its launch was changed or Codex said it refused Full access.
const CodexFullAccessOffNote = "Full access is turned off on this computer, so Codex approves its own commands (Approve for me)."

// CodexFullAccessRefusedMarker is the text of Codex's own startup warning when a launch flag is not in the allowed set ("Configured value for `sandbox_mode` is disallowed by
// requirements; falling back to required value ..."), seen on the agent's screen after a launch (task #26137, part 3).
const CodexFullAccessRefusedMarker = "disallowed by requirements"

// CodexFullAccessProbe reports whether Full access is turned off for Codex on this computer. Set once at startup (CodexFullAccessOffHere); nil (a test) knows of no policy, so launches are
// as before.
var CodexFullAccessProbe func() bool

// codexFullAccessOff is the probe's answer, false with no probe.
func codexFullAccessOff() bool { return CodexFullAccessProbe != nil && CodexFullAccessProbe() }

// codexRequirementSources are where the requirement TOMLs are read from; variables so a test points them at its own files.
var (
	codexSystemRequirementFiles = defaultCodexSystemRequirementFiles
	codexManagedPrefsFiles      = defaultCodexManagedPrefsFiles
	codexHomeDir                = defaultCodexHome
	// codexManagedPrefsRead gives a managed-preferences plist's requirements_toml_base64 value ("" when it has none).
	codexManagedPrefsRead = readCodexManagedPrefs
)

func defaultCodexSystemRequirementFiles() []string {
	if runtime.GOOS == "windows" {
		base := os.Getenv("ProgramData")
		if base == "" {
			base = `C:\ProgramData`
		}
		return []string{filepath.Join(base, "OpenAI", "Codex", "requirements.toml")}
	}
	return []string{"/etc/codex/requirements.toml", "/etc/codex/managed_config.toml"}
}

func defaultCodexManagedPrefsFiles() []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	var out []string
	if u, err := user.Current(); err == nil && u.Username != "" {
		out = append(out, filepath.Join("/Library/Managed Preferences", u.Username, "com.openai.codex.plist"))
	}
	return append(out, "/Library/Managed Preferences/com.openai.codex.plist")
}

func defaultCodexHome() string {
	if p := os.Getenv("CODEX_HOME"); p != "" {
		return p
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".codex")
}

func readCodexManagedPrefs(path string) (string, error) {
	out, err := executil.Output(5*time.Second, "/usr/bin/plutil", "-extract", "requirements_toml_base64", "raw", "-o", "-", path)
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) { // the domain is there without the key: no requirements in it
			return "", nil
		}
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// CodexFullAccessOffHere is the startup probe: the answer is kept for a few minutes (a policy changes rarely; a launch should not read five files each time).
func CodexFullAccessOffHere() bool {
	codexPolicyCache.mu.Lock()
	defer codexPolicyCache.mu.Unlock()
	if !codexPolicyCache.at.IsZero() && time.Since(codexPolicyCache.at) < codexPolicyCacheFor {
		return codexPolicyCache.off
	}
	off, source := CodexFullAccessDisallowed()
	if off && !codexPolicyCache.off {
		slog.Info("Codex's Full access is turned off on this computer: Codex agents that would get it start as Approve for me", "source", logsafe.Path(source))
	}
	codexPolicyCache.off, codexPolicyCache.at = off, time.Now()
	return off
}

const codexPolicyCacheFor = 5 * time.Minute

var codexPolicyCache struct {
	mu  sync.Mutex
	off bool
	at  time.Time
}

// CodexFullAccessDisallowed reads every source and says whether any forbids Full access, and which. A missing source says nothing. One that cannot be read or parsed says nothing either
// (logged): Coral does not guess a policy it cannot see, and the launch stays as it was.
func CodexFullAccessDisallowed() (bool, string) {
	for _, path := range codexSystemRequirementFiles() {
		data, err := readCodexSource(path)
		if err != nil {
			codexPolicyReadFailed(path, err)
			continue
		}
		if codexRequirementsForbidFullAccess(path, data) {
			return true, path
		}
	}
	for _, path := range codexManagedPrefsFiles() {
		if _, err := os.Stat(path); err != nil {
			codexPolicyReadFailed(path, err)
			continue
		}
		b64, err := codexManagedPrefsRead(path)
		if err != nil {
			codexPolicyReadFailed(path, err)
			continue
		}
		if b64 == "" {
			continue
		}
		data, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			slog.Warn("could not read Codex's managed requirements", "path", logsafe.Path(path), "error", err)
			continue
		}
		if codexRequirementsForbidFullAccess(path, data) {
			return true, path
		}
	}
	home := codexHomeDir()
	caches := []string{filepath.Join(home, "cloud-config-bundle-cache.json")}
	if more, _ := filepath.Glob(filepath.Join(home, "managed-config-*.json")); len(more) > 0 {
		caches = append(caches, more...)
	}
	for _, path := range caches {
		data, err := readCodexSource(path)
		if err != nil {
			codexPolicyReadFailed(path, err)
			continue
		}
		for _, fragment := range codexCloudRequirementFragments(path, data) {
			if codexRequirementsForbidFullAccess(path, []byte(fragment)) {
				return true, path
			}
		}
	}
	return false, ""
}

// codexSourceMaxBytes caps what is read from one requirements source: a real requirements file is a few hundred bytes, so a huge one (a mistake, a link to a device or log) is not read whole.
const codexSourceMaxBytes = 1 << 20

var errCodexSourceTooBig = errors.New("larger than 1 MiB")

// readCodexSource reads one requirements source, at most codexSourceMaxBytes; a larger file is an error (the source is left out, as an unreadable one is), never a cut-off TOML that could read as a policy.
func readCodexSource(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, codexSourceMaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > codexSourceMaxBytes {
		return nil, errCodexSourceTooBig
	}
	return data, nil
}

func codexPolicyReadFailed(path string, err error) {
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	slog.Warn("could not read a Codex requirements source: it is left out, and Codex launches as before", "path", logsafe.Path(path), "error", codexErrorKind(err))
}

// codexErrorKind is a read error without the path an fs error repeats ("open /Users/name/...: permission denied" is "permission denied"): the log names the path once, through logsafe
// (Security INFO, task #26198).
func codexErrorKind(err error) error {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return pe.Err
	}
	return err
}

// codexCloudRequirementFragments are the requirement TOMLs in a cached cloud config bundle: signed_payload.bundle.requirements_toml.enterprise_managed[].contents.
func codexCloudRequirementFragments(path string, data []byte) []string {
	var file struct {
		SignedPayload struct {
			Bundle struct {
				RequirementsTOML struct {
					EnterpriseManaged []struct {
						Contents string `json:"contents"`
					} `json:"enterprise_managed"`
				} `json:"requirements_toml"`
			} `json:"bundle"`
		} `json:"signed_payload"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		slog.Warn("could not read Codex's cached cloud requirements", "path", logsafe.Path(path), "error", err)
		return nil
	}
	var out []string
	for _, f := range file.SignedPayload.Bundle.RequirementsTOML.EnterpriseManaged {
		out = append(out, f.Contents)
	}
	return out
}

// codexRequirementsForbidFullAccess says whether one requirements TOML leaves Full access out, the way Codex's permissions menu decides it (tui/src/permission_discovery.rs): a list
// that is set and lacks danger-full-access (sandbox modes), never (approval policies) or user (approvals reviewers), or a profile table that does not allow :danger-full-access. A key
// that is not set allows everything.
func codexRequirementsForbidFullAccess(path string, data []byte) bool {
	var req struct {
		Sandboxes *[]string       `toml:"allowed_sandbox_modes"`
		Approvals []any           `toml:"allowed_approval_policies"`
		Reviewers *[]string       `toml:"allowed_approvals_reviewers"`
		Profiles  *map[string]any `toml:"allowed_permission_profiles"`
	}
	var raw map[string]any
	if err := toml.Unmarshal(data, &raw); err != nil {
		slog.Warn("could not read a Codex requirements file", "path", logsafe.Path(path), "error", err)
		return false
	}
	if err := toml.Unmarshal(data, &req); err != nil {
		slog.Warn("could not read a Codex requirements file", "path", logsafe.Path(path), "error", err)
		return false
	}
	if req.Sandboxes != nil && !slices.Contains(*req.Sandboxes, "danger-full-access") {
		return true
	}
	if _, set := raw["allowed_approval_policies"]; set {
		never := false
		for _, a := range req.Approvals {
			if s, ok := a.(string); ok && s == "never" {
				never = true
			}
		}
		if !never {
			return true
		}
	}
	if req.Reviewers != nil && !slices.Contains(*req.Reviewers, "user") {
		return true
	}
	if req.Profiles != nil {
		if v, ok := (*req.Profiles)[":danger-full-access"].(bool); !ok || !v {
			return true
		}
	}
	return false
}

// useCodexApproveForMe turns a full-access launch into Approve for me when Full access is turned off on this computer: the bypass switch becomes Auto's workspace pair (with the network an
// agent on a board needs to reach Coral, codexCoralSandboxNetwork), then Codex's own review (--approve-for-me). A Codex older than codexApproveForMeMin has no review: it gets the workspace
// sandbox that asks, which is where Codex itself would have fallen back. turned says whether the launch was changed.
func useCodexApproveForMe(parts []string, params LaunchParams, version string) (out []string, turned bool) {
	at := -1
	for i := 0; i < len(parts); i++ {
		if parts[i] == "--" {
			break
		}
		if parts[i] == "-c" || parts[i] == "--config" {
			i++
			continue
		}
		if parts[i] == "--dangerously-bypass-approvals-and-sandbox" || parts[i] == "--yolo" {
			at = i
			break
		}
	}
	if at < 0 || !codexFullAccessOff() {
		return parts, false
	}
	approval := "never"
	if !codexHasFeature(version, codexApproveForMeMin) {
		approval = "on-request"
	}
	out = append(append(append([]string(nil), parts[:at]...), "--sandbox", "workspace-write", "-a", approval), parts[at+1:]...)
	out = codexCoralSandboxNetwork(out, params)
	if approval == "never" {
		out = useCodexAutoReview(out)
	}
	return out, true
}
