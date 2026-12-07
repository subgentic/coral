//go:build windows

package routes

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/consoletest"
	"github.com/subgentic/coral/internal/winuser"
)

// Task #24980: Windows has no 0700 mode to check (TestTheSpoolFolderIsPrivateAndSweptWhenSet skips it there), so the spool of signed
// uploads is private by its access list: the data folder Coral makes owner-only, which the spool folder and every spool file inherit.
// Here the data folder is made the way Coral's start makes it (config.EnsureDataDir), then the spool is set up on it, and the folder and a
// file in it must let in nobody but this user, SYSTEM and Administrators (config.DataDirBroadReaders lists anyone else).
func TestTheSpoolFolderLetsInOnlyThisUserOnWindows(t *testing.T) {
	cases := map[string]func(t *testing.T) string{
		"a new data folder": func(t *testing.T) string { return filepath.Join(t.TempDir(), "coral-data") },
		"an existing data folder Users could read, with a spool folder from an older start": func(t *testing.T) string {
			data := filepath.Join(t.TempDir(), "coral-data")
			require.NoError(t, os.MkdirAll(filepath.Join(data, streamDirName), 0o700))
			require.NoError(t, os.WriteFile(filepath.Join(data, "sessions.db"), nil, 0o600)) // an older start's database: the folder is Coral's
			me, err := winuser.CurrentSID()
			require.NoError(t, err)
			out, err := consoletest.HiddenCommand("icacls", data, "/inheritance:r", "/grant:r", "*"+me.String()+":(OI)(CI)F",
				"/grant:r", "*S-1-5-18:(OI)(CI)F", "/grant:r", "*S-1-5-32-545:(OI)(CI)RX", "/T").CombinedOutput()
			require.NoError(t, err, string(out))
			g, err := config.DataDirBroadReaders(filepath.Join(data, streamDirName))
			require.NoError(t, err)
			require.NotEmpty(t, g, "the setup gives Users the old spool folder")
			return data
		},
	}
	for name, mk := range cases {
		t.Run(name, func(t *testing.T) {
			data := mk(t)
			require.NoError(t, config.EnsureDataDir(data))
			SetRelayedSpoolDir(data)
			t.Cleanup(func() { relayedSpoolDir = "" })
			d := filepath.Join(data, streamDirName)
			require.Equal(t, d, relayedSpoolDir, "the spool is set up")
			g, err := config.DataDirBroadReaders(d)
			require.NoError(t, err)
			assert.Empty(t, g, "the spool folder lets in only this user, SYSTEM and Administrators")
			f := filepath.Join(d, "spool-probe.tmp")
			require.NoError(t, os.WriteFile(f, []byte("x"), 0o600))
			g, err = config.DataDirBroadReaders(f)
			require.NoError(t, err)
			assert.Empty(t, g, "a spool file inherits the owner-only list")
		})
	}
}
