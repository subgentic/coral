package main

import (
	"encoding/json"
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
	assert.Equal(t, "main", got[1].Reached.OnBranch.Name)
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

	rel := write("d.yaml", "stages:\n  - key: approved\n  - key: on_release\n    reached: { on_branch: { of: release } }\n  - key: on_main\n    reached: { on_branch: main }\n")
	got, err = readStageList(rel)
	require.NoError(t, err)
	assert.Equal(t, "release", got[1].Reached.OnBranch.Of)
	raw, _ := json.Marshal(got)
	assert.Contains(t, string(raw), `"on_branch":{"of":"release"}`, "the server gets what the spec's file says")
	assert.Contains(t, string(raw), `"on_branch":"main"`)
	_, err = readStageList(write("e.yaml", "stages:\n  - key: approved\n  - key: x\n    reached: { on_branch: { of: tag } }\n"))
	assert.Error(t, err)
	def, err := readStageList("default")
	require.NoError(t, err)
	assert.NotNil(t, def)
	assert.Empty(t, def)
	_, err = readStageList(filepath.Join(dir, "missing.yaml"))
	assert.Error(t, err)
}

func TestStageListFileTakesMarkersAndNeeds(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stages.yaml")
	require.NoError(t, os.WriteFile(path, []byte("stages:\n  - key: approved\n  - key: merged\n    reached: { on_branch: main }\n    needs: [ { gate: batch } ]\n  - key: production\n    reached: { marker: prod }\n    needs: [ { ok: operator } ]\n"), 0o600))
	list, err := readStageList(path)
	require.NoError(t, err)
	b, err := json.Marshal(list)
	require.NoError(t, err)
	assert.JSONEq(t, `[{"key":"approved"},{"key":"merged","reached":{"on_branch":"main"},"needs":[{"gate":"batch"}]},{"key":"production","reached":{"marker":"prod"},"needs":[{"ok":"operator"}]}]`, string(b))
}
