package mountedcoral

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestStripDropsOnlyCoralAppsOnMountedVolumes(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("disk images are a macOS thing")
	}
	volumes := t.TempDir()
	prev := Volumes
	Volumes = []string{volumes}
	t.Cleanup(func() { Volumes = prev })
	require.NoError(t, os.Symlink("/", filepath.Join(volumes, "Macintosh HD")))

	app := func(root string) string { return filepath.Join(root, "Coral.app", "Contents", "MacOS") }
	keep := []string{
		"/Applications/Coral.app/Contents/MacOS",
		app(filepath.Join(volumes, "Macintosh HD", "Applications")), // the startup disk
		filepath.Join(volumes, "Work", "bin"),
		"/usr/bin",
	}
	path := strings.Join([]string{app(filepath.Join(volumes, "Coral")), keep[0], app(filepath.Join(volumes, "Coral 6")), keep[1], keep[2], keep[3]}, ":")
	assert.Equal(t, strings.Join(keep, ":"), Strip(path))

	t.Setenv("PATH", path)
	StripProcessPath()
	assert.Equal(t, strings.Join(keep, ":"), os.Getenv("PATH"))
}
