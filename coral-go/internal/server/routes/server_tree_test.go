package routes

import (
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The "every file in this folder" census and lint tests (#25456) read the whole internal/server tree, not only this folder. They were written against this
// folder alone, so when code is split out of routes into another folder of the tree they would check part of the code and still pass. serverTreeGoFiles and
// serverTreeTestFiles give them every .go file under internal/server (this folder, the server package one level up, and any folder below either), named
// relative to this folder: "x.go" for a file here, "../x.go" for the server package, "../sub/x.go" for a folder below it. A name here is the same as before.

// serverTreeRoot is internal/server, from this folder.
const serverTreeRoot = ".."

// serverTreeGoFiles is every .go file (tests included) of the tree.
func serverTreeGoFiles() ([]string, error) {
	return treeNames(goFilesUnder(serverTreeRoot, ".", false))
}

// serverTreeTestFiles is every _test.go file of the tree.
func serverTreeTestFiles() ([]string, error) {
	return treeNames(goFilesUnder(serverTreeRoot, ".", true))
}

// treeNames names this folder's own files plainly ("x.go", not "../routes/x.go"), so a name in a census list is the one it had when only this folder was read.
func treeNames(files []string, err error) ([]string, error) {
	for i, f := range files {
		files[i] = strings.TrimPrefix(f, "../routes/")
	}
	sort.Strings(files)
	return files, err
}

// goFilesUnder walks root and returns its .go files (only the _test.go ones when testsOnly), sorted, each named relative to home (root's descendant that
// the names are relative to), with the walk's "./" removed. A folder named testdata, or one that starts with "." or "_", holds no source of the tree (the
// go tool skips them too).
func goFilesUnder(root, home string, testsOnly bool) ([]string, error) {
	var out []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if path != root && (d.Name() == "testdata" || strings.HasPrefix(d.Name(), ".") || strings.HasPrefix(d.Name(), "_")) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || (testsOnly && !strings.HasSuffix(path, "_test.go")) {
			return nil
		}
		rel, rerr := filepath.Rel(home, path)
		if rerr != nil {
			return rerr
		}
		out = append(out, filepath.ToSlash(rel))
		return nil
	})
	sort.Strings(out)
	return out, err
}

// The helper reaches a file in a folder below the tree, and the server package above this folder, and names a file of this folder as before.
func TestServerTreeFilesReachEveryFolder(t *testing.T) {
	files, err := serverTreeGoFiles()
	require.NoError(t, err)
	assert.Contains(t, files, "dropbox.go", "this folder's own file keeps its plain name")
	assert.Contains(t, files, "../router.go", "the server package's file is named through its folder")
	tests, err := serverTreeTestFiles()
	require.NoError(t, err)
	assert.Contains(t, tests, "server_tree_test.go")
	for _, f := range tests {
		assert.True(t, strings.HasSuffix(f, "_test.go"), f)
	}

	// a tree shaped like internal/server after a split: a file below a folder is found, testdata and dot folders are not
	root := t.TempDir()
	for _, p := range []string{"a.go", "a_test.go", "sub/b.go", "sub/deeper/c.go", "testdata/d.go", ".hidden/e.go", "_skip/f.go", "sub/notgo.txt"} {
		require.NoError(t, os.MkdirAll(filepath.Join(root, filepath.Dir(p)), 0o755))
		require.NoError(t, os.WriteFile(filepath.Join(root, p), []byte("package x\n"), 0o644))
	}
	got, err := goFilesUnder(root, root, false)
	require.NoError(t, err)
	assert.Equal(t, []string{"a.go", "a_test.go", "sub/b.go", "sub/deeper/c.go"}, got)
	got, err = goFilesUnder(root, root, true)
	require.NoError(t, err)
	assert.Equal(t, []string{"a_test.go"}, got)
}
