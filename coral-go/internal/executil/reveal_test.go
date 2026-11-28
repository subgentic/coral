package executil

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRevealArgsPerOS(t *testing.T) {
	cases := []struct {
		goos, label, name string
		args              []string
	}{
		{"darwin", "Show in Finder", "open", []string{"-R", "/a b/c.txt"}},
		{"windows", "Show in Explorer", "explorer", []string{"/select,/a b/c.txt"}},
		{"linux", "Show in folder", "xdg-open", []string{"/a b"}},
	}
	for _, c := range cases {
		name, args := revealArgs(c.goos, filepath.FromSlash("/a b/c.txt"))
		if c.goos == "windows" {
			args = []string{"/select," + filepath.FromSlash("/a b/c.txt")}
			c.args = args
		}
		if c.goos == "linux" {
			c.args = []string{filepath.FromSlash("/a b")}
		}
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
