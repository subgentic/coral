package windowmark

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/linktest"
)

func TestTheMarkIsSetClearedAndOnlyAPlainFileCounts(t *testing.T) {
	dir := t.TempDir()
	assert.False(t, Present(dir))
	Set(dir)
	assert.True(t, Present(dir))
	Clear(dir)
	assert.False(t, Present(dir))
	assert.False(t, Present(""), "no data folder, no mark")
	Set("")
	Clear("")

	// a folder or a link of that name is no mark, and Clear leaves it alone
	require.NoError(t, os.Mkdir(filepath.Join(dir, FileName), 0o755))
	assert.False(t, Present(dir))
	Clear(dir)
	_, err := os.Stat(filepath.Join(dir, FileName))
	assert.NoError(t, err, "a folder is not removed")
	require.NoError(t, os.Remove(filepath.Join(dir, FileName)))
	t.Run("a link", func(t *testing.T) {
		target := filepath.Join(dir, "elsewhere")
		require.NoError(t, os.WriteFile(target, []byte("x"), 0o600))
		linktest.Symlink(t, target, filepath.Join(dir, FileName)) // skips where this account can't make links (Windows without Developer Mode); fails on CI
		assert.False(t, Present(dir), "a link is no mark")
	})
}

// Set never writes through a link planted at the marker's name (#183): a symbolic link, a junction (a folder) or a hard link is refused and its target is untouched. (The
// symbolic link case skips where this user cannot make one; CI runs it.)
func TestSetNeverWritesThroughALink(t *testing.T) {
	dir := t.TempDir()
	linktest.Each(t, filepath.Join(dir, FileName), func(t *testing.T, p linktest.Planted) {
		Set(dir)
		if p.Kind != "hardlink" { // (a hard link is a plain file by that name: a mark; what matters, and what the harness checks, is that its target is not written through)
			assert.False(t, Present(dir), "a link is no mark, and Set did not turn it into one")
		}
	})
}

// #25923: an update's relaunch is taken once by the tray it starts, with whether it was quiet and how long ago; a leftover, a link, a folder or other content says nothing.
func TestTheUpdateRelaunchRecordIsTakenOnceAndOnlyWhileFresh(t *testing.T) {
	dir := t.TempDir()
	_, ok := TakeUpdateRelaunch(dir, time.Now(), time.Minute)
	assert.False(t, ok, "no record")
	_, ok = TakeUpdateRelaunch("", time.Now(), time.Minute)
	assert.False(t, ok, "no data folder")

	NoteUpdateRelaunch(dir, true)
	r, ok := TakeUpdateRelaunch(dir, time.Now().Add(3*time.Second), time.Minute)
	require.True(t, ok)
	assert.True(t, r.Quiet)
	assert.InDelta(t, 3, r.Age.Seconds(), 1, "how long ago the updater started the app")
	_, ok = TakeUpdateRelaunch(dir, time.Now(), time.Minute)
	assert.False(t, ok, "taken: never twice")

	NoteUpdateRelaunch(dir, false)
	r, ok = TakeUpdateRelaunch(dir, time.Now(), time.Minute)
	require.True(t, ok)
	assert.False(t, r.Quiet, "the window was open")

	NoteUpdateRelaunch(dir, true)
	_, ok = TakeUpdateRelaunch(dir, time.Now().Add(2*time.Minute), time.Minute)
	assert.False(t, ok, "older than maxAge: a leftover of an update that never came up")
	_, err := os.Lstat(filepath.Join(dir, UpdateRelaunchFileName))
	assert.True(t, os.IsNotExist(err), "a stale record is removed too")

	require.NoError(t, os.WriteFile(filepath.Join(dir, UpdateRelaunchFileName), []byte("other"), 0o600))
	_, ok = TakeUpdateRelaunch(dir, time.Now(), time.Minute)
	assert.False(t, ok, "anything but quiet or window is not a record")

	require.NoError(t, os.Mkdir(filepath.Join(dir, UpdateRelaunchFileName), 0o700))
	_, ok = TakeUpdateRelaunch(dir, time.Now(), time.Minute)
	assert.False(t, ok, "a folder is not a record")
}
