package routes

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28182: Open folder creates a folder that is not there yet, when the person asks (create: true), then pins it. The folder is made by the same one-level mkdir
// New team's typed folder uses (createChosenFolder), only inside the home folder, only for a person at this computer.

func (p *pinRig) create(path string, create bool, hdr map[string]string) (int, map[string]any) {
	p.t.Helper()
	b, _ := json.Marshal(map[string]any{"path": path, "create": create})
	req, err := http.NewRequest(http.MethodPost, p.srv.URL+"/api/pinned-folders", bytes.NewReader(b))
	require.NoError(p.t, err)
	req.Header.Set("Content-Type", "application/json")
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(p.t, err)
	defer resp.Body.Close()
	out := map[string]any{}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func pinCreateHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	return home
}

func TestPinFolderSaysAMissingFolderCanBeMade(t *testing.T) {
	rig := newPinRig(t)
	home := pinCreateHome(t)
	want := filepath.Join(home, "new-project")
	code, out := rig.create(want, false, pinAsDashboard)
	assert.Equal(t, http.StatusBadRequest, code, out)
	assert.Equal(t, true, out["missing"], "the answer says the folder is not there, so the dialog can offer to create it: %v", out)
	assert.Equal(t, want, out["path"], "and names the full path it would make")
	assert.NoDirExists(t, want, "nothing is made without create")
	assert.Empty(t, rig.list())

	// a path whose parent is not there either is missing too, but it is not one Coral makes: no offer
	code, out = rig.create(filepath.Join(home, "no-parent", "x"), false, pinAsDashboard)
	assert.Equal(t, http.StatusBadRequest, code)
	assert.NotEqual(t, true, out["missing"], "one folder is made, never its parents: %v", out)
}

func TestPinFolderCreatesTheFolderThenPinsIt(t *testing.T) {
	rig := newPinRig(t)
	home := pinCreateHome(t)
	want := filepath.Join(home, "new-project")
	code, out := rig.create(want, true, pinAsDashboard)
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, want, out["path"])
	assert.Equal(t, true, out["exists"])
	fi, err := os.Lstat(want)
	require.NoError(t, err)
	assert.True(t, fi.IsDir(), "a plain folder")
	if runtime.GOOS != "windows" {
		assert.Equal(t, os.FileMode(0o700), fi.Mode().Perm(), "made as New team's typed folder is: the owner only")
	}
	assert.NoDirExists(t, filepath.Join(want, ".git"), "Open folder only makes the folder: no git")
	got := rig.list()
	require.Len(t, got, 1)
	assert.Equal(t, want, got[0]["path"])

	// ~ works as it does for pinning
	code, out = rig.create("~/second", true, pinAsDashboard)
	require.Equal(t, http.StatusOK, code, out)
	assert.DirExists(t, filepath.Join(home, "second"))

	// create on a folder that is there pins it as before
	code, out = rig.create(want, true, pinAsDashboard)
	require.Equal(t, http.StatusOK, code, out)
	assert.Len(t, rig.list(), 2)
}

func TestPinFolderCreateRefusals(t *testing.T) {
	rig := newPinRig(t)
	home := pinCreateHome(t)
	outside := filepath.Join(t.TempDir(), "outside")
	file := filepath.Join(home, "a-file")
	require.NoError(t, os.WriteFile(file, []byte("x"), 0o600))
	require.NoError(t, os.Mkdir(filepath.Join(home, "real"), 0o700))
	for name, path := range map[string]string{
		"outside the home folder":      outside,
		"the parent is not there":      filepath.Join(home, "a", "b"),
		"a .. that climbs out of home": "~/../escaped",
		"a .. inside the typed path":   filepath.Join(home, "real") + string(filepath.Separator) + ".." + string(filepath.Separator) + "made-by-dots",
		"a relative path":              "relative-dir",
		"a file is there":              file,
		"a name Coral does not make":   filepath.Join(home, "bad name?"),
		"under a file":                 filepath.Join(file, "x"),
	} {
		code, out := rig.create(path, true, pinAsDashboard)
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", name, out)
		assert.NotEmpty(t, out["error"], name)
	}
	assert.NoDirExists(t, outside)
	assert.NoDirExists(t, filepath.Join(home, "a"))
	assert.NoDirExists(t, filepath.Join(filepath.Dir(home), "escaped"))
	assert.NoDirExists(t, filepath.Join(home, "made-by-dots"))
	assert.NoDirExists(t, filepath.Join(home, "bad name?"))
	assert.Empty(t, rig.list(), "nothing pinned")

	if runtime.GOOS != "windows" { // a link where the folder would go is not followed or replaced
		target := t.TempDir()
		link := filepath.Join(home, "link")
		require.NoError(t, os.Symlink(filepath.Join(target, "gone"), link))
		code, out := rig.create(link, true, pinAsDashboard)
		assert.Equal(t, http.StatusBadRequest, code, out)
		assert.NoDirExists(t, filepath.Join(target, "gone"))
	}

	// an agent's token may not make folders (it is refused before anything, as pinning is)
	code, out := rig.create(filepath.Join(home, "by-agent"), true, map[string]string{testAgentHeader: "s1"})
	assert.Equal(t, http.StatusForbidden, code, out)
	assert.NoDirExists(t, filepath.Join(home, "by-agent"))
}
