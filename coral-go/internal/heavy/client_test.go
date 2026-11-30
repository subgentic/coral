package heavy

import (
	"bytes"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #13750 (Security's MUST 2, sending side): the file list is git's own, minus symlinks that leave the worktree and secret-looking names, with caps; the ssh command line is fixed; the exit code is the wrapper's trailer.

func gitRepo(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	dir := t.TempDir()
	run := func(args ...string) {
		c := exec.Command("git", append([]string{"-C", dir, "-c", "user.email=t@t", "-c", "user.name=t"}, args...)...)
		out, err := c.CombinedOutput()
		require.NoError(t, err, string(out))
	}
	run("init", "-q")
	return dir
}

func put(t *testing.T, dir, name, body string) {
	t.Helper()
	p := filepath.Join(dir, name)
	require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
	require.NoError(t, os.WriteFile(p, []byte(body), 0o644))
}

func TestFileListIsGitsOwnMinusIgnoredFilesLinksOutAndSecrets(t *testing.T) {
	dir := gitRepo(t)
	put(t, dir, ".gitignore", "ignored.txt\nbuild/\n")
	put(t, dir, "src/main.go", "package main")
	put(t, dir, "untracked.txt", "new file, not added")
	put(t, dir, "ignored.txt", "ignored by git")
	put(t, dir, "build/out.bin", "ignored folder")
	put(t, dir, ".env", "SECRET=1")
	put(t, dir, ".env.local", "SECRET=2")
	put(t, dir, "deploy/server.pem", "-----")
	put(t, dir, "deploy/server.key", "-----")
	put(t, dir, "id_rsa", "-----")
	put(t, dir, "credentials.json", "{}")
	put(t, dir, "notes/my_token.txt", "tok")
	put(t, dir, "internal/background/token_poller.go", "package background") // a TRACKED source file whose name says token: it is needed to build
	put(t, dir, "scripts/credentials.sh", "echo secret")                     // the same words, untracked: skipped whatever the extension
	put(t, dir, "notes/token.md", "a token")
	put(t, dir, "tools/tokens.py", "TOKEN = 1")
	put(t, dir, "docs/credentials_flow.md", "# docs, tracked")
	put(t, dir, "docs/credentials_flow.md", "# docs")
	outside := t.TempDir()
	put(t, outside, "secret", "x")
	links := runtime.GOOS != "windows" // links need a privilege on Windows and git there does not make them; the wrapper is for a Mac or Linux client
	if links {
		require.NoError(t, os.Symlink(filepath.Join(outside, "secret"), filepath.Join(dir, "leaks")))
		require.NoError(t, os.Symlink("src/main.go", filepath.Join(dir, "inside")))
		require.NoError(t, os.Symlink("../../../../etc/passwd", filepath.Join(dir, "up")))
	}
	c := exec.Command("git", "-C", dir, "add", "src/main.go", ".gitignore", "internal/background/token_poller.go", "docs/credentials_flow.md")
	require.NoError(t, c.Run())

	fl, err := FileList(dir, ClientLimits{Files: 1000, Bytes: 1 << 20})
	require.NoError(t, err)
	var names []string
	for _, f := range fl.Send {
		names = append(names, f.Name)
	}
	assert.Contains(t, names, "src/main.go")
	assert.Contains(t, names, "untracked.txt", "untracked and not ignored: sent")
	assert.Contains(t, names, ".gitignore")
	if links {
		assert.Contains(t, names, "inside", "a link inside the worktree is kept")
	}
	assert.Contains(t, names, "internal/background/token_poller.go", "a TRACKED source file is not a secret because of its name")
	assert.Contains(t, names, "docs/credentials_flow.md", "nor is tracked text")
	for _, no := range []string{"scripts/credentials.sh", "notes/token.md", "tools/tokens.py", "ignored.txt", "build/out.bin", ".env", ".env.local", "deploy/server.pem", "deploy/server.key", "id_rsa", "credentials.json", "notes/my_token.txt", "leaks", "up"} {
		assert.NotContains(t, names, no, no)
	}
	var said []string
	for _, s := range fl.Skipped {
		said = append(said, s.Name+": "+s.Why)
	}
	joined := strings.Join(said, "\n")
	assert.Contains(t, joined, ".env: a name that looks like a secret")
	if links {
		assert.Contains(t, joined, "leaks: a link that leaves the worktree")
		assert.Contains(t, joined, "up: a link that leaves the worktree")
	}
	assert.NotContains(t, joined, "ignored.txt", "what git ignores is not even listed")
}

func TestFileListRefusesAWorktreeOverTheCapsAndSaysHowBigItIs(t *testing.T) {
	dir := gitRepo(t)
	put(t, dir, "a.txt", strings.Repeat("x", 600))
	put(t, dir, "b.txt", strings.Repeat("y", 600))
	_, err := FileList(dir, ClientLimits{Files: 1, Bytes: 1 << 20})
	require.ErrorIs(t, err, ErrTooBig)
	assert.Contains(t, err.Error(), "2 files")
	_, err = FileList(dir, ClientLimits{Files: 10, Bytes: 1000})
	require.ErrorIs(t, err, ErrTooBig)
	assert.Contains(t, err.Error(), "1200 bytes")
}

func TestSSHArgumentsAreFixedAndTheDestinationIsTheOperatorsAliasAfterDoubleDash(t *testing.T) {
	args, err := SSHArgs("coral-heavy-box")
	require.NoError(t, err)
	joined := strings.Join(args, " ")
	for _, want := range []string{"-T", "-a", "-x", "ControlMaster=no", "ControlPath=none", "BatchMode=yes", "StrictHostKeyChecking=yes", "ClearAllForwardings=yes", "ForwardAgent=no", "ForwardX11=no", "SendEnv=-*", "ServerAliveInterval=15"} {
		assert.Contains(t, joined, want)
	}
	require.GreaterOrEqual(t, len(args), 2)
	assert.Equal(t, []string{"--", "coral-heavy-box"}, args[len(args)-2:], "the destination comes last, after --")
	for _, bad := range []string{"", "-oProxyCommand=touch /tmp/x", "-x", "a b", "a;b", "host:22", "user@host", "Mini", strings.Repeat("a", 60)} {
		_, err := SSHArgs(bad)
		assert.Error(t, err, "%q", bad)
	}
}

func TestSlugOfAnAgentNameIsWhatTheWrapperAccepts(t *testing.T) {
	for in, want := range map[string]string{"Lead Developer": "lead-developer", "Data Science & Dashboarding": "data-science-dashboarding", "QA Reviewer 2": "qa-reviewer-2", "--weird--": "weird", "": "agent"} {
		got := Slug(in)
		assert.Equal(t, want, got, in)
		assert.True(t, ValidAgent(got), got)
	}
	assert.True(t, ValidAgent(Slug(strings.Repeat("x", 200))))
}

func TestSplitTrailerTellsTheCommandsExitCodeFromTheWrappersAndSSHs(t *testing.T) {
	var shown bytes.Buffer
	tr := &TrailerReader{W: &shown}
	_, _ = tr.Write([]byte("some stderr\n[coral-heavy] exit 7\n"))
	assert.Equal(t, "some stderr\n", shown.String(), "the trailer line is taken out of the output")
	assert.Equal(t, "exit 7", tr.Trailer())
	// a trailer split across writes, and a program that prints something that merely looks like one in the middle
	shown.Reset()
	tr = &TrailerReader{W: &shown}
	_, _ = tr.Write([]byte("[coral-heavy] exit 0 (said by the program)\nmore\n[coral-he"))
	_, _ = tr.Write([]byte("avy] killed: time cap\n"))
	assert.Equal(t, "killed: time cap", tr.Trailer(), "the LAST line is the wrapper's")
	// a forged trailer in the middle, more output after it, and the stream just ends (the connection dropped): the forged exit code is not believed
	tr = &TrailerReader{W: io.Discard}
	_, _ = tr.Write([]byte("[coral-heavy] exit 0 (forged)\nand then the program went on printing\n"))
	assert.Equal(t, "", tr.Trailer(), "a line that is not the last thing in the stream is not the wrapper's")
	// no trailer: ssh itself failed
	tr = &TrailerReader{W: io.Discard}
	_, _ = tr.Write([]byte("ssh: connect to host failed\n"))
	assert.Equal(t, "", tr.Trailer())
}

// #22503: an untracked file over the cap is left out (a 100+ MB video in the folder ended runs in a broken pipe); a tracked one of any size is sent.
func TestFileListLeavesOutALargeUntrackedFileButSendsATrackedOne(t *testing.T) {
	dir := gitRepo(t)
	big := strings.Repeat("x", UntrackedMaxBytes+1)
	put(t, dir, "tracked_big.bin", big)
	put(t, dir, "small.txt", "small")
	c := exec.Command("git", "-C", dir, "add", "tracked_big.bin")
	out, err := c.CombinedOutput()
	require.NoError(t, err, string(out))
	put(t, dir, "video.mp4", big)
	fs, err := FileList(dir, ClientLimits{Files: 100, Bytes: 100 << 20})
	require.NoError(t, err)
	var sent []string
	for _, e := range fs.Send {
		sent = append(sent, e.Name)
	}
	assert.ElementsMatch(t, []string{"tracked_big.bin", "small.txt"}, sent)
	require.Len(t, fs.Skipped, 1)
	assert.Equal(t, "video.mp4", fs.Skipped[0].Name)
	assert.Contains(t, fs.Skipped[0].Why, "untracked file over")
}

// #22503: a write that fails is the other end going away; it is not said to be a file that "changed while it was read" (that is a file that got shorter).
func TestWriteStreamNamesAFailedWriteAndAShortFileApart(t *testing.T) {
	dir := gitRepo(t)
	put(t, dir, "a.txt", strings.Repeat("hello world ", 400))
	fs, err := FileList(dir, ClientLimits{Files: 10, Bytes: 1 << 20})
	require.NoError(t, err)
	// the header write fails first; write to a buffer, then fail only the body
	err = WriteStream(&limitWriter{left: 1024}, Header{}, dir, fs)
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "changed while it was read")
	assert.Contains(t, err.Error(), "sending a.txt")
	put(t, dir, "a.txt", "hi") // shorter than the size listed
	err = WriteStream(io.Discard, Header{}, dir, fs)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "a.txt changed while it was read")
}

// limitWriter takes left bytes, then fails like a closed connection.
type limitWriter struct{ left int }

func (w *limitWriter) Write(p []byte) (int, error) {
	if len(p) > w.left {
		n := w.left
		w.left = 0
		return n, io.ErrClosedPipe
	}
	w.left -= len(p)
	return len(p), nil
}

// Task #22952: a tracked source file is never a secret by its name; the id_ rule is for the forgotten key.
func TestLooksSecretLeavesATrackedSourceFileAloneWhateverItsName(t *testing.T) {
	for _, c := range []struct {
		base    string
		tracked bool
		secret  bool
	}{
		{"id_test.go", true, false},    // internal/subagent/id_test.go: was silently left out of every remote run
		{"id_test.go", false, true},    // the same name untracked is the forgotten file the rule is for
		{"id_rsa", true, true},         // not source by extension: tracked or not, never sent
		{"id_ed25519.key", true, true}, // a key file stays a key
		{".env", true, true},
		{".env.md", true, true}, // .env is never sent, tracked source or text or not
		{".env.sh", true, true},
		{".env.local.go", true, true},
		{"server.pem", true, true},
		{"token_poller.go", true, false},
		{"credentials.json", true, true},
	} {
		assert.Equal(t, c.secret, looksSecret(c.base, c.tracked), "%s tracked=%v", c.base, c.tracked)
	}
}

func TestACommandThatNamesNodeOrNpmInstallsThePackagesFirstWhenTheLockIsShipped(t *testing.T) {
	with := FileSet{Send: []FileEntry{{Name: "tests/frontend/package-lock.json"}}}
	without := FileSet{Send: []FileEntry{{Name: "coral-go/go.mod"}}}
	for _, cmd := range []string{"node tests/frontend/run_cdp_suites.mjs --only x", "cd tests/frontend && npm run test:cloud", "export PATH=$PATH; npx playwright test"} {
		got := withNpmCi(cmd, with)
		assert.True(t, strings.HasPrefix(got, "([ -d tests/frontend/node_modules ] || (cd tests/frontend && npm ci --no-audit --no-fund --ignore-scripts)) && {\n"), cmd)
		assert.True(t, strings.HasSuffix(got, cmd+"\n}"), "the command is whole, after the install: %s", got)
		assert.Equal(t, cmd, withNpmCi(cmd, without), "no lock shipped: untouched")
	}
	for _, cmd := range []string{"go test ./...", "cd coral-go && go test -run NodeThing ./internal/x", "ls node_modules", "make test"} {
		assert.Equal(t, cmd, withNpmCi(cmd, with), "a command that names neither: untouched")
	}
}
