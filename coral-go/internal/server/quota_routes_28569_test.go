package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Task #28569: a Claude capture file shows in POST /api/quota/refresh and the cached GET /api/quota (the empty case is in the quota package tests; the 3 s refresh floor keeps a forced read from bypassing the cache).
func TestQuotaRoutesAnswerFromTheCaptureFile(t *testing.T) {
	srv, ts := hubServer(t)
	get := func(method, path string) map[string]any {
		req, _ := http.NewRequest(method, ts.URL+path, strings.NewReader(""))
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
		require.Equal(t, "no-store", resp.Header.Get("Cache-Control"))
		var m map[string]any
		require.NoError(t, json.Unmarshal(body, &m))
		return m
	}
	dir := filepath.Join(srv.cfg.CoralDir(), "quota")
	require.NoError(t, os.MkdirAll(dir, 0o700))
	now := time.Now()
	capture := fmt.Sprintf(`{"as_of":%q,"five_hour":{"used_percentage":30,"resets_at":%d}}`, now.UTC().Format(time.RFC3339), now.Add(2*time.Hour).Unix())
	require.NoError(t, os.WriteFile(filepath.Join(dir, "claude_rate_limits.json"), []byte(capture), 0o600))
	m := get("POST", "/api/quota/refresh")
	require.EqualValues(t, 1, m["v"])
	getBody := get("GET", "/api/quota")
	require.Len(t, getBody["providers"], 1)
	ps := m["providers"].([]any)
	require.Len(t, ps, 1)
	p := ps[0].(map[string]any)
	require.Equal(t, "claude", p["provider"])
	require.InDelta(t, 0.30, p["windows"].([]any)[0].(map[string]any)["used_fraction"], 1e-9)
}
