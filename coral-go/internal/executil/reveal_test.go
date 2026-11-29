package executil

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRevealArgsPerOS(t *testing.T) {
	// Each case gets a path as that OS writes it, whatever computer the test runs on: Explorer needs the backslashes of a Windows path, Finder and xdg-open the slashes of a Unix one (the old table turned every case's path
	// into this computer's separators, so on Windows the darwin case expected "/a b/c.txt" of "\a b\c.txt", task #22451).
	cases := []struct {
		goos, label, path, name string
		args                    []string
	}{
		{"darwin", "Show in Finder", "/a b/c.txt", "open", []string{"-R", "/a b/c.txt"}},
		{"windows", "Show in Explorer", `C:\a b\c.txt`, "explorer", []string{`/select,C:\a b\c.txt`}},
		{"linux", "Show in folder", "/a b/c.txt", "xdg-open", []string{filepath.Dir("/a b/c.txt")}}, // the folder, in this computer's separators: xdg-open only ever runs on Linux
	}
	for _, c := range cases {
		name, args := revealArgs(c.goos, c.path)
		assert.Equal(t, c.name, name, c.goos)
		assert.Equal(t, c.args, args, c.goos)
		assert.Equal(t, c.label, revealLabel(c.goos))
	}
}

func TestRevealStartsOneProgramWithTheExactPathAndRefusesTheRest(t *testing.T) {
	var gotName string
	var gotArgs []string
	old := startReveal
	startReveal = func(name string, args []string) error { gotName, gotArgs = name, args; return nil }
	t.Cleanup(func() { startReveal = old })

	f := filepath.Join(t.TempDir(), "a file; rm -rf x.txt") // a shell would run the semicolon; an argument does not
	require.NoError(t, os.WriteFile(f, []byte("x"), 0o600))
	require.NoError(t, revealOn("darwin", f))
	assert.Equal(t, "open", gotName)
	assert.Equal(t, []string{"-R", f}, gotArgs, "the path is one argument")

	gotName = ""
	assert.Error(t, revealOn("darwin", f+".missing"), "a path that does not exist")
	assert.Error(t, revealOn("darwin", "relative/file.txt"), "a relative path")
	assert.Empty(t, gotName, "nothing started for a refused path")
}
