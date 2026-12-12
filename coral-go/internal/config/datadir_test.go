package config

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #3637: a new data folder is private (0700 on Unix); an existing one is left as it is.
func TestEnsureDataDirCreatesAPrivateFolder(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "coral-data")
	require.NoError(t, EnsureDataDir(dir))
	fi, err := os.Stat(dir)
	require.NoError(t, err)
	assert.True(t, fi.IsDir())
	if runtime.GOOS != "windows" {
		assert.Equal(t, os.FileMode(0o700), fi.Mode().Perm())
		existing := t.TempDir()
		require.NoError(t, os.Chmod(existing, 0o755))
		require.NoError(t, EnsureDataDir(existing))
		fi, _ = os.Stat(existing)
		assert.Equal(t, os.FileMode(0o755), fi.Mode().Perm(), "an existing folder is left as it is")
	}
	assert.Error(t, EnsureDataDir(""))
}

// #5698 (review of #96): a folder is tightened, with every file in it, only when it is Coral's own.
func TestLooksLikeCoralDataDir(t *testing.T) {
	mk := func(names ...string) string {
		dir := t.TempDir()
		for _, n := range names {
			require.NoError(t, os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o600))
		}
		return dir
	}
	for name, names := range map[string][]string{"empty": nil, "a database": {"sessions.db"}, "an old database": {"old.db"}, "the key": {"api-key", "notes.txt"}, "a wal": {"x.DB-WAL"}, "only the installer marker": {".eula-accepted"}, "a first start before any database": {"coral-server.lock", "coral.log", "tray.pid"}} {
		ok, _ := looksLikeCoralDataDir(mk(names...))
		assert.True(t, ok, name)
	}
	for name, names := range map[string][]string{"a project": {"main.go", "README.md"}, "documents": {"report.docx"}, "only a text file": {"notes.txt"}} {
		ok, other := looksLikeCoralDataDir(mk(names...))
		assert.False(t, ok, name)
		assert.NotEmpty(t, other, name)
	}
	ok, _ := looksLikeCoralDataDir(filepath.Join(t.TempDir(), "missing"))
	assert.False(t, ok, "a folder that cannot be read is not judged Coral's")
}

// A folder that never held Coral's data (empty, or only what the installer and a first start write before any database) is told apart
// from one that did: the first is tightened quietly, the second keeps the warning.
func TestHeldNoData(t *testing.T) {
	empty := t.TempDir()
	assert.True(t, heldNoData(empty), "empty")
	fresh := t.TempDir()
	for _, n := range []string{".eula-accepted", "Tray.log", "coral-server.lock"} {
		require.NoError(t, os.WriteFile(filepath.Join(fresh, n), []byte("x"), 0o600))
	}
	assert.True(t, heldNoData(fresh), "only the installer's marker and a first start's lock and logs")
	for _, n := range []string{"sessions.db", "messageboard.db-wal", "api-key", "cli-token", "session_tokens", ".db_key", "artifacts", "main.go"} {
		d := t.TempDir()
		require.NoError(t, os.WriteFile(filepath.Join(d, ".eula-accepted"), []byte("x"), 0o600))
		require.NoError(t, os.WriteFile(filepath.Join(d, n), []byte("x"), 0o600))
		assert.False(t, heldNoData(d), n)
	}
	assert.False(t, heldNoData(filepath.Join(t.TempDir(), "missing")), "a folder that cannot be read is data")
}

// The names that count as "nothing stored yet" are a strict subset of what marks a folder as Coral's.
func TestFreshStartNamesAreCoralDataNames(t *testing.T) {
	for n := range freshStartNames {
		assert.True(t, coralDataNames[n], n)
	}
	assert.Less(t, len(freshStartNames), len(coralDataNames))
}

// A name that is allowed as a file does not count when it is a folder (with files inside) or a link.
func TestHeldNoDataNeedsRegularFiles(t *testing.T) {
	sub := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(sub, "coral.log"), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(sub, "coral.log", "sessions.db"), []byte("x"), 0o600))
	assert.False(t, heldNoData(sub), "a folder named coral.log")

	empty := t.TempDir()
	require.NoError(t, os.Mkdir(filepath.Join(empty, "tray.log"), 0o700))
	assert.False(t, heldNoData(empty), "even an empty folder named tray.log")

	target := filepath.Join(t.TempDir(), "elsewhere")
	require.NoError(t, os.WriteFile(target, []byte("x"), 0o600))
	link := t.TempDir()
	if err := os.Symlink(target, filepath.Join(link, "app.log")); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	assert.False(t, heldNoData(link), "a link named app.log")
}
