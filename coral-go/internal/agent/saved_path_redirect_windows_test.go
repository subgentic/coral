//go:build windows

package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/consoletest"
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

// The profile folder reached by its 8.3 short name, or through a junction, is the same folder: not redirected (task #24709). A different folder with a short name stays redirected.
func TestProfileIsRedirectedComparesFoldersNotText(t *testing.T) {
	real, err := windows.GetCurrentProcessToken().GetUserProfileDirectory()
	require.NoError(t, err)
	prev := os.Getenv("USERPROFILE")
	t.Cleanup(func() { os.Setenv("USERPROFILE", prev) })

	// the short name of the real profile folder
	in, err := windows.UTF16PtrFromString(real)
	require.NoError(t, err)
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetShortPathName(in, &buf[0], uint32(len(buf)))
	require.NoError(t, err)
	short := windows.UTF16ToString(buf[:n])
	if !strings.EqualFold(short, real) { // a profile name that is already 8.3 (or a volume without short names) has no other spelling
		require.NoError(t, os.Setenv("USERPROFILE", short))
		assert.False(t, profileIsRedirected(), "the profile by its short name %q is the profile %q", short, real)
	}

	// a junction to the profile folder
	junction := filepath.Join(t.TempDir(), "link")
	out, err := consoletest.HiddenCommand("cmd", "/c", "mklink", "/J", junction, real).CombinedOutput()
	require.NoError(t, err, string(out))
	// Windows 11 build 26300 refuses to traverse a junction it does not trust (task #26970): then the junction cannot be opened, nothing can follow it, and this part of the test has nothing to say.
	if _, derr := os.ReadDir(junction); derr != nil {
		t.Logf("junction not traversable on this Windows, its case is skipped: %v", derr)
	} else {
		require.NoError(t, os.Setenv("USERPROFILE", junction))
		assert.False(t, profileIsRedirected(), "a junction to the profile is the profile")
	}

	// another folder, by its short name, is still another folder
	other := t.TempDir()
	if o, oerr := windows.UTF16PtrFromString(other); oerr == nil {
		if m, serr := windows.GetShortPathName(o, &buf[0], uint32(len(buf))); serr == nil && m > 0 {
			other = windows.UTF16ToString(buf[:m])
		}
	}
	require.NoError(t, os.Setenv("USERPROFILE", other))
	assert.True(t, profileIsRedirected(), "another folder is redirected whatever its name")
}

// A folder with a long name and its 8.3 short name resolve to one folder (task #24709). The profile's own name may already be short, so the pair is made here.
func TestResolveFolderJoinsShortAndLongNames(t *testing.T) {
	long := filepath.Join(t.TempDir(), "averylongfoldername")
	require.NoError(t, os.Mkdir(long, 0o755))
	in, err := windows.UTF16PtrFromString(long)
	require.NoError(t, err)
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetShortPathName(in, &buf[0], uint32(len(buf)))
	require.NoError(t, err)
	short := windows.UTF16ToString(buf[:n])
	if strings.EqualFold(short, long) {
		t.Skip("this volume has no 8.3 short names")
	}
	assert.True(t, strings.EqualFold(resolveFolder(short), resolveFolder(long)), "%q and %q are one folder", short, long)
}
