package agent

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/psquote"
	"github.com/subgentic/coral/internal/winshell"
)

// cmdShellIgnored logs once that a CORAL_SHELL naming cmd.exe is ignored (#3692).
var cmdShellIgnored sync.Once

// ShellType identifies the type of shell being used for agent sessions.
type ShellType string

const (
	ShellBash       ShellType = "bash"
	ShellZsh        ShellType = "zsh"
	ShellPowerShell ShellType = "powershell"
)

// DetectShell determines the shell type from CORAL_SHELL env var,
// falling back to platform defaults.
func detectShell() ShellType {
	if env := os.Getenv("CORAL_SHELL"); env != "" {
		if !isCmdShell(env) {
			return classifyShell(env)
		}
		// cmd.exe is never an agent's shell (#3692): the launch line is PowerShell's on Windows
		// (the prompt argument, the long-command handoff), and the terminal starts PowerShell
		// there (ptymanager's pickShell ignores it the same way). Elsewhere the platform's own
		// shell is used.
		cmdShellIgnored.Do(func() {
			log.Printf("[agent] CORAL_SHELL=%q is ignored for agents: Coral starts Windows agents through PowerShell, since cmd.exe can't run their launch line", env)
		})
	}

	if runtime.GOOS == "windows" {
		return ShellPowerShell
	}

	// Unix: check $SHELL
	if sh := os.Getenv("SHELL"); sh != "" {
		return classifyShell(sh)
	}
	return ShellBash
}

// classifyShell maps a shell path or name to a ShellType.
func classifyShell(shell string) ShellType {
	base := shellBase(shell)
	switch {
	case base == "pwsh" || base == "powershell":
		return ShellPowerShell
	case base == "cmd":
		return ShellPowerShell // never cmd.exe (#3692): see detectShell
	case base == "zsh":
		return ShellZsh
	default:
		// bash, sh, git-bash, wsl, etc.
		return ShellBash
	}
}

// shellBase is a shell's name: its last path element (either slash), lower case, without .exe.
func shellBase(shell string) string {
	base := strings.ToLower(filepath.Base(strings.ReplaceAll(shell, `\`, "/")))
	return strings.TrimSuffix(base, ".exe")
}

// isCmdShell reports whether shell names cmd.exe.
func isCmdShell(shell string) bool { return shellBase(shell) == "cmd" }

// executableDir is the folder this program runs from, symlinks resolved, found once: a running program's own path does not change, and resolving it walks and stats every folder above it
// (CoralToolsSource runs for every launch). Under 'go test' each of those stats is an entry in the test's input log that cmd/go then resolves, so a package that launches thousands of agents
// made the Go tool spend minutes per run on them (#413).
var executableDirOnce struct {
	sync.Once
	dir string
	ok  bool
}

func executableDir() (string, bool) {
	executableDirOnce.Do(func() {
		exe, err := os.Executable()
		if err != nil {
			return
		}
		if exe, err = filepath.EvalSymlinks(exe); err != nil {
			return
		}
		executableDirOnce.dir, executableDirOnce.ok = filepath.Dir(exe), true
	})
	return executableDirOnce.dir, executableDirOnce.ok
}

// AppBundleBinDir returns the directory containing hook binaries if the
// current executable is running from a macOS .app bundle or a similar
// packaged install. Returns empty string if not in a bundle.
func appBundleBinDir() string { return bundleDir.get(findAppBundleBinDir) }

// bundleDir remembers what appBundleBinDir found: hooks next to the running program do not move while it runs, and the look is a stat per call (#413, see executableDir). A found folder is
// kept; an empty answer only for emptyFor, so tools that appear after it was given are seen.
var bundleDir foundMemo

// emptyFor is how long a "nothing found" answer is reused. A found answer is kept; a missing one is asked again soon, because "nothing" sends agents to whatever is first on PATH, the
// less trusted choice, and a tool installed a moment later should be seen (Security on #413). toolsClock is the clock; a test stores its own (an atomic: a goroutine an earlier test left running may read it) and stores nil to restore time.Now.
const emptyFor = 10 * time.Second

var toolsClock atomic.Pointer[func() time.Time]

func toolsNow() time.Time {
	if f := toolsClock.Load(); f != nil {
		return (*f)()
	}
	return time.Now()
}

// foundMemo is one remembered answer of a lookup that returns "" when it finds nothing.
type foundMemo struct {
	mu  sync.Mutex
	val string
	ok  bool
	at  time.Time
}

func (m *foundMemo) get(find func() string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.ok && (m.val != "" || toolsNow().Sub(m.at) < emptyFor) {
		return m.val
	}
	m.val, m.ok, m.at = find(), true, toolsNow()
	return m.val
}

func findAppBundleBinDir() string {
	dir, ok := executableDir()
	if !ok {
		return ""
	}

	// macOS .app bundle: .../Coral.app/Contents/MacOS/coral
	if strings.Contains(dir, ".app"+string(os.PathSeparator)+"Contents"+string(os.PathSeparator)+"MacOS") ||
		strings.HasSuffix(dir, ".app/Contents/MacOS") {
		return dir
	}

	// Windows/Linux installed: check if hook binaries exist alongside the executable
	hookPath := filepath.Join(dir, "coral-hook-agentic-state")
	if runtime.GOOS == "windows" {
		hookPath += ".exe"
	}
	if _, err := os.Stat(hookPath); err == nil {
		return dir
	}

	return ""
}

// HookDirEnv names the folder agents get Coral's tools from (coral-board and the
// coral-hook-* binaries), overriding the search below (#3492).
const HookDirEnv = "CORAL_HOOK_DIR"

// installedToolsDir is the installed app's tools folder, the last resort.
var installedToolsDir = "/Applications/Coral.app/Contents/MacOS"

// installedFallback says whether CoralToolsDir may fall back to the installed app.
// Startup turns it off for a dev build or a server on a non-default data folder (a
// test server): those must run their own build's hooks, never an older installed copy
// against themselves without saying so (#3492).
var installedFallback atomic.Bool

func init() { installedFallback.Store(true) }

// SetInstalledToolsFallback allows or forbids falling back to the installed app.
func SetInstalledToolsFallback(allow bool) { installedFallback.Store(allow) }

// InstalledToolsFallback reports whether falling back to the installed app is allowed.
// InstalledToolsFallback has no production caller: it is exported for tests in startup.
func InstalledToolsFallback() bool { return installedFallback.Load() }

// CoralToolsDir returns the directory containing coral-board and the coral-hook-*
// binaries that agents launched by this server get on their PATH: see CoralToolsSource.
func CoralToolsDir() string {
	dir, _ := CoralToolsSource()
	return dir
}

// PathWithDir is path with dir first, joined with the platform's list separator (':' on Unix, ';' on Windows, where a ':' made
// "<dir>:C:\Windows\system32" one invalid entry, #126 F2).
func PathWithDir(dir, path string) string {
	if path == "" {
		return dir
	}
	return dir + string(os.PathListSeparator) + path
}

// CoralToolsSource returns CoralToolsDir and where it was found, for the startup log:
//  1. CORAL_HOOK_DIR, when set;
//  2. the app bundle, or hooks next to this executable (appBundleBinDir);
//  3. coral-board next to this executable;
//  4. the installed app, unless a dev or test server forbade it (SetInstalledToolsFallback).
//
// "" means none: agents then run whatever coral-board and coral-hook-* is on their PATH.
func CoralToolsSource() (dir, source string) {
	if d := strings.TrimSpace(os.Getenv(HookDirEnv)); d != "" {
		return d, HookDirEnv
	}
	key := toolsKey{fallback: installedFallback.Load(), installed: installedToolsDir}
	toolsFound.Lock()
	defer toolsFound.Unlock()
	if r, ok := toolsFound.m[key]; ok && (r.dir != "" || toolsNow().Sub(r.at) < emptyFor) {
		return r.dir, r.source
	}
	dir, source = findCoralTools(key)
	if toolsFound.m == nil {
		toolsFound.m = map[toolsKey]toolsResult{}
	}
	toolsFound.m[key] = toolsResult{dir, source, toolsNow()}
	return dir, source
}

// toolsFound remembers where the tools were found for one setting of the installed-app fallback and one installed folder (CORAL_HOOK_DIR is read before, at every call): the places looked at
// are the folder the program runs from and the installed app's, and neither changes while a program runs (an update restarts it). Every launch asks, and each look is a stat that a
// test binary's input log keeps and cmd/go resolves again (#413: about 27k entries in routes' log). A found folder is kept; "none" is kept for emptyFor only. A test that changes the
// answer changes the key (SetInstalledToolsFallback, installedToolsDir).
var toolsFound struct {
	sync.Mutex
	m map[toolsKey]toolsResult
}

type toolsKey struct {
	fallback  bool
	installed string
}

type toolsResult struct {
	dir, source string
	at          time.Time
}

func findCoralTools(key toolsKey) (dir, source string) {
	if d := appBundleBinDir(); d != "" {
		// Coral run from a mounted disk image (/Volumes/Coral 4/Coral.app): the volume is ejected one day, and every agent started now would keep a hook path under it
		// that fails with "No such file or directory" (task #26534). The installed app is the folder to give them, when this server may use it.
		if OnRemovableVolume(d) && key.fallback {
			if _, err := os.Stat(filepath.Join(key.installed, "coral-board")); err == nil && !OnRemovableVolume(key.installed) {
				return key.installed, "the installed Coral app, because this Coral runs from a disk image"
			}
		}
		return d, "this build"
	}
	if dir, ok := executableDir(); ok {
		if _, err := os.Stat(filepath.Join(dir, "coral-board")); err == nil {
			return dir, "this build (coral-board only)"
		}
	}
	if key.fallback {
		if _, err := os.Stat(filepath.Join(key.installed, "coral-board")); err == nil {
			return key.installed, "the installed Coral app"
		}
	}
	return "", ""
}

// singleQuote wraps s in single quotes unconditionally, escaping any embedded
// single quote with the POSIX apostrophe-backslash-apostrophe-apostrophe sequence.
// Inside single quotes, POSIX shells perform no expansion at all, so this is
// the right way to pass arbitrary values such as
// URLs and paths through an `export` line.
func singleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// shellQuoteLiteral wraps s in the platform shell's literal quoting style.
// On POSIX shells this is single-quoting with escaped apostrophes; on
// PowerShell it is single-quoting with every single-quote character doubled, the curly ones
// too (psquote, #3904).
func shellQuoteLiteral(s string) string {
	switch detectShell() {
	case ShellPowerShell:
		return psquote.Literal(s)
	default:
		return singleQuote(s)
	}
}

// formatEnvExport returns a shell fragment that sets the given environment
// variable for subsequent commands on the same line.
// On bash/zsh: export K='V' &&
// On PowerShell: $env:K='V';
func formatEnvExport(key, value string) string {
	switch detectShell() {
	case ShellPowerShell:
		return fmt.Sprintf("$env:%s=%s;", key, shellQuoteLiteral(value))
	default:
		return fmt.Sprintf(`export %s=%s &&`, key, singleQuote(value))
	}
}

// promptArg writes content into a launch temp file and returns the shell syntax that passes
// lead+content to the CLI as one argument (a prompt, or Codex's developer_instructions=<text>),
// the content read back from the file: lead"$(cat 'file')" on bash/zsh, and on PowerShell
// lead"$(Get-Content … 'file')" with the file holding the content as the shell must pass it,
// read back as it is. For Windows PowerShell 5.1, which escapes nothing for the program's argv
// parser, it is written escaped by psquote.NativeArg, the same rule as every other argument. An
// escape done in PowerShell (a -replace) missed the arguments 5.1 doesn't quote although they
// have spaces, so prompt text with an odd number of quotes before its first space split into
// options ("Review --sandbox ... became three arguments; #29, Security's #20 F1). lead is
// Coral's own text of plain characters (promptLeadOK): no quote, backslash or space, so the
// argv parser reads it the same inside or outside 5.1's quotes and NativeArg(content) after it
// is NativeArg(lead+content)'s reading.
func (l *launchFiles) promptArg(prefix, id, ext, lead, content string) string {
	if !promptLeadOK(lead) {
		panic(fmt.Sprintf("promptArg: lead %q is not plain text", lead))
	}
	raw := content
	if detectShell() == ShellPowerShell && legacyNativeArgs() {
		content = psquote.NativeArg(content)
	}
	path := l.write(prefix, id, ext, []byte(content))
	arg := lead + FormatPromptFileArg(path)
	if path != "" && launchLineLimited() {
		l.prompts = append(l.prompts, inlinePrompt{arg: arg, file: path, prefix: prefix, id: id, ext: ext, lead: lead, raw: raw, size: utf16Len(content)})
	}
	return arg
}

// promptLeadOK reports whether lead is only letters, digits and _ . = - (see promptArg).
func promptLeadOK(lead string) bool {
	for _, c := range lead {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("_.=-", c)) {
			return false
		}
	}
	return true
}

// legacyNativeArgs reports whether the PowerShell that runs the launch line passes arguments
// to native programs the Windows PowerShell 5.1 way, so the line escapes them itself: that
// shell is winshell.PowerShell, which ptymanager starts the agent's terminal and wraps its
// launch command with. Never on other OSes.
func legacyNativeArgs() bool {
	return runtime.GOOS == "windows" && winshell.LegacyNativeArgs(winshell.PowerShell())
}

// PrefixWithPathEnv returns a shell command prefix that prepends the given
// directory to PATH. Returns empty string if binDir is empty.
func prefixWithPathEnv(binDir string) string {
	if binDir == "" {
		return ""
	}
	shell := detectShell()
	switch shell {
	case ShellPowerShell:
		return fmt.Sprintf(`$env:PATH=%s + $env:PATH; `, shellQuoteLiteral(binDir+";"))
	default:
		return bashPathPrefix(binDir, runtime.GOOS == "windows")
	}
}

// bashPathPrefix is the POSIX-shell form (CORAL_SHELL=bash on Windows is Git Bash). binDir is quoted as a literal; only $PATH is expanded
// (#3362). A Windows folder (C:\Users\x\bin) would make "C:\Users\x\bin:$PATH" one entry in an MSYS shell's ':'-separated list, so on
// Windows it goes through cygpath -u, falling back to the folder as given and never to an empty entry (which would put the current folder on PATH).
func bashPathPrefix(binDir string, windows bool) string {
	if windows {
		q := singleQuote(binDir)
		return fmt.Sprintf(`export PATH="$(cygpath -u %s 2>/dev/null || printf %%s %s)":"$PATH" && `, q, q)
	}
	return fmt.Sprintf(`export PATH=%s"$PATH" && `, singleQuote(binDir+":"))
}

// WrapWithBundlePath prepends the app bundle bin directory to PATH in the
// given command string, if running from a packaged install. No-op otherwise.
func WrapWithBundlePath(cmd string) string {
	if prefix := prefixWithPathEnv(CoralToolsDir()); prefix != "" {
		return prefix + cmd
	}
	return cmd
}

// windowsCommonDirs are the folders on Windows where a CLI is looked for when it is not on PATH: npm's global folders, where Antigravity's installer puts agy.exe
// (%LOCALAPPDATA%\agy\bin), and where Codex's standalone installer puts codex.exe (%LOCALAPPDATA%\Programs\OpenAI\Codex\bin, #582), so a Coral that was already running
// finds a CLI installed after it started. A folder whose base variable is unset is left out.
func windowsCommonDirs(appData, localAppData string) []string {
	var dirs []string
	if appData != "" {
		dirs = append(dirs, filepath.Join(appData, "npm"))
	}
	if localAppData != "" {
		dirs = append(dirs, filepath.Join(localAppData, "npm"), filepath.Join(localAppData, "agy", "bin"), filepath.Join(localAppData, "Programs", "OpenAI", "Codex", "bin"))
	}
	return dirs
}

// windowsCommonBases are the folders CommonPlaceCandidates searches on Windows, in order: windowsCommonDirs; %USERPROFILE%\.local\bin, where Claude Code's native Windows
// installer puts claude.exe (the installer adds it to the user's Path, which a Coral that was already running does not see); the folder Codex's standalone installer's
// bin junction leads to (%USERPROFILE%\.codex\packages\standalone\current\bin, #582); then the saved Path's folders that the last Check again found and this process's
// PATH lacks (saved_path.go): any installer's folder, without a restart.
func windowsCommonBases(home string) []string {
	bases := append(windowsCommonDirs(os.Getenv("APPDATA"), os.Getenv("LOCALAPPDATA")),
		filepath.Join(home, ".local", "bin"), filepath.Join(home, ".codex", "packages", "standalone", "current", "bin"))
	return append(bases, savedPathDirsFound()...)
}

// systemCandidates are binary in each of the named system folders that CommonSystemBinDirs still lists (the order of the names is kept).
func systemCandidates(binary string, dirs ...string) []string {
	listed := map[string]bool{}
	for _, d := range CommonSystemBinDirs() {
		listed[d] = true
	}
	var out []string
	for _, d := range dirs {
		if listed[d] {
			out = append(out, d+"/"+binary)
		}
	}
	return out
}

// FindCLIInCommonPaths searches common install locations for a CLI binary.
// Returns the full path if found, empty string if not.
func FindCLIInCommonPaths(binary string) string {
	for _, path := range CommonPlaceCandidates(binary) {
		if !shareAnswers(filepath.Dir(path)) { // as CommonPlaceLookup: a share that did not answer is skipped (#464)
			continue
		}
		if real, err := RealCLIPath(path); err == nil { // through junctions Windows will not open: the program they lead to (#582)
			return real
		}
	}
	return ""
}

// CommonSystemBinDirs are the folders outside home where a system or package-manager install puts a CLI, per OS. A variable so a test owns them: a machine that has a CLI in one (a CI runner's
// /usr/local/bin) must not change what a test of "nothing is installed" sees (#12423).
var CommonSystemBinDirs = func() []string {
	switch runtime.GOOS {
	case "darwin":
		return []string{"/usr/local/bin", "/opt/homebrew/bin"}
	case "linux":
		return []string{"/usr/local/bin", "/snap/bin"}
	}
	return nil
}

// CommonPlaceCandidates are the fixed places a CLI of this name may be installed, in the order they are tried (never resolved, never a walk: a path is the link itself, so the file an updater
// moves is followed at each use).
func CommonPlaceCandidates(binary string) []string {
	home, _ := os.UserHomeDir()
	if home == "" {
		return nil
	}

	var candidates []string

	switch runtime.GOOS {
	case "darwin":
		candidates = systemCandidates(binary, "/usr/local/bin", "/opt/homebrew/bin")
		candidates = append(candidates, filepath.Join(home, ".local", "bin", binary))
		// nvm installs
		nvmDir := filepath.Join(home, ".nvm", "versions", "node")
		if entries, err := filepath.Glob(filepath.Join(nvmDir, "*", "bin", binary)); err == nil {
			candidates = append(candidates, entries...)
		}
		// fnm installs
		fnmDir := filepath.Join(home, "Library", "Application Support", "fnm", "node-versions")
		if entries, err := filepath.Glob(filepath.Join(fnmDir, "*", "installation", "bin", binary)); err == nil {
			candidates = append(candidates, entries...)
		}
	case "linux":
		candidates = systemCandidates(binary, "/usr/local/bin")
		candidates = append(candidates, filepath.Join(home, ".local", "bin", binary))
		candidates = append(candidates, systemCandidates(binary, "/snap/bin")...)
		nvmDir := filepath.Join(home, ".nvm", "versions", "node")
		if entries, err := filepath.Glob(filepath.Join(nvmDir, "*", "bin", binary)); err == nil {
			candidates = append(candidates, entries...)
		}
	case "windows":
		exts := []string{"", ".exe", ".cmd", ".bat"}
		for _, base := range windowsCommonBases(home) {
			for _, ext := range exts {
				candidates = append(candidates, filepath.Join(base, binary+ext))
			}
		}
	}
	// Claude Code's own installer: ~/.local/bin/claude (above) is a link to ~/.local/share/claude/versions/<n> that its updater rewrites; an older one wrote ~/.claude/local/claude.
	if binary == "claude" && runtime.GOOS != "windows" {
		candidates = append(candidates, filepath.Join(home, ".claude", "local", "claude"))
	}

	// Also check app bundle directory
	if binDir := appBundleBinDir(); binDir != "" {
		candidates = append(candidates, filepath.Join(binDir, binary))
	}
	return candidates
}

// FormatPromptFileArg returns shell-appropriate syntax for reading a prompt
// file and passing its content as a single CLI argument. On PowerShell the file is
// read as it is, as UTF-8 (5.1 reads a file without a byte-order mark in the ANSI
// code page: a prompt's "—" arrived as "â€”"), so it must hold the argument as the
// shell is to pass it: write it with promptArg.
func FormatPromptFileArg(promptFile string) string {
	shell := detectShell()
	switch shell {
	case ShellPowerShell:
		return fmt.Sprintf(`"$(Get-Content -Raw -Encoding UTF8 -LiteralPath %s)"`, shellQuoteLiteral(promptFile))
	default:
		// bash, zsh, sh. The path is quoted like any value (#3362): it is Coral's own temp
		// file, but its name carries a session id.
		return fmt.Sprintf("\"$(cat %s)\"", shellQuoteLiteral(promptFile))
	}
}

// toolsWriters is who besides the system and administrators can change the tools folder
// (secfile.Writers), as startup found it (SetToolsFolderWriters); empty when only an
// administrator can, as for an install in Program Files.
var toolsWriters struct {
	sync.Mutex
	dir string
	who []string
}

// SetToolsFolderWriters records what startup found about the tools folder (H5).
func SetToolsFolderWriters(dir string, who []string) {
	toolsWriters.Lock()
	defer toolsWriters.Unlock()
	toolsWriters.dir, toolsWriters.who = dir, append([]string(nil), who...)
}

// ToolsFolderWriters is the tools folder and who besides the system and administrators can
// change it, for the dashboard (H5).
func ToolsFolderWriters() (dir string, who []string) {
	toolsWriters.Lock()
	defer toolsWriters.Unlock()
	return toolsWriters.dir, append([]string(nil), toolsWriters.who...)
}

// removableVolumes are the folders whose children are mounted volumes (a disk image, a USB stick): an agent's hook path must not point into one, since the volume goes away.
// A test changes it to a temporary folder.
var removableVolumes = defaultRemovableVolumes()

func defaultRemovableVolumes() []string {
	if runtime.GOOS == "darwin" {
		return []string{"/Volumes"}
	}
	return nil
}

// OnRemovableVolume reports whether path is inside a mounted volume that can be ejected (macOS: /Volumes/<name>/...), as a disk image Coral was opened from is. The boot volume's
// own entry in /Volumes is a link to "/" and is not one.
func OnRemovableVolume(path string) bool {
	clean := filepath.Clean(path)
	for _, root := range removableVolumes {
		rest, ok := strings.CutPrefix(clean, root+string(os.PathSeparator))
		if !ok || rest == "" {
			continue
		}
		name, _, _ := strings.Cut(rest, string(os.PathSeparator))
		if target, err := filepath.EvalSymlinks(filepath.Join(root, name)); err == nil && target == string(os.PathSeparator) {
			continue // the startup disk
		}
		return true
	}
	return false
}
