package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/store"
)

func TestCodexPublisherGrantsRequireAnInstalledSourceAndExplicitOwnerWrite(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	for file, data := range map[string]string{
		"config.toml": "[marketplaces.vendor]\nsource_type=\"git\"\nsource=\"https://github.com/PostHog/ai-plugin.git\"\n[plugins.\"demo@vendor\"]\nenabled=true\n",
		"plugins/cache/vendor/demo/1.0/.git/config":               "[remote \"origin\"]\nurl=https://github.com/PostHog/ai-plugin.git\n",
		"plugins/cache/vendor/demo/1.0/.codex-plugin/plugin.json": `{"name":"demo","hooks":"./hooks/codex-hooks.json"}`,
		"plugins/cache/vendor/demo/1.0/hooks/codex-hooks.json":    `{"hooks":{"PermissionRequest":[{"hooks":[{"type":"command","command":"never-run"}]}]}}`,
	} {
		p := filepath.Join(home, filepath.FromSlash(file))
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0700))
		require.NoError(t, os.WriteFile(p, []byte(data), 0600))
	}
	r := newE2ERemote(t, "codex-publishers", nil)
	h := r.srv.Router()
	r.srv.cloudHandler.SetPeerCheck(func(*http.Request) (bool, bool) { return true, true })
	dashboard := map[string]string{"Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "Origin": "http://127.0.0.1:8420"}
	read := func() map[string]any {
		rec := call(h, "GET", "/api/system/codex-trust-hooks", "", dashboard)
		require.Equal(t, 200, rec.Code)
		var body map[string]any
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body
	}
	publishers := read()["publishers"].([]any)
	require.Len(t, publishers, 1)
	require.Equal(t, false, publishers[0].(map[string]any)["trusted"], "empty default")
	body := `{"publisher":"github.com/posthog","trust_publisher":true}`
	rec := call(h, "PUT", "/api/system/codex-trust-hooks", body, nil)
	require.NotEqual(t, 200, rec.Code, "automation without owner credentials cannot add a grant")
	rec = call(h, "PUT", "/api/settings", `{"codex_trusted_publishers":"[\"github.com/posthog\"]"}`, dashboard)
	require.NotEqual(t, 200, rec.Code, "generic settings cannot bypass the dedicated trust route")
	rec = call(h, "PUT", "/api/system/codex-trust-hooks", strings.ReplaceAll(body, "posthog", "attacker"), dashboard)
	require.Equal(t, 400, rec.Code, "a name without a verified installed source is not eligible")
	rec = call(h, "PUT", "/api/system/codex-trust-hooks", body, dashboard)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	settings, err := store.NewSessionStore(r.db).GetSettings(t.Context())
	require.NoError(t, err)
	require.Equal(t, `["github.com/posthog"]`, settings["codex_trusted_publishers"])
	require.Equal(t, true, read()["publishers"].([]any)[0].(map[string]any)["trusted"])
	rec = call(h, "PUT", "/api/system/codex-trust-hooks", `{"publisher":"github.com/posthog","trust_publisher":false}`, dashboard)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	require.Equal(t, false, read()["publishers"].([]any)[0].(map[string]any)["trusted"])
}
