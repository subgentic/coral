package routes

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/secretbox"
)

// The registry's own tests live in remoteroutes (task #25656). This is routes' copy of their rig, for the tests that stay here: the hub
// provisioner's, the proxy's and the logger's.

const routeSecret = "ROUTE-SECRET-API-KEY-abcdef"

// rsHandle is the registry handler with its store at hand, as the tests here read it.
type rsHandle struct {
	*RemoteServersHandler
	store *store.RemoteServerStore
}

type rsEnv struct {
	h      *rsHandle
	router chi.Router
	dir    string
	db     *store.DB
}

func newRSEnv(t *testing.T) *rsEnv {
	t.Helper()
	t.Setenv(secretbox.EnvKey, "")
	dir := t.TempDir()
	db, err := storetest.Open(t, filepath.Join(dir, "sessions.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	rs := NewRemoteServersHandler(db, config.Load(dir))
	h := &rsHandle{RemoteServersHandler: rs, store: rs.Store()}
	r := chi.NewRouter()
	r.Use(DebugRequestLogger)
	r.Get("/api/servers", h.List)
	r.Post("/api/servers", h.Add)
	r.Patch("/api/servers/{id}", h.Update)
	r.Delete("/api/servers/{id}", h.Delete)
	r.Post("/api/servers/{id}/test", h.Test)
	r.Post("/api/servers/{id}/reconnect", h.Reconnect)
	return &rsEnv{h: h, router: r, dir: dir, db: db}
}

func (e *rsEnv) do(method, path string, body any) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	if body != nil {
		json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	w := httptest.NewRecorder()
	e.router.ServeHTTP(w, req)
	return w
}

// fakeRemote requires a Bearer key even though it is on loopback, so a pass
// proves the hub sent the key rather than relying on any localhost bypass.
var rejectKeys atomic.Bool

func fakeRemote(t *testing.T, key string) *httptest.Server {
	t.Helper()
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if rejectKeys.Load() || r.URL.Path != "/api/health" || r.Header.Get("Authorization") != "Bearer "+key {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		w.Write([]byte(`{"status":"ok","version":"9.9.9"}`))
	}))
	t.Cleanup(ts.Close)
	return ts
}

func decode(t *testing.T, w *httptest.ResponseRecorder, v any) {
	t.Helper()
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), v))
}

// fakeSSHOnPath puts a bash script named ssh first on PATH: for `ssh ... -W host:port ...` it joins stdin and stdout to that address, as ssh would over the channel.
func fakeSSHOnPath(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake ssh is a bash script")
	}
	dir := t.TempDir()
	script := `#!/bin/bash
addr=""
while [ $# -gt 0 ]; do if [ "$1" = "-W" ]; then addr="$2"; fi; shift; done
host="${addr%:*}"; port="${addr##*:}"
exec 3<>"/dev/tcp/$host/$port" || exit 255
cat <&3 &
cat >&3
`
	require.NoError(t, os.WriteFile(filepath.Join(dir, "ssh"), []byte(script), 0o700))
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}
