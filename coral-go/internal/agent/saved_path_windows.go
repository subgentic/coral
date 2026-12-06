//go:build windows

package agent

import (
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// isLocalDrive: the root's drive type is fixed, removable, CD-ROM or RAM disk. A mapped share (DRIVE_REMOTE), an unknown type and a root that does not exist are not.
func isLocalDrive(root string) bool {
	p, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return false
	}
	switch windows.GetDriveType(p) {
	case windows.DRIVE_FIXED, windows.DRIVE_REMOVABLE, windows.DRIVE_CDROM, windows.DRIVE_RAMDISK:
		return true
	}
	return false
}

// savedPathDirs is the Path Windows gives a new process: the system's (HKLM\...\Session Manager\Environment) then the person's (HKCU\Environment), each expanded when it is
// REG_EXPAND_SZ. A value that can't be read is left out.
func savedPathDirs() []string {
	var dirs []string
	for _, k := range []struct {
		root registry.Key
		path string
	}{
		{registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`},
		{registry.CURRENT_USER, `Environment`},
	} {
		key, err := registry.OpenKey(k.root, k.path, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		v, typ, err := key.GetStringValue("Path")
		key.Close()
		if err != nil {
			continue
		}
		if typ == registry.EXPAND_SZ {
			if x, xerr := registry.ExpandString(v); xerr == nil {
				v = x
			}
		}
		dirs = append(dirs, filepath.SplitList(v)...)
	}
	return dirs
}

// profileIsRedirected: the home folder this process is told (USERPROFILE) is not the profile folder Windows keeps for the account the process runs as. A token that cannot say is not redirected.
// The two are compared as the same folder, not as text: an 8.3 short name (C:\Users\AVERYL~1) or a junction to the profile is still the profile (task #24709).
func profileIsRedirected() bool {
	real, err := windows.GetCurrentProcessToken().GetUserProfileDirectory()
	if err != nil || real == "" {
		return false
	}
	home, _ := os.UserHomeDir()
	return home != "" && !strings.EqualFold(resolveFolder(home), resolveFolder(real))
}

// resolveFolder: the folder as Windows itself names it: long names, links and junctions followed (the final path of an open handle). If it cannot be opened, the long-name form with symlinks
// followed, and failing that the cleaned text, so a folder that does not exist compares as its text.
func resolveFolder(p string) string {
	p = filepath.Clean(p)
	if in, err := windows.UTF16PtrFromString(p); err == nil {
		if h, err := windows.CreateFile(in, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0); err == nil {
			defer windows.CloseHandle(h)
			buf := make([]uint16, windows.MAX_LONG_PATH)
			if n, err := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), 0); err == nil && n > 0 && int(n) < len(buf) {
				f := windows.UTF16ToString(buf[:n])
				if strings.HasPrefix(f, `\\?\UNC\`) {
					f = `\\` + f[len(`\\?\UNC\`):]
				} else {
					f = strings.TrimPrefix(f, `\\?\`)
				}
				return filepath.Clean(f)
			}
		}
		buf := make([]uint16, windows.MAX_LONG_PATH)
		if n, err := windows.GetLongPathName(in, &buf[0], uint32(len(buf))); err == nil && n > 0 && int(n) < len(buf) {
			p = windows.UTF16ToString(buf[:n])
		}
	}
	if r, err := filepath.EvalSymlinks(p); err == nil {
		p = r
	}
	return filepath.Clean(p)
}
