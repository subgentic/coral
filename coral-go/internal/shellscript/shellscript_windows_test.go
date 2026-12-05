//go:build windows

package shellscript

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// gitSh is Git for Windows' sh.exe, from git on PATH (<root>\cmd\git.exe or <root>\mingw64\bin\git.exe), else an sh on PATH.
func gitSh(t *testing.T) string {
	t.Helper()
	if git, err := exec.LookPath("git"); err == nil {
		for dir := filepath.Dir(git); filepath.Dir(dir) != dir; dir = filepath.Dir(dir) {
			if p := filepath.Join(dir, "usr", "bin", "sh.exe"); fileExists(p) {
				return p
			}
		}
	}
	if p, err := exec.LookPath("sh"); err == nil {
		return p
	}
	t.Skip("no sh: install Git for Windows")
	return ""
}

func fileExists(p string) bool { _, err := os.Stat(p); return err == nil }

// #639/#640: the script reaches sh as written, by POSIX rules (sh -c from Go lost a backslash before a quote), with stdin passed through, even from a temp
// folder with a space, an apostrophe and brackets in its name.
func TestTheScriptRunsAsWritten(t *testing.T) {
	tmp := filepath.Join(t.TempDir(), "it's a [tmp] dir")
	require.NoError(t, os.MkdirAll(tmp, 0o700))
	t.Setenv("TMP", tmp)
	t.Setenv("TEMP", tmp)
	cmd, done, _, err := Command(context.Background(), gitSh(t), `printf '%s|' \'x 'a\b' "c\\d" \\'e' "f'g"; read -r line; printf '%s' "$line"`)
	require.NoError(t, err)
	defer done()
	cmd.Stdin = strings.NewReader("from stdin\n")
	out, err := cmd.Output()
	require.NoError(t, err)
	assert.Equal(t, `'x|a\b|c\d|\e|f'g|from stdin`, string(out))
}

// #639 review: while the shell runs it, the script file can be read (by the shell) but not changed, renamed or deleted by another process.
func TestTheScriptCannotBeChangedWhileItRuns(t *testing.T) {
	t.Setenv("TMP", t.TempDir())
	cmd, done, scrub, err := Command(context.Background(), gitSh(t), "echo hi")
	require.NoError(t, err)
	path := cmd.Args[1]
	assert.True(t, strings.HasSuffix(path, ".sh"), path)

	w, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	if err == nil {
		w.Close()
	}
	assert.Error(t, err, "another writer is refused")
	assert.Error(t, os.Rename(path, path+".x"), "a rename is refused")
	assert.Error(t, os.Remove(path), "a delete is refused")
	r, err := os.Open(path)
	require.NoError(t, err, "a reader is allowed")
	r.Close()

	out, err := cmd.Output()
	require.NoError(t, err)
	assert.Equal(t, "hi\n", string(out))
	assert.Equal(t, "step.sh: x", scrub(path+": x"))
	assert.Equal(t, "step.sh: x", scrub(filepath.FromSlash(path)+": x"))

	done()
	assert.NoFileExists(t, path)
}
