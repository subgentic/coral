package main

import (
	"os"
	"path/filepath"
	"strings"
)

// excludeFromRepo adds the attachments folder to the work repo's own exclude list (.git/info/exclude), so no git command offers it for a commit even where the folder's .gitignore is not read
// (task #23420, walk 7 S12). It is best effort and local to this clone: it never touches a tracked file, and it never follows a link.
func excludeFromRepo(dir string) {
	top, gitPath := "", ""
	for d := filepath.Dir(dir); ; d = filepath.Dir(d) {
		if _, err := os.Lstat(filepath.Join(d, ".git")); err == nil {
			top, gitPath = d, filepath.Join(d, ".git")
			break
		}
		if filepath.Dir(d) == d {
			return
		}
	}
	info := gitInfoDir(gitPath)
	rel, err := filepath.Rel(top, dir)
	if info == "" || err != nil || strings.HasPrefix(rel, "..") {
		return
	}
	line := "/" + filepath.ToSlash(rel) + "/"
	if fi, err := os.Lstat(info); err != nil {
		if os.MkdirAll(info, 0o755) != nil {
			return
		}
	} else if !fi.IsDir() {
		return
	}
	file := filepath.Join(info, "exclude")
	var old []byte
	if fi, err := os.Lstat(file); err == nil {
		if !fi.Mode().IsRegular() {
			return
		}
		old, _ = os.ReadFile(file)
		for _, l := range strings.Split(string(old), "\n") {
			if strings.TrimSpace(l) == line {
				return
			}
		}
	}
	if len(old) > 0 && !strings.HasSuffix(string(old), "\n") {
		line = "\n" + line
	}
	f, err := os.OpenFile(file, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	f.WriteString(line + "\n")
}

// gitInfoDir is the info folder git reads for a clone: .git/info, or for a linked worktree (.git is a file naming its folder) the shared folder's info.
func gitInfoDir(gitPath string) string {
	fi, err := os.Lstat(gitPath)
	if err != nil || fi.Mode()&os.ModeSymlink != 0 {
		return ""
	}
	if fi.IsDir() {
		return filepath.Join(gitPath, "info")
	}
	raw, err := os.ReadFile(gitPath)
	if err != nil || !strings.HasPrefix(string(raw), "gitdir:") {
		return ""
	}
	gd := strings.TrimSpace(strings.TrimPrefix(string(raw), "gitdir:"))
	if !filepath.IsAbs(gd) {
		gd = filepath.Join(filepath.Dir(gitPath), gd)
	}
	if c, err := os.ReadFile(filepath.Join(gd, "commondir")); err == nil {
		common := strings.TrimSpace(string(c))
		if !filepath.IsAbs(common) {
			common = filepath.Join(gd, common)
		}
		gd = common
	}
	if fi, err := os.Lstat(gd); err != nil || !fi.IsDir() {
		return ""
	}
	return filepath.Join(gd, "info")
}
