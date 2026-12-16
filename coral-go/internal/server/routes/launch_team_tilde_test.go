package routes

import (
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// Task #25983: New team on another computer sends the folder as ~/Coral/<name>, because the Hub's own home folder means nothing there. The computer that runs the team reads ~ as ITS home folder.
func TestLaunchTeamReadsTildeAsThisComputersHome(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell-script stand-in CLIs")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	d := newDiscRig(t)

	body := firstTeamBody(home, at.Claude, "harbor-crew")
	body["working_dir"] = "~/Coral/harbor-crew"
	code, out := d.call(d.rig.h.LaunchTeam, http.MethodPost, "/api/sessions/launch-team", body, withKind(callerDashCookie))
	require.Equal(t, http.StatusOK, code, "%v", out)
	fi, err := os.Stat(filepath.Join(home, "Coral", "harbor-crew"))
	require.NoError(t, err, "~ is this computer's home folder: the team's folder is made there")
	assert.True(t, fi.IsDir())
	_, err = os.Stat(filepath.Join(".", "~"))
	assert.True(t, os.IsNotExist(err), "no folder named ~ is made")
}

// A bare ~ and a ~user are not rewritten the same way: only "~" and "~/" or "~\" start the home folder.
func TestExpandLaunchHome(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	assert.Equal(t, home, expandLaunchHome("~"))
	assert.Equal(t, filepath.Join(home, "Coral", "x"), expandLaunchHome("~/Coral/x"))
	assert.Equal(t, home, expandLaunchHome("~/"), "~/ is the home folder itself")
	assert.Equal(t, "~other/Coral", expandLaunchHome("~other/Coral"))
	assert.Equal(t, "~/../x", expandLaunchHome("~/../x"), "a path that climbs out of the home folder is not expanded")
	assert.Equal(t, filepath.Join(home, "x"), expandLaunchHome("~//x"))
	assert.Equal(t, "/abs/path", expandLaunchHome("/abs/path"))
	assert.Equal(t, "", expandLaunchHome(""))
}

// Task #27003: a ~ path that was not expanded is refused by the value typed. It is never resolved below Coral's own working folder, where "~/.." is that folder.
func TestLaunchRefusesAnUnexpandedHomePathByTheValueTyped(t *testing.T) {
	cwd, err := os.Getwd()
	require.NoError(t, err)
	for _, typed := range []string{"~/..", "~/../x"} {
		msg := launchDirError(typed)
		assert.Contains(t, msg, typed+" can't be a working folder", typed)
		assert.NotContains(t, msg, cwd, typed)
	}
	assert.Equal(t, "directory not found: ~/nosuch", launchDirError("~/nosuch"))

	d := newDiscRig(t)
	body := firstTeamBody(t.TempDir(), at.Claude, "harbor-crew")
	body["working_dir"] = "~/.."
	code, out := d.call(d.rig.h.LaunchTeam, http.MethodPost, "/api/sessions/launch-team", body, withKind(callerDashCookie))
	assert.Equal(t, http.StatusBadRequest, code, "%v", out)
	assert.Contains(t, out["error"], "stays inside the home folder")
}
