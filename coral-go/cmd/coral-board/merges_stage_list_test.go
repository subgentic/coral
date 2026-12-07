package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestReadStageListTakesTheListOrAMapAndRefusesWhatComesLater(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) string {
		p := filepath.Join(dir, name)
		require.NoError(t, os.WriteFile(p, []byte(body), 0o644))
		return p
	}
	wrapped := write("a.yaml", "stages:\n  - key: approved\n    word: Ready\n  - key: merged\n    reached: { on_branch: main }\n  - key: tagged\n    reached: { in_tag: \"v*\" }\n    group: true\n")
	got, err := readStageList(wrapped)
	require.NoError(t, err)
	require.Len(t, got, 3)
	assert.Equal(t, "Ready", got[0].Word)
	assert.Equal(t, "main", got[1].Reached.OnBranch)
	assert.True(t, got[2].Group)

	bare := write("b.json", `[{"key":"approved"},{"key":"m","reached":{"on_branch":"main"}}]`)
	got, err = readStageList(bare)
	require.NoError(t, err)
	assert.Len(t, got, 2)

	withURL := write("u.yaml", "stages:\n  - key: approved\n  - key: production\n    reached: { url: \"https://shop.example/version\", holds: commit }\n")
	got, err = readStageList(withURL)
	require.NoError(t, err, "the url check is taken (slice 13)")
	assert.Equal(t, "https://shop.example/version", got[1].Reached.URL)
	assert.Equal(t, "commit", got[1].Reached.Holds)

	for _, later := range []string{"reached: { marker: staging }", "reached: { on_branch: main }\n    needs: [ { ok: operator } ]"} {
		_, err = readStageList(write("c.yaml", "stages:\n  - key: approved\n  - key: x\n    "+later+"\n"))
		require.Error(t, err, later)
		assert.Contains(t, err.Error(), "later slice")
	}
	def, err := readStageList("default")
	require.NoError(t, err)
	assert.NotNil(t, def)
	assert.Empty(t, def)
	_, err = readStageList(filepath.Join(dir, "missing.yaml"))
	assert.Error(t, err)
}
