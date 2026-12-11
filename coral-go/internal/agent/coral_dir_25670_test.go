package agent

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
)

// #25670: the data folder is CORAL_DATA_DIR, else CORAL_DIR, else ~/.coral, for the Hermes and Pi paths as for everything else.
func TestHermesAndPiPathsHonourCoralDir(t *testing.T) {
	alias, own := t.TempDir(), t.TempDir()

	t.Setenv("CORAL_DATA_DIR", "")
	t.Setenv("CORAL_DIR", alias)
	assert.Equal(t, alias, hermesDataDir(LaunchParams{}), "CORAL_DIR alone")
	assert.Equal(t, filepath.Join(alias, "pi-sessions"), (&PiAgent{}).HistoryBasePath(), "CORAL_DIR alone")

	t.Setenv("CORAL_DATA_DIR", own)
	assert.Equal(t, own, hermesDataDir(LaunchParams{}), "CORAL_DATA_DIR wins")
	assert.Equal(t, filepath.Join(own, "pi-sessions"), (&PiAgent{}).HistoryBasePath(), "CORAL_DATA_DIR wins")

	assert.Equal(t, "/launch/dir", hermesDataDir(LaunchParams{CoralDir: "/launch/dir"}), "the launch's own folder wins over both")

	t.Setenv("CORAL_DATA_DIR", "")
	t.Setenv("CORAL_DIR", "")
	t.Setenv("HOME", own)
	t.Setenv("USERPROFILE", own)
	assert.Equal(t, filepath.Join(own, ".coral"), hermesDataDir(LaunchParams{}), "neither: ~/.coral")
}
