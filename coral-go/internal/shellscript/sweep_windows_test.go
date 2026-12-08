//go:build windows

package shellscript

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #645: Sweep removes an old step script nothing has open, and nothing else: not a fresh one, not one in use, not another name, not a link or
// what it points to, not a folder or what is in it.
func TestSweepRemovesOnlyOldStepScriptsNothingHasOpen(t *testing.T) {
	dir := t.TempDir()
	old := time.Now().Add(-2 * time.Hour)
	write := func(name string, at time.Time) string {
		p := filepath.Join(dir, name)
		require.NoError(t, os.WriteFile(p, []byte("echo hi\n"), 0o600))
		require.NoError(t, os.Chtimes(p, at, at))
		return p
	}
	leftover := write("coral-step-0123456789abcdef01234567.sh", old)
	fresh := write("coral-step-111111111111111111111111.sh", time.Now())
	others := []string{
		write("coral-step-89ABCDEF0123456789ABCDEF.sh", old), // capitals: not a name createStepScript gives
		write("coral-step-0123456789abcdef0123456.sh", old),  // 23 digits
		write("coral-step-0123456789abcdef01234567.sh.bak", old),
		write("coral-step-0123456789abcdef01234567.txt", old),
		write("notes.sh", old),
	}

	// one in use, as Command holds it while the shell runs
	f, held, err := createStepScript(dir)
	require.NoError(t, err)
	defer f.Close()
	require.NoError(t, os.Chtimes(held, old, old))

	// a folder with the name, and a file in it
	folder := filepath.Join(dir, "coral-step-222222222222222222222222.sh")
	require.NoError(t, os.Mkdir(folder, 0o700))
	inFolder := filepath.Join(folder, "coral-step-333333333333333333333333.sh")
	require.NoError(t, os.WriteFile(inFolder, []byte("x"), 0o600))
	require.NoError(t, os.Chtimes(inFolder, old, old))
	require.NoError(t, os.Chtimes(folder, old, old))

	// a junction with the name, to a folder outside, and a file there
	outside := t.TempDir()
	target := filepath.Join(outside, "keep.sh")
	require.NoError(t, os.WriteFile(target, []byte("keep"), 0o600))
	require.NoError(t, os.Chtimes(target, old, old))
	junction := filepath.Join(dir, "coral-step-444444444444444444444444.sh")
	out, err := exec.Command("cmd", "/c", "mklink", "/J", junction, outside).CombinedOutput()
	require.NoError(t, err, string(out))

	// a second name for an old file outside (a hard link): kept, with its file
	linked := filepath.Join(outside, "linked.sh")
	require.NoError(t, os.WriteFile(linked, []byte("linked"), 0o600))
	require.NoError(t, os.Chtimes(linked, old, old))
	hardlink := filepath.Join(dir, "coral-step-666666666666666666666666.sh")
	require.NoError(t, os.Link(linked, hardlink))

	assert.Equal(t, 1, Sweep(dir, time.Hour))

	assert.NoFileExists(t, leftover, "an old leftover is removed")
	for _, p := range append(others, fresh, held, inFolder, target, linked, hardlink) {
		assert.FileExists(t, p)
	}
	assert.DirExists(t, folder)
	_, err = os.Lstat(junction)
	assert.NoError(t, err, "the junction is kept")
	b, err := os.ReadFile(target)
	require.NoError(t, err)
	assert.Equal(t, "keep", string(b), "what a link points to is untouched")

	// once the shell has exited and the script is old, the next sweep takes it
	require.NoError(t, f.Close())
	require.NoError(t, os.Chtimes(held, old, old))
	assert.Equal(t, 1, Sweep(dir, time.Hour))
	assert.NoFileExists(t, held)

	// A file symlink with the name, to an old file of this account outside: the sweep opens the link itself, so it keeps the link and never
	// reaches the file. Making a symlink needs Developer Mode or the privilege: without it the case is skipped here, and fails in CI, where it
	// must run (#648).
	t.Run("a file symlink with the name", func(t *testing.T) {
		dir, outside := t.TempDir(), t.TempDir()
		target := filepath.Join(outside, "keep.sh")
		require.NoError(t, os.WriteFile(target, []byte("keep"), 0o600))
		require.NoError(t, os.Chtimes(target, old, old))
		symlink := filepath.Join(dir, "coral-step-555555555555555555555555.sh")
		if err := os.Symlink(target, symlink); err != nil {
			if os.Getenv("CI") == "true" {
				t.Fatalf("CI must run the symlink case, but no symlink could be made: %v", err)
			}
			t.Skipf("no symlink can be made here (needs Developer Mode or the privilege): %v", err)
		}

		// olderThan 0: the link itself is new (aging the target does not age it), so with an hour its age alone would keep it. With 0 only
		// the reparse-point check stands between the sweep and the link: its name, its one link and its owner all match.
		assert.Equal(t, 0, Sweep(dir, 0))
		fi, err := os.Lstat(symlink)
		require.NoError(t, err, "the symlink is kept")
		assert.NotZero(t, fi.Mode()&os.ModeSymlink, "it is still the symlink")
		b, err := os.ReadFile(target)
		require.NoError(t, err)
		assert.Equal(t, "keep", string(b), "what it points to is untouched")
	})
}

// #645: a folder that is not there, or cannot be read, is no error: nothing is removed.
func TestSweepOfAMissingFolderRemovesNothing(t *testing.T) {
	assert.Equal(t, 0, Sweep(filepath.Join(t.TempDir(), "gone"), time.Hour))
}
