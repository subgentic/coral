package agent

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #24693 (the Windows beta walk, #24689): with HOME, USERPROFILE and the rest pointed at a test folder, Coral still found the account's own claude.exe and agy.exe, because a person's Check
// again reads the account's saved Path (the registry), which no environment variable redirects. A redirected profile reads none of it.
func TestARedirectedProfileReadsNoSavedPath(t *testing.T) {
	prevRead, prevRedirected := readSavedPath, profileRedirected
	t.Cleanup(func() { readSavedPath, profileRedirected = prevRead, prevRedirected; savedPathFolders.Store(nil) })
	account := t.TempDir() // stands for C:\Users\<account>\.local\bin
	reads := 0
	readSavedPath = func() []string { reads++; return []string{account} }
	t.Setenv("PATH", t.TempDir())

	profileRedirected = func() bool { return true }
	savedPathFolders.Store(nil)
	assert.Zero(t, RefreshSavedPath(), "a redirected profile keeps no folder of the account's saved Path")
	assert.Empty(t, savedPathDirsFound())
	assert.Zero(t, reads, "and does not even read it")

	profileRedirected = func() bool { return false } // the same machine, not redirected: the saved Path is what it was
	assert.Equal(t, 1, RefreshSavedPath())
	assert.Equal(t, []string{account}, savedPathDirsFound())
}
