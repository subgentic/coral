// Checking that the agent CLIs are installed and their versions (moved out of system.go, #5003; no behaviour change).

package routes

import (
	"context"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/agentenv"
	"github.com/subgentic/coral/internal/executil"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/agentsignin"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/opencode"
	"github.com/subgentic/coral/internal/tmux"
	"github.com/subgentic/coral/internal/tracking"
)

// cliGOOS is the OS this server runs on, a variable so a test can answer as another.
var cliGOOS = runtime.GOOS

// CLICheck verifies whether a CLI tool is installed and returns its version.
// GET /api/system/cli-check?type=claude  (check by agent type)
// GET /api/system/cli-check?binary=/path/to/codex  (check specific path)
func (h *SystemHandler) CLICheck(w http.ResponseWriter, r *http.Request) {
	binaryPath := r.URL.Query().Get("binary")
	agentType := r.URL.Query().Get("type")

	if binaryPath == "" && agentType == "" {
		errBadRequest(w, "type or binary parameter required")
		return
	}
	if binaryPath != "" {
		// Running a named binary is the Operator's, and only a CLI's: never a path an agent
		// chose or could have written (#3583, Security's sweep item 5).
		if cloud.Tunneled(r) || !humanInputCaller(r) {
			writeError(w, http.StatusForbidden, "operator_only", "only the Operator can check a CLI by its path")
			return
		}
		if why := h.cliCheckRefusal(r.Context(), binaryPath, agentType); why != "" {
			errBadRequest(w, why)
			return
		}
	}

	if why := agent.UnsupportedReason(cliGOOS, agentType); why != "" && binaryPath == "" { // not offered on this server's OS: the picker hides it and says why (#12038)
		writeJSON(w, http.StatusOK, map[string]any{"found": false, "supported": false, "message": why, "agent_type": agentType})
		return
	}
	var installCmd, installURL, installNote string
	fromSetting := false // the path checked is the saved CLI path, not the one on PATH or one asked for by its path
	if binaryPath == "" {
		info := agent.GetCLIInfo(agentType)
		if info == nil {
			writeJSON(w, http.StatusOK, map[string]any{"found": true, "agent_type": agentType})
			return
		}
		binaryPath = info.Binary
		installCmd, installURL, installNote = info.InstallCommand, info.InstallURL, info.InstallNote
		// The CLI path setting is what launch runs, so a check by type looks
		// there first: a configured path is not reported as "not found" (#3169).
		// It is never replaced by the CLI on PATH (#4354): this check RUNS what it finds
		// (--version), so unreadable settings or a configured path that cannot be run is
		// said so, as launch and the model listing say it (#4350, #4432).
		if h.ss != nil {
			settings, serr := h.ss.GetSettingsForCLI(r.Context())
			if serr != nil {
				writeError(w, http.StatusServiceUnavailable, "", "Coral's settings could not be read; try again")
				return
			}
			if p := agent.ResolveCLIPath(settings, agentType); p != "" {
				run, refused := p, ""
				real, rerr := cliRealPath(p)
				var unfollowed *agent.UnfollowedChainError
				// Junctions Coral would not follow are refused as a launch refuses them, never checked as typed; through junctions Windows will not open, the program they
				// lead to is screened as a launch screens it (#582).
				unfollowable := errors.As(rerr, &unfollowed)
				if rerr == nil && real != p {
					refused = agent.FollowedCLIRefusal(real, func(q string) string { return untrustedLocationOf(r.Context(), h.cfg, h.ss, q) })
					run = real
				}
				if refused != "" {
					writeJSON(w, http.StatusOK, hubCLIReply(r, map[string]any{
						"found":      false,
						"status":     tracking.PrereqMissing,
						"binary":     p,
						"agent_type": agentType,
						"configured": true,
						"setting":    agent.CLIPathSettingKey(agentType),
						"message":    fmt.Sprintf("the CLI path set in Settings > Providers (%s = \"%s\") leads through junctions to %s, which is %s, so a launch refuses it: install it somewhere else or set another path", agent.CLIPathSettingKey(agentType), p, run, refused),
					}))
					return
				}
				if unfollowable || configuredCLIRunnable(run, agentType) != nil {
					writeJSON(w, http.StatusOK, hubCLIReply(r, map[string]any{
						"found":      false,
						"status":     tracking.PrereqMissing,
						"binary":     p,
						"agent_type": agentType,
						"configured": true,
						"setting":    agent.CLIPathSettingKey(agentType), // launch refuses the same way (#115)
						"message":    fmt.Sprintf("the CLI path set in Settings > Providers (%s = \"%s\") can't be run; Coral does not run another program in its place: fix it or clear it to use the one on PATH", agent.CLIPathSettingKey(agentType), p),
					}))
					return
				}
				binaryPath = run
				fromSetting = true
			}
		}
	}

	// Analytics tracks only the known tools checked by agent type; a caller-
	// supplied binary path is not a prerequisite observation.
	tool := prerequisiteTool(agentType)
	trackable := tool != "" && r.URL.Query().Get("binary") == ""
	source := tracking.SourceCLICheck
	switch r.URL.Query().Get("source") {
	case tracking.SourceCLIRecheck:
		source = tracking.SourceCLIRecheck
	case tracking.SourceSettingsCheck: // the Settings dialog's Claude account Check (#10671)
		source = tracking.SourceSettingsCheck
	}

	// A person's Check again is the moment after an install: re-read the saved Path, which a running Coral does not see otherwise (#457). An ordinary check does not.
	if source == tracking.SourceCLIRecheck {
		cliRefreshSavedPath()
	}

	// Try LookPath first, then common install locations
	resolvedPath, err := cliLookPath(binaryPath)
	if err != nil {
		found := cliCommonPath(binaryPath)
		var refused agent.CommonLookup
		if found != "" && agentType != "" && r.URL.Query().Get("binary") == "" {
			// The same screen a launch gives a CLI found in a common place (#12053): one inside an agent's working folder or Coral's data folder is not used, so the check says it is found
			// but not used, not that it is installed (the picker showed agy as installed and the launch then refused it).
			screen := func(p string) string { return untrustedLocationOf(r.Context(), h.cfg, h.ss, p) }
			if why := screen(found); why != "" {
				if next := agent.CommonPlaceLookup(binaryPath, screen); next.Path != "" {
					found = next.Path // a later place holds one a launch would use
				} else {
					refused = agent.CommonLookup{Refused: why, RefusedPath: found}
					found = ""
				}
			}
		}
		if found == "" && refused.Refused == "" && agentType != "" && r.URL.Query().Get("binary") == "" {
			// On PATH only through junctions Windows will not open: the program they lead to, as a launch follows them (#582), with the same screen.
			if p, _, _ := cliThroughUntrustedMount(binaryPath); p != "" && !agent.InTempFolder(p) && untrustedLocationOf(r.Context(), h.cfg, h.ss, p) == "" {
				found = p
			}
		}
		if found != "" {
			resolvedPath = found
		} else {
			result := map[string]any{
				"found":      false,
				"status":     tracking.PrereqMissing,
				"binary":     binaryPath,
				"agent_type": agentType,
			}
			if installCmd != "" {
				result["install_command"] = installCmd
			}
			if installURL != "" {
				result["install_url"] = installURL // the vendor's own page, shown as a link (#4569)
			}
			if installNote != "" {
				result["install_note"] = installNote
			}
			if refused.Refused != "" { // found, and not used: the folder it is in is one a launch refuses (#12053)
				delete(result, "install_command") // installing it again would not fix this
				delete(result, "install_url")
				result["refused"] = refused.Refused
				result["install_note"] = cliRefusedNote(agent.TildePath(refused.RefusedPath), refused.Refused, agent.CLIPathSettingKey(agentType))
				if cloud.Tunneled(r) {
					result["refused"] = "in a folder a launch refuses" // the reason names an agent and its folder: not through Coral Hub (Security's SHOULD)
					result["install_note"] = cliRefusedNoteTunneled(agent.CLIPathSettingKey(agentType))
				}
			}
			if cliShareSkipped(binaryPath) { // a common place on a network share did not answer in time (#464): one fixed sentence, no folder named
				note := cliShareNote(agentType, binaryPath)
				if prev, _ := result["install_note"].(string); prev != "" {
					note = prev + " " + note
				}
				result["install_note"] = note
			}
			if dir, bad := agent.UntrustedMountDir(binaryPath); bad { // the CLI-paths row says why, before a launch (#340)
				delete(result, "install_command") // the CLI is installed; npm would not fix a folder Windows will not open
				delete(result, "install_url")
				um := &agent.CLIUntrustedMountError{AgentType: agentType, Binary: binaryPath, Dir: dir}
				result["install_note"] = um.Error()
				if cloud.Tunneled(r) {
					result["install_note"] = um.HubText() // no folder of this computer through Coral Hub
				}
			}
			if trackable {
				tracking.TrackPrerequisite(tool, tracking.PrereqMissing, source)
			}
			writeJSON(w, http.StatusOK, hubCLIReply(r, result))
			return
		}
	}

	// Try to get version. A failed or timed-out probe is reported separately
	// from "found": the binary exists, but running it did not work.
	version, probe := probeCLIVersion(r.Context(), resolvedPath)
	if probe == probeOK && !cliOutputRecognised(agentType, version) {
		if trackable {
			tracking.TrackPrerequisite(tool, tracking.PrereqMissing, source)
		}
		writeJSON(w, http.StatusOK, hubCLIReply(r, map[string]any{
			"found":      false,
			"status":     tracking.PrereqMissing,
			"binary":     resolvedPath,
			"agent_type": agentType,
			"configured": fromSetting,
			"setting":    agent.CLIPathSettingKey(agentType),
			"message":    notThatCLIMessage(agentType),
		}))
		return
	}
	status := tracking.PrereqAvailable
	switch probe {
	case probeFailed:
		status = tracking.PrereqProbeFailed
	case probeTimeout:
		status = tracking.PrereqTimeout
	}
	if trackable && probe != probeCanceled {
		tracking.TrackPrerequisite(tool, status, source)
	}

	reply := map[string]any{
		"found":      true,
		"status":     status,
		"probe":      probe,
		"path":       resolvedPath,
		"version":    version,
		"agent_type": agentType,
	}
	// An npm-installed CLI that needs node with none to run it on: say so, instead of leaving "the probe failed" to be guessed (#5899).
	if _, nerr := agent.NodeDirFor(resolvedPath, os.Environ()); nerr != nil {
		reply["node_error"] = nerr.Error()
	}
	// A CLI that runs may still be signed out (#6048). Asked for with signin=1 (the first-run card's Check again), for the CLIs that can be asked (Claude and Codex), and fresh: a
	// person who has just signed in must not be told the answer of five minutes ago. signed_in is left out when the CLI could not be asked or did not answer in time (signin_timeout):
	// "not signed in" is only ever said when the CLI said so.
	if r.URL.Query().Get("signin") == "1" && probe == probeOK && agentsignin.Supports(agentType) {
		if signedIn, timedOut, known := askSignIn(r.Context(), agentType, resolvedPath); timedOut {
			reply["signin_timeout"] = true
		} else if known {
			reply["signed_in"] = signedIn
		}
		if agentType == at.Opencode && reply["signed_in"] == false { // opencode signs in per agent-server folder: the one command that signs in there
			if cloud.Tunneled(r) {
				reply["signin_note"] = "Sign in on the computer Coral runs on." // the command holds this computer's folders and user name: it is not sent through Coral Hub
			} else {
				reply["signin_command"] = agent.OpencodeLoginCommand(resolvedPath, opencode.XDGVars(filepath.Join(h.cfg.CoralDir(), "opencode")))
			}
		}
		if p := piSigninProvider(agentType); p != "" { // Pi signs in per provider: the answer is for the one it starts on (#11293)
			reply["provider"] = p
		}
	}
	writeJSON(w, http.StatusOK, hubCLIReply(r, reply))
}

// piSigninProvider is the provider a Pi sign-in answer is about ("" for any other CLI, or a Pi with none set).
func piSigninProvider(agentType string) string {
	if agentType != at.Pi {
		return ""
	}
	return agentsignin.PiProvider()
}

// signInAskedAt is when the CLI's status command was last run for a request, per agent type, under signInAskMu: the route runs a process, so it is not a way to start one in a loop (#6048).
// The gap is per agent type, not per caller: a Coral Hub caller's request inside the gap can make the local person's Check again read an answer up to signInAskGap old.
var (
	signInAskMu   sync.Mutex
	signInAskedAt = map[string]time.Time{}
	signInAskNow  = time.Now // read/replaced under signInAskMu; tests control the burst window
)

const signInAskGap = 3 * time.Second

// claimSignInAsk reports whether this request may run agentType's status command: true for the first request in a gap, false for every other one in it, concurrent or after, atomically.
func claimSignInAsk(agentType string) bool {
	signInAskMu.Lock()
	defer signInAskMu.Unlock()
	now := signInAskNow()
	if last, ok := signInAskedAt[agentType]; ok && now.Sub(last) < signInAskGap {
		return false
	}
	signInAskedAt[agentType] = now
	return true
}

// askSignIn runs agentType's own non-interactive status command now (a fixed argument list, in agentsignin, with its own deadline) and says what it found: signedIn when known, timedOut when it was slow.
// At most one run per agent type per signInAskGap: a request that does not win the claim gets the newest answer already recorded (known false when there is none yet).
func askSignIn(ctx context.Context, agentType, bin string) (signedIn, timedOut, known bool) {
	if !claimSignInAsk(agentType) {
		if st, ok := agentsignin.Snapshot(agentType); ok {
			return st.SignedIn, false, true
		}
		return false, false, false
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	err := agentsignin.RequireFresh(ctx, agentType, bin)
	var nsi *agentsignin.NotSignedInError
	switch {
	case errors.As(err, &nsi) && nsi.TimedOut:
		return false, true, false
	case errors.As(err, &nsi):
		return false, false, true
	}
	if st, ok := agentsignin.Snapshot(agentType); ok {
		return st.SignedIn, false, true
	}
	return false, false, false
}

// hubCLIReply shapes a prerequisite-check answer for the caller (#4579). Through Coral Hub nothing in it names this computer's
// account: the resolved path is left out (the Hub needs found, status and probe), a configured path that cannot be run is shown as the
// CLI's own name (the message already says "the CLI path set in Settings"), and the version is only the version number, not the
// CLI's whole first line, which a wrapper script can fill with anything. A local caller's answer is unchanged.
func hubCLIReply(r *http.Request, m map[string]any) map[string]any {
	if !cloud.Tunneled(r) {
		return m
	}
	delete(m, "path")
	if key, ok := m["setting"].(string); ok { // the message names the path; through the Hub it names the setting only
		m["message"] = fmt.Sprintf("the CLI path set in Settings > Providers (%s) can't be run; Coral does not run another program in its place: fix it or clear it to use the one on PATH", key)
	}
	if info := agent.GetCLIInfo(r.URL.Query().Get("type")); info != nil {
		if _, ok := m["binary"]; ok {
			m["binary"] = info.Binary
		}
	} else {
		delete(m, "binary")
	}
	if v, ok := m["version"].(string); ok {
		m["version"] = agent.VersionNumber(v)
	}
	if _, ok := m["node_error"]; ok { // the message names this computer's path and folders: through the Hub only the fact
		m["node_error"] = "node not found: this CLI is a node script and needs node, but none that is safe to use is on PATH or beside it"
	}
	return m
}

// cliShareNote is the check's sentence for a share that did not answer (#464), naming the CLI by its own fixed name (claude, codex); only a check of a path
// with no known type falls back to that path's file name, which the person typed.
func cliShareNote(agentType, binaryPath string) string {
	name := filepath.Base(binaryPath)
	if info := agent.GetCLIInfo(agentType); info != nil && info.Binary != "" {
		name = info.Binary
	}
	return agent.ShareNotAnsweredNote(name)
}

// Seams for the CLI and tmux prerequisite checks; tests replace them so no real
// executable or user directory is consulted.
var (
	cliLookPath   = exec.LookPath
	cliCommonPath = agent.FindCLIInCommonPaths
	// cliThroughUntrustedMount is agent.CLIThroughUntrustedMount (a variable so a test stands in for Windows).
	cliThroughUntrustedMount = agent.CLIThroughUntrustedMount
	// cliRealPath is agent.RealCLIPath, for a configured path (a variable so a test stands in for Windows).
	cliRealPath = agent.RealCLIPath
	// cliRefreshSavedPath re-reads the Path the system keeps for the person (Windows: the registry), on a person's Check again only.
	cliRefreshSavedPath = agent.RefreshSavedPath
	// cliShareSkipped: a common place on a network share did not answer in time for this CLI (#464).
	cliShareSkipped = agent.ShareSkipped
	cliProbeTimeout = 3 * time.Second
	tmuxProbe       = tmux.IsAvailable
)

// Version probe results.
const (
	probeOK       = "ok"
	probeFailed   = "failed"
	probeTimeout  = "timeout"
	probeCanceled = "canceled" // the caller went away; not an observation
)

// prerequisiteTool maps an agent type to the tool name analytics may report.
func prerequisiteTool(agentType string) string {
	switch agentType {
	case "claude":
		return tracking.ToolClaude
	case "codex":
		return tracking.ToolCodex
	case "pi":
		return tracking.ToolPi
	}
	return ""
}

// probeCLIVersion runs "<binary> --version" under a bounded timeout. It returns
// the first line of output and a classification; raw errors are never returned.
const maxCLIVersionBytes = 8 * 1024

type cliVersionOutput struct{ strings.Builder }

func (b *cliVersionOutput) Write(p []byte) (int, error) {
	n := len(p)
	remaining := maxCLIVersionBytes - b.Len()
	if remaining > 0 {
		if len(p) > remaining {
			p = p[:remaining]
		}
		_, _ = b.Builder.Write(p)
	}
	// Drain excess output without allocating or breaking the child's pipe.
	return n, nil
}

func probeCLIVersion(parent context.Context, path string) (version, probe string) {
	ctx, cancel := context.WithTimeout(parent, cliProbeTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "--version")
	cmd.Env = agent.CLIEnv(agentenv.Filter(os.Environ()), path) // the server's own CORAL_* settings never reach a CLI; an npm-installed one runs with its own node (#5899)
	// A wrapper script can leave a child holding the output pipe after it is
	// killed; do not wait on it past this.
	cmd.WaitDelay = 200 * time.Millisecond
	var out cliVersionOutput
	cmd.Stdout = &out
	executil.NoCwdSearch(cmd) // Windows: a claude.cmd shim looks for node in the current folder first, so a repository's node.exe would run
	executil.HideWindow(cmd)  // Windows: a console program started by a Coral with no console of its own would open a visible window (#211); its output still comes through the pipes
	err := cmd.Run()
	if err == nil {
		version = strings.TrimSpace(out.String())
		// Take first line only
		if idx := strings.IndexByte(version, '\n'); idx > 0 {
			version = version[:idx]
		}
		return version, probeOK
	}
	switch {
	case parent.Err() != nil:
		return "", probeCanceled
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return "", probeTimeout
	}
	return "", probeFailed
}

// configuredCLIRunnable reports why a configured CLI path can't be run, as FindCLI does for launch (#115).
func configuredCLIRunnable(p, agentType string) error {
	resolved, err := cliLookPath(p)
	if err != nil {
		return err
	}
	if err := agent.CheckRunnable(resolved); err != nil {
		return err
	}
	return agent.CheckNotRealGemini(agentType, resolved) // the gemini type runs agy (#5901)
}

// cliRefusedNote is the note of a CLI that was found and not used: where it is, why a launch refuses it, and what to do. The page's launch dialog reads it back (static/cli_refused_words.js).
func cliRefusedNote(tildePath, reason, settingKey string) string {
	return fmt.Sprintf("Found but not used: %s is %s, so a launch refuses it. Install it somewhere else, or set its path in Settings > Providers (the setting %s).", tildePath, reason, settingKey)
}

// cliRefusedNoteTunneled is the same note through the Coral Hub, with no agent and no folder named (Security's SHOULD).
func cliRefusedNoteTunneled(settingKey string) string {
	return fmt.Sprintf("Found but not used: it is in a folder a launch refuses (an agent's working folder, a temporary folder or Coral's data folder). Install it somewhere else, or set its path in Settings > Providers (the setting %s).", settingKey)
}

// cliWhat is the plain name a person knows agentType's CLI by, for the two types whose --version output is checked ("" for the others).
func cliWhat(agentType string) string {
	switch agentType {
	case at.Claude:
		return "Claude Code"
	case at.Codex:
		return "Codex"
	}
	return ""
}

// cliOutputRecognised says whether the first line a Claude or Codex path printed for --version looks like that CLI: it carries a version number ("2.1.300 (Claude Code)", "codex-cli 0.155.1"),
// or it is the line of Coral's own test double, which has no version on purpose. Any other file that runs and exits 0 (/bin/echo prints "--version", a script that prints nothing) is not the CLI,
// and calling it "found" turned the card green and then left a launch waiting in the terminal (#24752). Other agent types are not checked: their output formats are not pinned here.
func cliOutputRecognised(agentType, firstLine string) bool {
	if cliWhat(agentType) == "" {
		return true
	}
	return agent.VersionNumber(firstLine) != "" || strings.HasPrefix(firstLine, "mock-agent")
}

// notThatCLIMessage is the plain sentence for a path that runs and is not the CLI it was set for: what it is not, and the fix. It names no path and prints none of what the file said.
func notThatCLIMessage(agentType string) string {
	what := cliWhat(agentType)
	return fmt.Sprintf("This is not %s: asked for its version, the program did not answer with one. Set the CLI path in Settings > Providers to the %s program, or clear it to use the one on PATH.", what, agentType)
}
