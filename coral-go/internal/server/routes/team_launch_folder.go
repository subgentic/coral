package routes

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/safefs"
)

// linkedTeamFolder is the folder rule of a linked team launch (#27313, design #27149 "Which folders"): any existing folder of this computer, except one inside, or containing, Coral's data folder or any .coral,
// an agent CLI's or a key's folder in the home folder, Coral's own program folders, or a system folder. Links are resolved, the resolved path is checked, and that path is the one launched. Folders are compared by
// what they are on disk (os.SameFile up each parent chain), not by their text, because a Mac ignores letter case. It returns the resolved path, or what is wrong with the folder.
func linkedTeamFolder(dir, dataDir string) (resolved, problem string) {
	dir = expandLaunchHome(strings.TrimSpace(dir))
	if strings.HasPrefix(dir, `\\`) || strings.HasPrefix(dir, "//") {
		return "", "a network path can't be used: name a folder on this computer"
	}
	if !filepath.IsAbs(dir) {
		return "", "name the folder by its full path"
	}
	resolved, err := safefs.Resolve(dir)
	if err != nil {
		return "", "that folder does not exist: a team starts in a folder that is already there"
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return "", "that is not a folder"
	}
	if strings.HasPrefix(resolved, `\\`) {
		return "", "a network path can't be used: name a folder on this computer"
	}
	const refused = "a team can't be started there: it is, is inside, or contains a folder that holds Coral's data, agent settings, keys or the system. Name a project folder"
	for _, part := range strings.Split(filepath.ToSlash(resolved), "/") {
		if strings.EqualFold(part, ".coral") {
			return "", refused
		}
	}
	if _, err := os.Lstat(filepath.Join(resolved, ".coral")); err == nil {
		return "", refused
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "", "the home folder of this computer could not be read, so the folder can't be checked"
	}
	protected := []string{dataDir, "/System", "/Library", "/Applications", "/etc", "/usr", "/bin", "/sbin", "/dev", "/proc", "/sys"}
	for _, name := range []string{".coral", ".claude", ".codex", ".gemini", ".hermes", ".pi", ".opencode", ".kimi", ".grok", ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config", ".local", "Library", "AppData"} {
		protected = append(protected, filepath.Join(home, name))
	}
	for _, env := range []string{"CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "APPDATA", "LOCALAPPDATA", "ProgramData", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"} {
		protected = append(protected, os.Getenv(env))
	}
	protected = append(protected, agent.CoralToolsDir())
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		if i := strings.Index(exeDir, ".app"+string(filepath.Separator)); i >= 0 {
			exeDir = exeDir[:i+len(".app")]
		}
		protected = append(protected, exeDir)
	}
	// The home folder itself, and what contains it, is refused even when none of the folders above exists yet.
	if pathHolds(resolved, home) {
		return "", refused
	}
	for _, p := range protected {
		if p == "" || !filepath.IsAbs(p) {
			continue
		}
		if pathHolds(p, resolved) || pathHolds(resolved, p) {
			return "", refused
		}
	}
	return resolved, ""
}

// pathHolds says whether p is folder or lies below it, by what each is on disk. A p that does not exist is judged by its nearest folders that do.
func pathHolds(folder, p string) bool {
	want, err := os.Stat(folder)
	if err != nil {
		return false
	}
	if real, err := safefs.Resolve(p); err == nil {
		p = real
	}
	for p = filepath.Clean(p); ; {
		if got, err := os.Stat(p); err == nil && os.SameFile(want, got) {
			return true
		}
		up := filepath.Dir(p)
		if up == p {
			return false
		}
		p = up
	}
}
