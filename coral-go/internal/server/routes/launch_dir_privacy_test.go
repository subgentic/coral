package routes

import (
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"

	"github.com/stretchr/testify/assert"
)

// A new Mac: macOS keeps a process from reading a folder (Desktop, Documents, Downloads, iCloud, an external drive) until the person lets Coral see it, and every agent started there dies at
// once (Codex: "Operation not permitted (os error 1)", Claude: "Unexpected"). The server reads the folder first and refuses the launch with a sentence that names the folder and the switch (task #26133).
func TestLaunchDirRefusedWhenMacOSKeepsCoralOut(t *testing.T) {
	dir := t.TempDir()
	refused := func(string) error {
		return &os.PathError{Op: "open", Path: dir, Err: syscall.EPERM}
	}

	msg := launchDirPermissionErrorOn(dir, refused, "darwin")
	assert.Contains(t, msg, dir, "names the folder")
	assert.Contains(t, msg, "Files & Folders", "names the System Settings switch")
	assert.Contains(t, msg, "Full Disk Access", "and the wider one")
	assert.Contains(t, msg, "try again", "and says what to do next")
	assert.NotContains(t, msg, "directory not found")

	msg = launchDirPermissionErrorOn(dir, refused, "linux")
	assert.Contains(t, msg, dir)
	assert.Contains(t, msg, "permission", "off a Mac it is a plain permission refusal")
	assert.NotContains(t, msg, "Files & Folders")

	// a readable folder, and a read that fails for another reason, are not refused here
	assert.Empty(t, launchDirPermissionErrorOn(dir, func(string) error { return nil }, "darwin"))
	assert.Empty(t, launchDirPermissionErrorOn(dir, func(string) error { return syscall.EIO }, "darwin"), "only a permission refusal stops a launch")

	// the real check on a folder this user can read passes
	assert.Empty(t, launchDirError(dir))
}

// The check reads one name, not the whole folder (task #26145): an empty folder is readable (io.EOF is not an error), a folder with names in it is readable, and a folder the system
// refuses is still refused with the same sentence.
func TestLaunchDirReadsOneNameOfARealFolder(t *testing.T) {
	empty := t.TempDir()
	assert.NoError(t, readOneName(empty), "an empty folder is readable")
	assert.Empty(t, launchDirError(empty), "an empty folder is a usable working folder")

	full := t.TempDir()
	for _, n := range []string{"a.txt", "b.txt", "c.txt"} {
		assert.NoError(t, os.WriteFile(filepath.Join(full, n), []byte("x"), 0o600))
	}
	assert.NoError(t, readOneName(full))
	assert.Empty(t, launchDirError(full))

	assert.Error(t, readOneName(filepath.Join(empty, "missing")), "a folder that is not there is an error, not readable")

	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		return // no mode bits to take away on Windows; root reads any folder
	}
	shut := t.TempDir()
	assert.NoError(t, os.Chmod(shut, 0))
	t.Cleanup(func() { _ = os.Chmod(shut, 0o700) })
	assert.ErrorIs(t, readOneName(shut), os.ErrPermission)
	msg := launchDirPermissionErrorOn(shut, readOneName, "linux")
	assert.Contains(t, msg, "permission", "a folder the system refuses is still refused")
	assert.Contains(t, msg, shut)
}
