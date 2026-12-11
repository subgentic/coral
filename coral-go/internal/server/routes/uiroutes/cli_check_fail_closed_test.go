package uiroutes

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
)

// The theme generator picks a CLI the way launch does: a configured path is used, a configured path that cannot be run skips
// that CLI (it is never swapped for the one on PATH), and only a CLI with nothing configured is looked up on PATH (#4354).
func TestThemeCLIHonoursConfiguredPaths(t *testing.T) {
	marker := pathCLI(t) // a claude on PATH that records that it ran
	t.Run("configured and runnable", func(t *testing.T) {
		mine := filepath.Join(t.TempDir(), "my-claude")
		require.NoError(t, os.WriteFile(mine, []byte("#!/bin/sh\nexit 0\n"), 0o755))
		p, _ := resolveThemeCLI(map[string]string{agent.CLIPathSettingKey(at.Claude): mine}, "claude")
		assert.Equal(t, mine, p)
	})
	t.Run("configured but missing: not the PATH one", func(t *testing.T) {
		gone := filepath.Join(t.TempDir(), "gone", "claude")
		p, _ := resolveThemeCLI(map[string]string{agent.CLIPathSettingKey(at.Claude): gone}, "claude")
		if p != "" {
			// another CLI with nothing configured may be offered, never the configured claude's PATH stand-in
			assert.NotEqual(t, filepath.Base(p), "claude", "the claude on PATH was chosen over the configured path")
		}
	})
	t.Run("nothing configured: PATH as before", func(t *testing.T) {
		p, args := resolveThemeCLI(map[string]string{}, "claude")
		assert.Equal(t, "claude", filepath.Base(p))
		assert.Contains(t, args, "--print")
	})
	_, err := os.Stat(marker)
	assert.True(t, os.IsNotExist(err), "resolving a CLI never runs it")
}
