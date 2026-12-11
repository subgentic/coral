package uiroutes

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
)

// Copies of routes' CLI test helpers (cli_check_fail_closed_test.go, launch_cli_missing_test.go) for the theme tests (task #25656).

// pathCLI puts a "claude" on PATH that records that it ran (the operator's real CLI, in the test's words), and returns the marker.
func pathCLI(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell-script fake binary")
	}
	dir := t.TempDir()
	marker := filepath.Join(t.TempDir(), "ran")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "claude"), []byte("#!/bin/sh\necho ran >> '"+marker+"'\necho 9.9.9 (Claude Code)\n"), 0o755))
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", dir+string(os.PathListSeparator)+"/usr/bin"+string(os.PathListSeparator)+"/bin")
	return marker
}

// noSystemCLIs makes the system install folders (CommonSystemBinDirs: /usr/local/bin and the like) empty for this test, so a CLI installed on the machine running the
// tests is not found by a test of "nothing is installed" (#479: a developer's WSL with claude in /usr/local/bin; a clean CI image has none there). The test's own
// PATH and HOME already hide the rest.
func noSystemCLIs(t *testing.T) {
	t.Helper()
	prev := agent.CommonSystemBinDirs
	agent.CommonSystemBinDirs = func() []string { return nil }
	t.Cleanup(func() { agent.CommonSystemBinDirs = prev })
}
