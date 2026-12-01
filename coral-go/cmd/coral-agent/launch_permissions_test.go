package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

// Task #23378: coral-agent launch --permission-mode M and repeatable --allow / --deny send the mode by name and the capabilities as a team file writes them; the server translates them per CLI and holds
// an agent's launch to its own. A launch that names none sends neither, as before.
func TestLaunchSendsThePermissionModeAndCapabilities(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/sessions/launch" {
			http.NotFound(w, r)
			return
		}
		b, _ := io.ReadAll(r.Body)
		got = nil
		_ = json.Unmarshal(b, &got)
		_, _ = w.Write([]byte(`{"ok":true,"session_name":"claude-x","agent_type":"claude","permission_mode":"plan"}`))
	}))
	defer srv.Close()
	old := serverURL
	serverURL = srv.URL
	defer func() { serverURL = old }()
	dir := t.TempDir()

	cmdLaunch([]string{dir, "--name", "Helper", "--permission-mode", "plan", "--allow", "file_read", "--allow", "shell:npm *", "--deny", "git_write"})
	if got["permission_mode"] != "plan" {
		t.Fatalf("permission_mode: %v", got["permission_mode"])
	}
	caps, _ := got["capabilities"].(map[string]any)
	if !reflect.DeepEqual(caps["allow"], []any{"file_read", "shell:npm *"}) || !reflect.DeepEqual(caps["deny"], []any{"git_write"}) {
		t.Fatalf("capabilities, each repeat in order: %v", got["capabilities"])
	}

	cmdLaunch([]string{dir, "--name", "Plain"})
	if _, ok := got["permission_mode"]; ok {
		t.Fatalf("no --permission-mode sends no mode: %v", got)
	}
	if _, ok := got["capabilities"]; ok {
		t.Fatalf("no --allow or --deny sends no capabilities (the default, or the caller's, applies): %v", got)
	}
}
