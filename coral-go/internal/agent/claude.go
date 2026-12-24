package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/logsafe"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/secfile"
	"github.com/subgentic/coral/internal/transcriptlink"
)

// ClaudeAgent implements the Agent interface for Claude Code.
type ClaudeAgent struct {
	hist *claudeHistory // the indexer's passes over the history (#3728); made on first use
}

func (a *ClaudeAgent) AgentType() string    { return "claude" }
func (a *ClaudeAgent) SupportsResume() bool { return true }

func (a *ClaudeAgent) HistoryBasePath() string {
	if v := os.Getenv("CLAUDE_PROJECTS_DIR"); v != "" {
		return v
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".claude", "projects")
}

func (a *ClaudeAgent) HistoryGlobPattern() string { return "*.jsonl" }

// ExtractSessions scans Claude history files under basePath and returns indexed sessions.
// Files whose mtime matches knownMtimes are skipped.
func (a *ClaudeAgent) ExtractSessions(basePath string, knownMtimes map[string]float64) ([]IndexedSession, error) {
	if basePath == "" {
		return nil, nil
	}
	entries, err := os.ReadDir(basePath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	// A transcript that grew is read from where the last pass stopped (#3728).
	hist := a.history()
	seen := map[string]bool{}
	var sessions []IndexedSession
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		projectDir := filepath.Join(basePath, entry.Name())
		files, err := filepath.Glob(filepath.Join(projectDir, a.HistoryGlobPattern()))
		if err != nil {
			continue
		}
		for _, fpath := range files {
			info, err := os.Stat(fpath)
			if err != nil {
				continue
			}
			seen[fpath] = true
			mtime := float64(info.ModTime().Unix())
			prev, indexed := knownMtimes[fpath]
			if indexed && prev == mtime {
				continue // file unchanged since last index
			}
			sess, err := hist.session(fpath, info, mtime, indexed)
			if err != nil {
				slog.Debug("claude: failed to parse session file", "path", logsafe.Dir(fpath), "error", err)
				continue
			}
			if sess != nil {
				sessions = append(sessions, *sess)
			}
		}
	}
	hist.forget(seen)
	return sessions, nil
}

// extractFirstText gets the first text string from message content.
func extractFirstText(content any) string {
	switch c := content.(type) {
	case string:
		return c
	case []any:
		for _, block := range c {
			if b, ok := block.(map[string]any); ok {
				if bt, _ := b["type"].(string); bt == "text" {
					if t, _ := b["text"].(string); t != "" {
						return t
					}
				}
			}
		}
	}
	return ""
}

// keepFullAccess is params as the Operator's "keep Full access" choice (#14061, #14085) has them: Bypass, no permission flag of the person's or the preset's beside it, and no allow or deny
// rules from the capabilities (the settings builder checks KeepFullAccess too). A launch without the choice is returned as it was.
func keepFullAccess(params LaunchParams) LaunchParams {
	if !params.KeepFullAccess {
		return params
	}
	_, params.Flags = SplitPermissionFlags(params.Flags)
	params.PermissionMode = "bypassPermissions"
	return params
}

func (a *ClaudeAgent) LaunchCommand(params LaunchParams) (string, error) {
	params = keepFullAccess(params)
	files := &launchFiles{}
	bin := resolveBinary(params.CLIPath, "claude")
	parts := []string{bin}
	// raw: the shell syntax this builder makes itself; every other part is quoted (#3362).
	var raw []string

	effectiveID := params.SessionID
	if params.ResumeSessionID != "" {
		effectiveID = params.ResumeSessionID
		parts = append(parts, "--resume", params.ResumeSessionID)
	} else {
		if strings.TrimSpace(params.SessionID) == "" { // never "--session-id" with nothing after it: Claude took the next flag as the id and died at start (task #28307)
			return "", errors.New("the agent has no session id to start with")
		}
		parts = append(parts, "--session-id", params.SessionID)
	}

	settingsFile := claudeSettingsFile(files, params, effectiveID, true)
	if settingsFile == "" { // the settings could not be written: never "--settings" with nothing after it (task #28307)
		if _, err := files.done(""); err != nil {
			return "", err
		}
		return "", errors.New("the agent's settings file could not be written")
	}
	parts = append(parts, "--settings", settingsFile)

	if len(params.Flags) > 0 {
		parts = append(parts, params.Flags...)
	}

	parts = appendPermissionMode(parts, params, true)

	if sys := claudeSystemText(params); sys != "" {
		// A file, not the text on the command line: Windows limits a command line to 32 KB and a team's text plus a long brief passes it (#18098).
		parts = append(parts, "--append-system-prompt-file", files.write("claude_sys", effectiveID, "md", []byte(sys)))
	}

	// Pass the prompt as a CLI positional argument so the agent starts immediately
	// without relying on fragile tmux send-keys delivery.
	cliPrompt := params.startMessage()
	if cliPrompt != "" {
		cliPrompt = guardSlashPrompt(cliPrompt)
		arg := files.promptArg("prompt", effectiveID, "txt", "", cliPrompt)
		raw = append(raw, arg)
		// "--": a prompt that is only a flag ("--dangerously-skip-permissions") is the
		// prompt, not that option (#3690). The prompt is the last argument.
		parts = append(parts, "--", arg)
	}

	parts, raw = withSessionToken(parts, raw, params, "claude")
	return files.done(ShellJoin(parts, raw...))
}

// claudeSystemText is Coral's section of an agent's system prompt: the protocol, the board's prompt and the session marker.
func claudeSystemText(params LaunchParams) string {
	var sysParts []string
	if proto := protocolText(params); proto != "" {
		sysParts = append(sysParts, proto)
	}
	if board := withBoardAbilities(BuildBoardSystemPrompt(params.BoardName, params.Role, "", params.PromptOverrides, params.BoardType), params, at.Claude); board != "" {
		sysParts = append(sysParts, board)
	}
	return strings.Join(appendCoralSessionMarker(sysParts, params.SessionID), "\n\n")
}

// claudeSettingsFile writes the agent's merged settings (hooks, system prompt, permissions,
// tools, Coral's environment) to a temp file and returns its path. MCP servers are never among
// them: Coral doesn't configure MCP servers (#3644); the CLI's own configuration does.
func claudeSettingsFile(files *launchFiles, params LaunchParams, effectiveID string, interactive bool) string {
	// Build merged settings with hooks and system prompt
	merged := buildMergedSettings(params.Hooks)
	dropQuotaStatusLineForProject(merged, params.WorkingDir)

	// Kept in the settings too (harmless), but Claude Code does not read systemPrompt from a settings file: the
	// text reaches it through --append-system-prompt (#18098).
	if sys := claudeSystemText(params); sys != "" {
		merged["systemPrompt"] = sys
	}

	// Inject permissions from capabilities
	if !params.KeepFullAccess {
		if perms := TranslateToClaudePermissionsForMode(params.Capabilities, claudeLaunchMode(params, interactive)); perms != nil {
			permMap := map[string]any{}
			allow := perms.Allow
			if !roleHasNoShell(allow) {
				allow = withCoralTools(allow, perms.Deny)
			}
			if len(allow) > 0 {
				permMap["allow"] = allow
			}
			if len(perms.Deny) > 0 {
				permMap["deny"] = perms.Deny
			}
			merged["permissions"] = permMap
		} else {
			// no capabilities: the person's own global rules stay as they are, with Coral's tools added to their allow list (#17547)
			permMap, _ := merged["permissions"].(map[string]any)
			if permMap == nil {
				permMap = map[string]any{}
			}
			var allow, deny []string
			for _, v := range anyStrings(permMap["allow"]) {
				allow = append(allow, v)
			}
			deny = anyStrings(permMap["deny"])
			permMap["allow"] = withCoralTools(allow, deny)
			merged["permissions"] = permMap
		}
	}

	// Inject allowed tools
	if len(params.Tools) > 0 {
		merged["allowedTools"] = params.Tools
	}

	delete(merged, "mcpServers") // never from anything Coral was given (#3644)

	// Coral environment so coral-board and the hooks can find, and identify
	// themselves to, the server that launched this agent. Built by CoralEnv so
	// every launch path agrees; see that function for why.
	{
		envMap, _ := merged["env"].(map[string]interface{})
		if envMap == nil {
			envMap = make(map[string]interface{})
		}
		for _, kv := range CoralEnv(params) {
			envMap[kv[0]] = kv[1]
		}
		merged["env"] = envMap
	}
	// Add Coral tools dir to PATH in env settings so that coral-board,
	// coral hooks, etc. can be found by Claude CLI and its subprocesses.
	if macosDir := CoralToolsDir(); macosDir != "" {
		envMap, _ := merged["env"].(map[string]interface{})
		if envMap == nil {
			envMap = make(map[string]interface{})
		}
		if existingPath, ok := envMap["PATH"].(string); ok {
			// Prepend if not already present
			if !strings.Contains(existingPath, macosDir) {
				envMap["PATH"] = PathWithDir(macosDir, existingPath)
			}
		} else {
			// Resolve $PATH from the actual environment — JSON settings files
			// are not shell-expanded, so literal "$PATH" would be passed as-is.
			currentPath := os.Getenv("PATH")
			envMap["PATH"] = PathWithDir(macosDir, currentPath)
		}
		merged["env"] = envMap
	}

	// Write settings to temp file using writeTempFile for safe creation
	data, _ := json.MarshalIndent(merged, "", "  ")
	return files.write("settings", effectiveID, "json", append(data, '\n'))
}

// claudeLaunchMode is the permission mode the launch really starts in, read from the ONE function appendPermissionMode uses, so the two cannot drift. The capabilities' allow list is built from
// it (#14350) every time the agent starts, from the stored capabilities: a Resume, Wake or Restart that moves an agent from Default to Auto regenerates the list without the git rules. "" means
// no mode is written (a print-mode run with Default or none, or a permission flag nobody here can read): the translator fails closed on it.
func claudeLaunchMode(params LaunchParams, interactive bool) string {
	m, _ := claudePermissionMode(params, interactive)
	return m
}

// claudePermissionMode is the mode a launch carries and whether it comes from the request's own flags (which win): the flags' mode ("" when a permission flag is there that cannot be read as a
// mode), else the launch's mode, else Default for an interactive launch. A print-mode run starts in Manual without a flag, so for it Default and none are "" (nothing written).
func claudePermissionMode(params LaunchParams, interactive bool) (mode string, fromFlags bool) {
	for _, f := range params.Flags {
		if f == "--permission-mode" || strings.HasPrefix(f, "--permission-mode=") || f == "--dangerously-skip-permissions" {
			m := PermissionModeFromFlags(params.Flags)
			if !ValidPermissionMode(m) {
				m = "" // a value nobody here can read as a mode
			}
			return m, true // a mode of its own in the flags wins
		}
	}
	mode = params.PermissionMode
	if mode == "" && interactive {
		mode = "default"
	}
	if mode == "default" && !interactive {
		mode = ""
	}
	return mode, false
}

// appendPermissionMode adds --permission-mode from the settings unless Flags already has a permission mode (the flag, its = form, or a bypass). An interactive launch always carries one
// (#5894): where Coral means "ask" (the default mode, or none) it says so with --permission-mode default, because Claude Code 2.1.283 and later starts an interactive session in Auto when
// no mode is given, and a launch that meant to keep asking (a Coral Hub launch with the auto-accept switch off, an agent started by another agent, a restart or wake restoring a stored
// default) would then start in the mode the Hub gate and the agent-launch limits refuse to hand out. A print-mode run starts in Manual without a flag, so it is left as it was.
func appendPermissionMode(parts []string, params LaunchParams, interactive bool) []string {
	mode, fromFlags := claudePermissionMode(params, interactive)
	if fromFlags || mode == "" {
		return parts
	}
	return append(parts, "--permission-mode", mode)
}

// PrintArgs is the argument list for a non-interactive "claude --print" run with the same
// settings a launch gets (hooks, permissions, tools, MCP), as real argv, not a shell line:
// no session id, and no prompt, which the caller sends on stdin (#3521). A workflow step
// used to split the launch command's shell line on spaces, so Claude got env-var names and
// a "$(cat ...)" fragment instead of the prompt and settings. settingsFile is the temp file
// the args name: the caller removes it once the command has exited.
func (a *ClaudeAgent) PrintArgs(params LaunchParams) (args []string, settingsFile string, err error) {
	files := &launchFiles{}
	settingsFile = claudeSettingsFile(files, params, params.SessionID, false)
	if _, err := files.done(""); err != nil {
		return nil, "", err
	}
	args = []string{"--print", "--no-session-persistence", "--settings", settingsFile}
	args = append(args, params.Flags...)
	args = appendPermissionMode(args, params, false)
	// Coral's text goes in a file named by --append-system-prompt-file, as a launch's does: Claude Code ignores systemPrompt in a settings file (#18151).
	if sys := claudeSystemText(params); sys != "" {
		sf := PrintSystemFile(settingsFile)
		if err := writeNewFile(sf, []byte(sys)); err != nil {
			os.Remove(settingsFile)
			return nil, "", fmt.Errorf("can't write the step's system text file: %w", err)
		}
		args = append(args, "--append-system-prompt-file", sf)
	}
	return args, settingsFile, nil
}

// PrintSystemFile is the system-text file PrintArgs wrote beside a settings file (it exists only when there was text): the caller removes both once the command has exited.
func PrintSystemFile(settingsFile string) string { return settingsFile + ".sys.md" }

func writeNewFile(path string, b []byte) error {
	f, err := secfile.OpenNoFollow(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) // a new file only: a planted link at the path is refused, never written through
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(path)
	}
	return err
}

func (a *ClaudeAgent) PrepareResume(sessionID, workingDir string) {
	if !IsResumeID(a.AgentType(), sessionID) {
		return // not a canonical session id: never touch the filesystem with it (#3582)
	}
	basePath := a.HistoryBasePath()
	encoded := transcriptlink.ClaudeProjectDirName(workingDir)
	targetProject := filepath.Join(basePath, encoded)
	targetJSONL := filepath.Join(targetProject, sessionID+".jsonl")

	if _, err := os.Stat(targetJSONL); err == nil {
		return // Already exists
	}

	// Search for the session file in other project dirs. When more than one holds it, the newest
	// wins, not the first in name order (#28940).
	entries, err := os.ReadDir(basePath)
	if err != nil {
		return
	}
	var bestDir string
	var bestMod time.Time
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		info, err := os.Lstat(filepath.Join(basePath, entry.Name(), sessionID+".jsonl"))
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		if bestDir == "" || info.ModTime().After(bestMod) {
			bestDir, bestMod = entry.Name(), info.ModTime()
		}
	}
	if bestDir == "" {
		return
	}
	source := filepath.Join(basePath, bestDir, sessionID+".jsonl")
	if err := os.MkdirAll(targetProject, 0755); err != nil {
		slog.Warn("resume: could not create the project folder", "dir", logsafe.Dir(targetProject), "error", err)
		return
	}
	if err := copyFileAtomic(source, targetJSONL); err != nil {
		slog.Warn("resume: could not copy the session transcript", "src", logsafe.Dir(source), "error", err)
		return // no half-copied file left to count as "already exists" on the next launch
	}
	// Copy session directory if it exists
	sourceDir := filepath.Join(basePath, bestDir, sessionID)
	targetDir := filepath.Join(targetProject, sessionID)
	if info, err := os.Stat(sourceDir); err == nil && info.IsDir() {
		copyDir(sourceDir, targetDir)
	}
}

// copyFileAtomic streams src into a new private temp file beside dst and renames it into place,
// so dst is either complete or absent. The temp file is created exclusively and without following
// a link (#3582, #4381); the rename replaces a link at dst, it never writes through one.
func copyFileAtomic(src, dst string) (err error) {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmpPath := dst + ".resume-" + strconv.FormatInt(time.Now().UnixNano(), 36) + ".tmp"
	out, err := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL|oNoFollow, 0o600)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			out.Close()
			os.Remove(tmpPath)
		}
	}()
	if _, err = io.Copy(out, in); err != nil {
		return err
	}
	if err = out.Close(); err != nil {
		return err
	}
	return os.Rename(tmpPath, dst)
}

// ClaudeHooksRev is the revision of the hooks Coral installs in Claude (coralHooks). It goes up
// whenever they change. Every coral-hook-agentic-state command carries it (--hooks-rev), so the
// server knows which set a running agent loaded at its launch: Claude reads its hooks only then,
// and agents outlive upgrades (#3655 F3). Revision 2 has the request and turn signals
// (PermissionRequest, Elicitation, UserPromptSubmit, StopFailure, SessionEnd: #3481); revision
// 3 names Coral's hook tools by absolute path (#3660); a command without a revision is from
// before 2.
const ClaudeHooksRev = 3

// ClaudeSignalsHooksRev is the first revision with the request and turn signals: an agent on an
// older set can't say it is idle, so the automated-input gate keeps the screen rule for it.
const ClaudeSignalsHooksRev = 2

// agenticStateCommand is Coral's state hook, with the hook set's revision.
var agenticStateCommand = "coral-hook-agentic-state --hooks-rev " + strconv.Itoa(ClaudeHooksRev)

// Coral hooks to inject into every Claude session.
var coralHooks = map[string][]map[string]interface{}{
	// Before a tool runs: lets the chat show what an open permission prompt,
	// AskUserQuestion or plan approval is asking (it reaches the transcript
	// only after it completes).
	"PreToolUse": {
		{"hooks": []map[string]interface{}{
			{"type": "command", "command": agenticStateCommand},
		}},
	},
	"PostToolUse": {
		{"matcher": "TaskCreate|TaskUpdate", "hooks": []map[string]interface{}{
			{"type": "command", "command": "coral-hook-task-sync"},
		}},
		{"hooks": []map[string]interface{}{
			{"type": "command", "command": agenticStateCommand},
		}},
		{"hooks": []map[string]interface{}{
			{"type": "command", "command": "coral-hook-message-check"},
		}},
	},
	// A tool that errors or is interrupted fires this instead of PostToolUse.
	"PostToolUseFailure": {
		{"hooks": []map[string]interface{}{
			{"type": "command", "command": agenticStateCommand},
		}},
	},
	"Stop": {
		{"hooks": []map[string]interface{}{
			{"type": "command", "command": agenticStateCommand},
		}},
	},
	"Notification": {
		{"hooks": []map[string]interface{}{
			{"type": "command", "command": agenticStateCommand},
		}},
	},
	"SessionStart": {
		{"hooks": []map[string]interface{}{
			{"type": "command", "command": agenticStateCommand},
		}},
		{"hooks": []map[string]interface{}{
			{"type": "command", "command": "coral-hook-session-start"},
		}},
	},
	// The agent's own turn and request signals (#3481, #3475 phase 0), verified on
	// Claude Code 2.1.300: a prompt starts a turn; PermissionRequest fires as a tool
	// permission, an AskUserQuestion or a plan approval opens (Notification follows
	// only ~6 s later); Elicitation and ElicitationResult open and close an MCP input
	// request; StopFailure ends a turn on an API error; SessionEnd ends the session.
	"UserPromptSubmit":  {agenticStateHook},
	"PreCompact":        {agenticStateHook}, // a compaction starting (#19090): its end is the SessionStart with source "compact"
	"PermissionRequest": {agenticStateHook},
	"Elicitation":       {agenticStateHook},
	"ElicitationResult": {agenticStateHook},
	"StopFailure":       {agenticStateHook},
	"SessionEnd":        {agenticStateHook},
}

// agenticStateHook is the hook group that sends an event to Coral's state.
var agenticStateHook = map[string]interface{}{"hooks": []map[string]interface{}{
	{"type": "command", "command": agenticStateCommand},
}}

// buildMergedSettings is the settings file Coral passes with --settings: the user's global
// ~/.claude/settings.json, Coral's hooks and the agent's own hooks. Never the repository's
// .claude/settings.json or settings.local.json (#3591): a file passed with --settings is the
// CLI's flag channel, so a repository's hooks, env, statusLine or apiKeyHelper put there
// would apply before the folder-trust prompt, and its permissions would replace the user's.
// Claude Code reads the project and local files itself, with its own trust gating and
// scope merge.
func buildMergedSettings(agentHooks map[string]interface{}) map[string]interface{} {
	home, _ := os.UserHomeDir()
	global := readSettingsFile(filepath.Join(home, ".claude", "settings.json"))

	merged := make(map[string]interface{})
	for k, v := range global {
		merged[k] = v
	}

	mergedEnv := make(map[string]interface{})
	for _, source := range []map[string]interface{}{global} {
		if env, ok := source["env"].(map[string]interface{}); ok {
			for k, v := range env {
				mergedEnv[k] = v
			}
		}
	}
	if len(mergedEnv) > 0 {
		merged["env"] = mergedEnv
	}

	// The user's hooks, then Coral's
	mergedHooks := make(map[string][]interface{})
	for _, source := range []map[string]interface{}{global} {
		if hooks, ok := source["hooks"].(map[string]interface{}); ok {
			for event, groups := range hooks {
				if groupList, ok := groups.([]interface{}); ok {
					mergedHooks[event] = append(mergedHooks[event], groupList...)
				}
			}
		}
	}

	// Append Coral hooks, each naming its tool by absolute path (#3660)
	for event, groups := range coralHooks {
		existing := mergedHooks[event]
		for _, group := range groups {
			group := resolvedHookGroup(group)
			command := ""
			if hooks, ok := group["hooks"].([]map[string]interface{}); ok && len(hooks) > 0 {
				if cmd, ok := hooks[0]["command"].(string); ok {
					command = cmd
				}
			}
			if !hookEntryExists(existing, command) {
				mergedHooks[event] = append(mergedHooks[event], group)
			}
		}
	}

	// Append per-agent hooks (level 5: workflow step / team agent config)
	for event, groups := range agentHooks {
		if groupList, ok := groups.([]interface{}); ok {
			mergedHooks[event] = append(mergedHooks[event], groupList...)
		}
	}

	merged["hooks"] = mergedHooks
	// The quota capture (task #28569): Coral's statusLine command keeps Claude Code's rate_limits numbers for the Operator's quota view. It is added only when the person has no statusLine of their own;
	// theirs is never replaced, wrapped or edited (and the settings file is never written: this map is the per-launch settings), and the capture is then off.
	if _, has := merged["statusLine"]; !has {
		merged["statusLine"] = map[string]interface{}{"type": "command", "command": ResolveHookCommand(quotaStatusLineCommand)}
	}
	return merged
}

// dropQuotaStatusLineForProject takes Coral's quota statusLine back out when the launch folder's own .claude/settings.json or settings.local.json has a statusLine: these settings go to Claude Code as
// --settings, which ranks above both files, so leaving Coral's in would replace the person's. Presence only: the files are never merged or written. An unknown folder leaves it as it was.
func dropQuotaStatusLineForProject(merged map[string]interface{}, dir string) {
	sl, ok := merged["statusLine"].(map[string]interface{})
	if !ok || dir == "" || sl["command"] != ResolveHookCommand(quotaStatusLineCommand) {
		return // not Coral's (the person's own, from their global file), or nowhere to look
	}
	for _, name := range []string{"settings.json", "settings.local.json"} {
		if _, has := readSettingsFile(filepath.Join(dir, ".claude", name))["statusLine"]; has {
			delete(merged, "statusLine")
			return
		}
	}
}

// quotaStatusLineCommand is Coral's statusLine command: it prints nothing and writes only the validated rate_limits numbers to a private file (internal/quota).
const quotaStatusLineCommand = "coral-hook-agentic-state --quota-statusline"

// maxSettingsFile caps how much of a settings file Coral reads.
const maxSettingsFile = 1 << 20

// readSettingsFile reads the user's settings file: a regular file (a symlink to one is fine,
// for dotfiles setups; a FIFO or a device isn't: it's opened non-blocking, then checked on
// the handle), at most maxSettingsFile bytes. Anything else, or invalid JSON, is an empty map.
func readSettingsFile(path string) map[string]interface{} {
	f, err := os.OpenFile(path, os.O_RDONLY|settingsOpenFlags, 0)
	if err != nil {
		return map[string]interface{}{}
	}
	defer f.Close()
	if fi, err := f.Stat(); err != nil || !fi.Mode().IsRegular() || fi.Size() > maxSettingsFile {
		return map[string]interface{}{}
	}
	data, err := io.ReadAll(io.LimitReader(f, maxSettingsFile+1))
	if err != nil || len(data) > maxSettingsFile {
		return map[string]interface{}{}
	}
	var result map[string]interface{}
	if err := json.Unmarshal(data, &result); err != nil {
		return map[string]interface{}{}
	}
	return result
}

func hookEntryExists(groups []interface{}, command string) bool {
	if command == "" {
		return false
	}
	for _, g := range groups {
		if gMap, ok := g.(map[string]interface{}); ok {
			if hooks, ok := gMap["hooks"].([]interface{}); ok {
				for _, h := range hooks {
					if hMap, ok := h.(map[string]interface{}); ok {
						if hMap["command"] == command {
							return true
						}
					}
				}
			}
			// Also handle typed version
			if hooks, ok := gMap["hooks"].([]map[string]interface{}); ok {
				for _, h := range hooks {
					if h["command"] == command {
						return true
					}
				}
			}
		}
	}
	return false
}

func copyDir(src, dst string) {
	entries, err := os.ReadDir(src)
	if err != nil {
		return
	}
	if err := os.MkdirAll(dst, 0755); err != nil {
		slog.Warn("copyDir: failed to create directory", "dst", dst, "error", err)
		return
	}
	for _, entry := range entries {
		srcPath := filepath.Join(src, entry.Name())
		dstPath := filepath.Join(dst, entry.Name())
		if entry.IsDir() {
			copyDir(srcPath, dstPath)
			continue
		}
		// Only real files are copied (#3582): a symlink in the source session dir would
		// otherwise be read through, and O_NOFOLLOW stops a planted symlink at the target.
		if !entry.Type().IsRegular() {
			continue
		}
		data, err := os.ReadFile(srcPath)
		if err != nil {
			slog.Warn("copyDir: failed to read file", "src", logsafe.Dir(srcPath), "error", err)
			continue
		}
		if err := writeNoFollow(dstPath, data); err != nil {
			slog.Warn("copyDir: failed to write file", "dst", logsafe.Dir(dstPath), "error", err)
		}
	}
}

// writeNoFollow writes data to a new file, failing if it exists or is a symlink (O_EXCL and, on
// unix, O_NOFOLLOW), so copying a resumed session never follows or overwrites a planted path
// (#3582). Readable by this user only (#4381): a session's transcript and files.
func writeNoFollow(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL|oNoFollow, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// coralToolRules are the commands a Claude launch may always run without a card (#17547, #17833): the board, and the coral-agent subcommands that only read, post or upload. Left out on purpose:
// `launch` (an injected worker in Auto could start team agents with no card), `artifact download` (--output FILE --force writes the bytes over any path: a shell profile, a hook file), `skills publish`,
// `bind-codex`, `ui` and `task`. The names are coral-agent's own dispatch (cmd/coral-agent/main.go).
var coralToolRules = []string{
	"Bash(coral-board *)",
	"Bash(coral-agent artifact upload *)", "Bash(coral-agent artifact reply *)", "Bash(coral-agent artifact comments *)",
	"Bash(coral-agent skills search *)", "Bash(coral-agent skills list *)", "Bash(coral-agent skills get *)",
	"Bash(coral-agent history search *)", "Bash(coral-agent history context *)", "Bash(coral-agent search *)",
	"Bash(coral-agent check state *)", "Bash(coral-agent docs *)", "Bash(coral-agent notify *)",
}

// withCoralTools adds Coral's own board and agent commands to an allow list (#17547): with no capabilities no rules were written and a team in Auto got a permission card for every
// `coral-board post` and `coral-board read`. Left out when the capabilities deny the shell outright, and not doubled when a capability already allows them.
func withCoralTools(allow, deny []string) []string {
	for _, d := range deny {
		if d == "Bash" {
			return allow
		}
	}
	for _, want := range coralToolRules {
		found := false
		for _, a := range allow {
			if a == want {
				found = true
				break
			}
		}
		if !found {
			allow = append(allow, want)
		}
	}
	return allow
}

// roleHasNoShell reports a role's allow list that names entries but no shell among them (#17833): it cannot run a command, so Coral's command rules would only widen it. An empty list
// (a role with only denies) is not that: its shell is as the person's rules leave it.
func roleHasNoShell(allow []string) bool {
	if len(allow) == 0 {
		return false
	}
	for _, a := range allow {
		if a == "Bash" || strings.HasPrefix(a, "Bash(") {
			return false
		}
	}
	return true
}

// anyStrings reads a settings list ([]any or []string) as strings; anything else is empty.
func anyStrings(v any) []string {
	switch l := v.(type) {
	case []string:
		return l
	case []any:
		var out []string
		for _, e := range l {
			if str, ok := e.(string); ok {
				out = append(out, str)
			}
		}
		return out
	}
	return nil
}
