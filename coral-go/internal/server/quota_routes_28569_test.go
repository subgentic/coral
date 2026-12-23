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
	t.Setenv("CODEX_HOME", t.TempDir()) // the quota route also reads the newest rollouts under CODEX_HOME: never a real ~/.codex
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

// Task #28758: with no Coral Codex agent live, the newest rollouts under CODEX_HOME still show Codex (the account's limits are the same for every Codex session), and a "prolite" plan is a subscription.
func TestQuotaRoutesShowCodexFromRecentRolloutsWithNoLiveAgent(t *testing.T) {
	_, ts := hubServer(t)
	now := time.Now().UTC()
	home := t.TempDir()
	day := filepath.Join(home, "sessions", now.Format("2006"), now.Format("01"), now.Format("02"))
	require.NoError(t, os.MkdirAll(day, 0o700))
	line := fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","info":{},"rate_limits":{"limit_id":"codex","primary":{"used_percent":37,"window_minutes":10080,"resets_at":%d},"secondary":null,"plan_type":"prolite"}}}`,
		now.Format(time.RFC3339), now.Add(60*time.Hour).Unix())
	require.NoError(t, os.WriteFile(filepath.Join(day, "rollout-"+now.Format("2006-01-02T15-04-05")+"-0000.jsonl"), []byte(line+"\n"), 0o600))
	t.Setenv("CODEX_HOME", home)
	req, _ := http.NewRequest("POST", ts.URL+"/api/quota/refresh", strings.NewReader(""))
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	var m map[string]any
	require.NoError(t, json.Unmarshal(body, &m))
	var codex map[string]any
	for _, p := range m["providers"].([]any) {
		if pm := p.(map[string]any); pm["provider"] == "codex" {
			codex = pm
		}
	}
	require.NotNil(t, codex, string(body))
	require.InDelta(t, 0.37, codex["windows"].([]any)[0].(map[string]any)["used_fraction"], 1e-9)
}
