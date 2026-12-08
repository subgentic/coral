package jsonl

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25031: the byte check finds a word that straddles two blocks, ignores case, and says no only when the word is not there.
func TestMayContainFindsAWordAcrossBlocks(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	body := strings.Repeat("x", scanBlock-4) + "RareNeedle" + strings.Repeat("y", scanBlock)
	require.NoError(t, os.WriteFile(path, []byte(body), 0o600))
	ctx := context.Background()
	assert.True(t, MayContain(ctx, path, "claude", []string{"rareneedle"}))
	assert.True(t, MayContain(ctx, path, "claude", nil))
	assert.False(t, MayContain(ctx, path, "claude", []string{"rareneedle", "absent"}))
}

func TestScanFileNumbersTurnsAsAWholeRead(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	var b strings.Builder
	for i := 0; i < 30000; i++ { // over one chunk
		fmt.Fprintf(&b, `{"type":"user","message":{"content":"turn %d %s"}}`+"\n", i, strings.Repeat("z", 100))
	}
	require.NoError(t, os.WriteFile(path, []byte(b.String()), 0o600))
	whole, _, err := ReadFromContext(context.Background(), path, "claude", 0)
	require.NoError(t, err)
	n := 0
	assert.True(t, ScanFile(context.Background(), path, "claude", func(i int, m map[string]any) bool {
		require.Equal(t, n, i)
		require.Equal(t, whole[i]["content"], m["content"])
		n++
		return true
	}))
	assert.Equal(t, len(whole), n)
}
