package jsonl

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25670: a Pi session Coral launched is found under CORAL_DIR when CORAL_DATA_DIR is not set.
func TestPiTranscriptIsFoundUnderCoralDir(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CORAL_DATA_DIR", "")
	t.Setenv("CORAL_DIR", dir)
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(dir, "no-pi-home"))
	sessionDir := filepath.Join(dir, "pi-sessions", piTestSession)
	require.NoError(t, os.MkdirAll(sessionDir, 0o700))
	file := filepath.Join(sessionDir, "2026-10-29T19-44-35-010Z_x.jsonl")
	require.NoError(t, os.WriteFile(file, []byte("{}\n"), 0o600))
	assert.Equal(t, file, resolvePiTranscript(piTestSession))
}
