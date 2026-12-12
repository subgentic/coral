package main

import (
	"bytes"
	"flag"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
)

const openTestInstance = "0123456789abcdef0123456789abcdef"

// openDataDir is a data folder with a record of a running server (this test process stands for it) at addr.
func openDataDir(t *testing.T, addr string) string {
	t.Helper()
	dir := t.TempDir()
	if addr != "" {
		rec := strconv.Itoa(os.Getpid()) + "\n" + addr + "\n" + openTestInstance + "\n"
		require.NoError(t, os.WriteFile(filepath.Join(dir, config.ServerLockFile), []byte(rec), 0o600))
	}
	t.Setenv("CORAL_DATA_DIR", dir)
	for _, k := range []string{"CORAL_URL", "CORAL_HOST", "CORAL_PORT", "CORAL_DIR"} {
		t.Setenv(k, "")
	}
	return dir
}

// openFakeCoral answers /api/health as the server the record above names; it returns its address.
func openFakeCoral(t *testing.T) string {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"status":"ok","instance_id":"` + openTestInstance + `"}`))
	}))
	t.Cleanup(s.Close)
	return strings.Replace(s.URL, "127.0.0.1", "localhost", 1)
}

func openServerFor(t *testing.T, args ...string) (server string, code int, errOut string) {
	t.Helper()
	fs := flag.NewFlagSet("open", flag.ContinueOnError)
	base := fs.String("url", "http://localhost:8420", "")
	port := fs.Int("port", 0, "")
	home := fs.String("home", "", "")
	require.NoError(t, fs.Parse(args))
	var e bytes.Buffer
	server, _, code = openServer(fs, *base, *home, *port, &e)
	return server, code, e.String()
}

// Task #25965: a run with its own data folder signs in to that folder's Coral, and never to the one on the default port.
func TestOpenUsesTheServerOfTheDataFolder(t *testing.T) {
	addr := openFakeCoral(t)
	dir := openDataDir(t, addr)
	server, code, errOut := openServerFor(t)
	assert.Equal(t, 0, code, errOut)
	assert.Equal(t, addr, server)
	_ = dir
}

func TestOpenRefusesWhenTheDataFolderHasNoServer(t *testing.T) {
	dir := openDataDir(t, "")
	server, code, errOut := openServerFor(t)
	assert.Equal(t, exitCannotReach, code)
	assert.Empty(t, server, "no fall back to the default port")
	assert.Contains(t, errOut, dir)
	assert.Contains(t, errOut, "default port is not used")
}

func TestOpenRefusesAnInheritedCoralURLForAnotherDataFolder(t *testing.T) {
	dir := openDataDir(t, "")
	t.Setenv("CORAL_URL", "http://localhost:8420")
	server, code, errOut := openServerFor(t)
	assert.Equal(t, exitCannotReach, code)
	assert.Empty(t, server)
	assert.Contains(t, errOut, dir)
	assert.Contains(t, errOut, "8420")
}

func TestOpenRefusesAServerThatIsNotTheDataFoldersOwn(t *testing.T) {
	addr := openFakeCoral(t)
	openDataDir(t, addr)
	for _, args := range [][]string{{"--port", "8420"}, {"--url", "http://localhost:8420"}} {
		server, code, errOut := openServerFor(t, args...)
		assert.Equal(t, 2, code, args)
		assert.Empty(t, server, args)
		assert.Contains(t, errOut, "--port "+portOf(addr), args)
	}
	t.Setenv("CORAL_URL", "http://localhost:8420")
	_, code, _ := openServerFor(t)
	assert.Equal(t, 2, code, "an inherited CORAL_URL")
}

func TestOpenPortNamesTheServerOfTheDataFolder(t *testing.T) {
	addr := openFakeCoral(t)
	openDataDir(t, addr)
	u, err := url.Parse(addr)
	require.NoError(t, err)
	server, code, errOut := openServerFor(t, "--port", u.Port())
	assert.Equal(t, 0, code, errOut)
	assert.Equal(t, "http://localhost:"+u.Port(), server)
}
