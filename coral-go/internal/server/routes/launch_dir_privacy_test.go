package routes

import (
	"os"
	"syscall"
	"testing"

	"github.com/stretchr/testify/assert"
)

// A new Mac: macOS keeps a process from reading a folder (Desktop, Documents, Downloads, iCloud, an external drive) until the person lets Coral see it, and every agent started there dies at
// once (Codex: "Operation not permitted (os error 1)", Claude: "Unexpected"). The server reads the folder first and refuses the launch with a sentence that names the folder and the switch (task #26133).
func TestLaunchDirRefusedWhenMacOSKeepsCoralOut(t *testing.T) {
	dir := t.TempDir()
	refused := func(string) ([]os.DirEntry, error) {
		return nil, &os.PathError{Op: "open", Path: dir, Err: syscall.EPERM}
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
	assert.Empty(t, launchDirPermissionErrorOn(dir, func(string) ([]os.DirEntry, error) { return nil, nil }, "darwin"))
	assert.Empty(t, launchDirPermissionErrorOn(dir, func(string) ([]os.DirEntry, error) { return nil, syscall.EIO }, "darwin"), "only a permission refusal stops a launch")

	// the real check on a folder this user can read passes
	assert.Empty(t, launchDirError(dir))
}
