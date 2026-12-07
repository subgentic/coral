package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Queues slice 8 (task #24849): templates, create with --set, apply and check from a file. The CLI sends the document; the server says what it means.
func TestQueuesCreateApplyAndCheckSendTheDocumentAndPrintWhatItMeans(t *testing.T) {
	type call struct {
		Method, URI string
		Body        map[string]any
	}
	var got []call
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c := call{Method: r.Method, URI: r.URL.RequestURI()}
		if b, _ := io.ReadAll(r.Body); len(b) > 0 {
			require.NoError(t, json.Unmarshal(b, &c.Body))
		}
		got = append(got, c)
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/queues/templates" {
			_, _ = w.Write([]byte(`{"templates":[{"id":"test-servers","type":"resources","title":"Test servers","line":"ports","ready":true,"doc":{"name":"test-servers","type":"resources","limits":{"slots":4,"lease":"30m"}}},` +
				`{"id":"merges","type":"deploys","title":"Merges","line":"stages","ready":true,"needs":["repo"],"doc":{"name":"merges","type":"deploys"}},` +
				`{"id":"daily-tokens","type":"spend","title":"Daily token budget","line":"tokens","ready":false,"later":"Spend comes with a later Coral","doc":{"name":"daily-tokens","type":"spend"}}]}`))
			return
		}
		check := r.URL.Query().Get("check") == "1"
		_ = json.NewEncoder(w).Encode(map[string]any{"name": "ts", "type": "resources", "exists": true, "applied": !check, "changes": []string{"limits.slots"}, "meaning": "3 slots; a lease of 30 min"})
	}))
	defer srv.Close()
	old := serverURL
	serverURL = srv.URL
	defer func() { serverURL = old }()

	out := captureStdout(t, func() { runQueues(t, "templates") })
	assert.Contains(t, out, "Resources\n  test-servers")
	assert.Contains(t, out, "merges               Merges: stages (needs --set repo=…)")
	assert.Contains(t, out, "(not yet: Spend comes with a later Coral)")

	got = nil
	out = captureStdout(t, func() {
		runQueues(t, "create", "--template", "test-servers", "--name", "ts", "--set", "limits.slots=3", "--set", "members=[a, b]")
	})
	require.Len(t, got, 2)
	assert.Equal(t, "PUT", got[1].Method)
	assert.Equal(t, "/api/queues/ts", got[1].URI)
	doc := got[1].Body["queue"].(map[string]any)
	assert.Equal(t, "ts", doc["name"])
	assert.Equal(t, map[string]any{"slots": float64(3), "lease": "30m"}, doc["limits"], "--set changes one part and keeps the rest")
	assert.Equal(t, []any{"a", "b"}, doc["members"], "a --set value is read as YAML")
	assert.Contains(t, out, "Changed ts (resources): limits.slots\n  3 slots; a lease of 30 min\n  coral-board queues show ts")

	require.Equal(t, 1, runQueuesExit(t, "create", "--template", "daily-tokens", "--name", "d"), "a template of a later Coral is refused")
	require.Equal(t, 1, runQueuesExit(t, "create", "--template", "nope", "--name", "d"))
	require.Equal(t, 1, runQueuesExit(t, "create", "--template", "test-servers", "--name", "d", "--set", "noequals"))

	f := filepath.Join(t.TempDir(), "q.yaml")
	require.NoError(t, os.WriteFile(f, []byte("queue:\n  name: ts\n  type: resources\n  limits: { slots: 3, lease: 30m }\n  handouts:\n    port: { range: 8450-8479, each: 10 }\n"), 0o600))
	got = nil
	out = captureStdout(t, func() { runQueues(t, "check", "-f", f) })
	require.Len(t, got, 1)
	assert.Equal(t, "/api/queues/ts?check=1", got[0].URI, "check asks the server and changes nothing")
	assert.Equal(t, map[string]any{"range": "8450-8479", "each": float64(10)}, got[0].Body["queue"].(map[string]any)["handouts"].(map[string]any)["port"], "the YAML is sent as it is written")
	assert.Contains(t, out, "ts (resources) would change: limits.slots")
	got = nil
	captureStdout(t, func() { runQueues(t, "apply", "-f", f) })
	assert.Equal(t, "/api/queues/ts", got[0].URI)
	require.Equal(t, 1, runQueuesExit(t, "apply"), "apply needs a file")
	noName := filepath.Join(t.TempDir(), "n.yaml")
	require.NoError(t, os.WriteFile(noName, []byte("queue:\n  type: resources\n"), 0o600))
	require.Equal(t, 1, runQueuesExit(t, "check", "-f", noName))
}
