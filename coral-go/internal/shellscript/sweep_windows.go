//go:build windows

package shellscript

import (
	"os"
	"path/filepath"
	"regexp"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// stepScriptName is the name createStepScript gives a script: nothing else in the temp folder is swept.
var stepScriptName = regexp.MustCompile(`^coral-step-[0-9a-f]{24}\.sh$`)

// Sweep removes the step scripts that a Coral which stopped before removing them left in dir (a crash, a killed process, a power cut), and says how
// many it removed. Command removes its script once the shell has exited, so a leftover is rare; Sweep runs at server start and at the start of
// coral-board heavy run, best effort: it never fails, and its callers run it beside their work, not before it.
//
// It takes only files directly in dir with createStepScript's name, and decides on a handle it opened itself, with no sharing (a script still open,
// as Command keeps it while the shell runs, is in use: skipped) and on the link itself, not what a link points to. On that handle it skips a link
// (any reparse point), a folder, a file with more than one name, a file owned by someone other than this account (its user or its default owner),
// and one written less than olderThan ago. What is left it deletes through that same handle, so the file it checked is the file removed, whatever
// happens to the name meanwhile.
func Sweep(dir string, olderThan time.Duration) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	var user, owner *windows.SID
	removed := 0
	for _, e := range entries {
		if !stepScriptName.MatchString(e.Name()) {
			continue
		}
		if user == nil {
			if user, owner = accountOwners(); user == nil {
				return 0
			}
		}
		if sweepOne(filepath.Join(dir, e.Name()), olderThan, user, owner) {
			removed++
		}
	}
	return removed
}

// accountOwners is this process's user and the owner its new files get (its token's default owner: the Administrators group for an elevated
// administrator); nil when the token cannot be read.
func accountOwners() (user, owner *windows.SID) {
	token := windows.GetCurrentProcessToken()
	tu, err := token.GetTokenUser()
	if err != nil {
		return nil, nil
	}
	user = tu.User.Sid
	var n uint32
	_ = windows.GetTokenInformation(token, windows.TokenOwner, nil, 0, &n)
	if n == 0 {
		return user, user
	}
	buf := make([]byte, n)
	if err := windows.GetTokenInformation(token, windows.TokenOwner, &buf[0], n, &n); err != nil {
		return user, user
	}
	owner = (*struct{ Owner *windows.SID })(unsafe.Pointer(&buf[0])).Owner
	if owner == nil {
		return user, user
	}
	if owner, err = owner.Copy(); err != nil {
		return user, user
	}
	return user, owner
}

// sweepOne deletes path if it is an old step script of this account that nothing has open; false when it kept it.
func sweepOne(path string, olderThan time.Duration, user, owner *windows.SID) bool {
	p16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return false
	}
	// No sharing: a script some process has open (Command's, while its shell runs) fails with a sharing violation and is kept.
	// FILE_FLAG_OPEN_REPARSE_POINT opens a link itself, never what it points to; a folder cannot be opened without FILE_FLAG_BACKUP_SEMANTICS.
	h, err := windows.CreateFile(p16, windows.DELETE|windows.READ_CONTROL|windows.FILE_READ_ATTRIBUTES, 0, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return false
	}
	if info.FileAttributes&(windows.FILE_ATTRIBUTE_REPARSE_POINT|windows.FILE_ATTRIBUTE_DIRECTORY) != 0 || info.NumberOfLinks != 1 {
		return false
	}
	if time.Since(time.Unix(0, info.LastWriteTime.Nanoseconds())) < olderThan {
		return false
	}
	sd, err := windows.GetSecurityInfo(h, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return false
	}
	fileOwner, _, err := sd.Owner()
	if err != nil || fileOwner == nil || !(fileOwner.Equals(user) || fileOwner.Equals(owner)) {
		return false
	}
	deleteFile := byte(1) // FILE_DISPOSITION_INFO: one BOOLEAN; the file goes when this handle closes
	return windows.SetFileInformationByHandle(h, windows.FileDispositionInfo, &deleteFile, 1) == nil
}
