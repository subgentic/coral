package jsonl

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/transcriptlink"
)

func TestClaudeFolderHasConversations(t *testing.T) {
	base := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", base)
	wd := t.TempDir()
	assert.False(t, ClaudeFolderHasConversations(wd), "no folder")
	assert.False(t, ClaudeFolderHasConversations(""), "no directory")

	proj := filepath.Join(base, transcriptlink.ClaudeProjectDirName(wd))
	require.NoError(t, os.MkdirAll(filepath.Join(proj, "sub.jsonl"), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(proj, "notes.txt"), nil, 0o600))
	assert.False(t, ClaudeFolderHasConversations(wd), "a folder or other file is not a conversation")

	require.NoError(t, os.WriteFile(filepath.Join(proj, "a.jsonl"), nil, 0o600))
	assert.True(t, ClaudeFolderHasConversations(wd))

	other := t.TempDir()
	assert.False(t, ClaudeFolderHasConversations(other), "another directory's folder is its own")
}
