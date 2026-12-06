//go:build windows

package agent

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows"
)

// The real check, no stub (task #24693). The package's tests already run on a home of their own, so the account's profile folder (what the process token names) is put back into USERPROFILE
// for the first look: that is not redirected; any other folder is.
func TestProfileIsRedirectedWhenUserprofileMoves(t *testing.T) {
	real, err := windows.GetCurrentProcessToken().GetUserProfileDirectory()
	require.NoError(t, err)
	prev := os.Getenv("USERPROFILE")
	t.Cleanup(func() { os.Setenv("USERPROFILE", prev) })
	require.NoError(t, os.Setenv("USERPROFILE", real))
	assert.False(t, profileIsRedirected(), "the account's own profile folder is not redirected")
	require.NoError(t, os.Setenv("USERPROFILE", t.TempDir()))
	assert.True(t, profileIsRedirected(), "a folder of its own is")
}
