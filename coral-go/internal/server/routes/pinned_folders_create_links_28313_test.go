package routes

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28313: Open folder's "inside your home folder" rule for a folder it makes was read from the path as typed. A link inside the home folder that points outside it
// (~/link -> /elsewhere) let ~/link/newdir make a folder outside the home folder. The folder it goes in is now looked at with its links resolved.

func symlinkOrSkip(t *testing.T, target, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("this computer cannot make a link: %v", err)
	}
}

func TestPinFolderCreateRefusesALinkInHomeThatLeadsOutside(t *testing.T) {
	rig := newPinRig(t)
	home := pinCreateHome(t)
	outside := t.TempDir()
	symlinkOrSkip(t, outside, filepath.Join(home, "link"))
	typed := filepath.Join(home, "link", "newdir")

	code, out := rig.create(typed, true, pinAsDashboard)
	assert.Equal(t, http.StatusBadRequest, code, out)
	assert.Contains(t, out["error"], "only inside your home folder", "the reason is said: %v", out)
	assert.NoDirExists(t, filepath.Join(outside, "newdir"), "nothing is made outside the home folder")
	assert.Empty(t, rig.list(), "nothing is pinned")

	code, out = rig.create(typed, false, pinAsDashboard)
	assert.Equal(t, http.StatusBadRequest, code)
	assert.NotEqual(t, true, out["missing"], "no offer to make a folder Coral would refuse: %v", out)
}

func TestPinFolderCreateFollowsALinkThatStaysInHome(t *testing.T) {
	rig := newPinRig(t)
	home := pinCreateHome(t)
	inside := filepath.Join(home, "projects")
	require.NoError(t, os.Mkdir(inside, 0o700))
	symlinkOrSkip(t, inside, filepath.Join(home, "p"))
	typed := filepath.Join(home, "p", "newdir")

	code, out := rig.create(typed, true, pinAsDashboard)
	require.Equal(t, http.StatusOK, code, out)
	assert.DirExists(t, filepath.Join(inside, "newdir"), "a link that stays inside the home folder is fine")
}

func TestPinFolderCreateWorksWhenTheHomeFolderIsALink(t *testing.T) {
	rig := newPinRig(t)
	realHome := t.TempDir()
	home := filepath.Join(t.TempDir(), "home")
	symlinkOrSkip(t, realHome, home)
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	typed := filepath.Join(home, "newdir")

	code, out := rig.create(typed, true, pinAsDashboard)
	require.Equal(t, http.StatusOK, code, out)
	assert.DirExists(t, filepath.Join(realHome, "newdir"), "a home folder reached through a link is still the home folder")
}
