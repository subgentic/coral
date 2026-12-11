package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// task #25915: task amend takes the replacement body from a file (--body-file), as --body - takes it from standard input.
func TestTaskAmendTakesTheBodyFromAFile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "body.md")
	require.NoError(t, os.WriteFile(file, []byte("1. First.\n2. Second `code`.\n"), 0o600))
	srv := newRecordingServer(t)
	res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "amend", "7", "--revision", "1", "--reason", "new plan", "--body-file", file)
	require.Equal(t, 0, res.code, res.stderr)
	reqs := srv.requests()
	require.Len(t, reqs, 1)
	assert.True(t, strings.HasPrefix(reqs[0], "PATCH /api/board/team/tasks/7/amend {"), reqs[0])
	assert.Contains(t, reqs[0], `"body":"1. First.\n2. Second `+"`code`"+`.\n"`, "the file's text is the body, whole")
	assert.Contains(t, reqs[0], `"base_revision":1`)

	// from standard input
	srv = newRecordingServer(t)
	res = runBoardInput(t, srv.URL, subscribedDataDir(t, srv.URL), strings.NewReader("from stdin\n"), "task", "amend", "7", "--revision", "1", "--reason", "r", "--body-file", "-")
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, srv.requests()[0], `"body":"from stdin`)
}

// task #25915: a --body-file that cannot be used stops the command in words and sends nothing.
func TestTaskAmendBodyFileRefusals(t *testing.T) {
	dir := t.TempDir()
	empty := filepath.Join(dir, "empty.md")
	require.NoError(t, os.WriteFile(empty, []byte("  \n"), 0o600))
	big := filepath.Join(dir, "big.md")
	require.NoError(t, os.WriteFile(big, []byte(strings.Repeat("x", maxBodyFileBytes+1)), 0o600))
	for name, c := range map[string]struct {
		args []string
		want string
	}{
		"missing":         {[]string{"--body-file", filepath.Join(dir, "none.md")}, "Cannot read --body-file"},
		"empty":           {[]string{"--body-file", empty}, "is empty"},
		"too big":         {[]string{"--body-file", big}, "is over"},
		"with --body too": {[]string{"--body-file", empty, "--body", "x"}, "not both"},
	} {
		srv := newRecordingServer(t)
		args := append([]string{"task", "amend", "7", "--revision", "1", "--reason", "r"}, c.args...)
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), args...)
		assert.NotEqual(t, 0, res.code, name)
		assert.Contains(t, res.stderr, c.want, name)
		assert.Empty(t, srv.requests(), "%s: nothing is sent", name)
	}
}
