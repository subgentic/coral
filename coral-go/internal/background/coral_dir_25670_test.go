package background

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25670: the token poller finds a Pi session under CORAL_DIR when CORAL_DATA_DIR is not set.
func TestPiSessionPathIsFoundUnderCoralDir(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CORAL_DATA_DIR", "")
	t.Setenv("CORAL_DIR", dir)
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(dir, "no-pi-home"))
	const id = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"
	sessionDir := filepath.Join(dir, "pi-sessions", id)
	require.NoError(t, os.MkdirAll(sessionDir, 0o700))
	file := filepath.Join(sessionDir, "a.jsonl")
	require.NoError(t, os.WriteFile(file, []byte("{}\n"), 0o600))
	assert.Equal(t, file, resolvePiSessionPath(id))
}
