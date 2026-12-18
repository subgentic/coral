package routes

import (
	"bytes"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestServers_NoPlaintextInLogsOrDB(t *testing.T) {
	e := newRSEnv(t)
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(prev)
	old := slowRequestThreshold
	slowRequestThreshold = 0
	defer func() { slowRequestThreshold = old }()
	t.Setenv("CORAL_DEBUG", "1")

	remote := fakeRemote(t, routeSecret)
	w := e.do("POST", "/api/servers", map[string]any{"id": "ws", "url": remote.URL, "api_key": routeSecret, "allow_private": true})
	require.Equal(t, 201, w.Code)
	// Even if a client puts the key in the query string it must not be logged.
	req := httptest.NewRequest("GET", "/api/servers?api_key="+routeSecret, nil)
	e.router.ServeHTTP(httptest.NewRecorder(), req)
	e.do("POST", "/api/servers/ws/test", nil)

	assert.NotContains(t, logs.String(), routeSecret)
	assert.Contains(t, logs.String(), "slow request")
	assert.NotContains(t, logs.String(), "api_key", "the slow-request line carries the route, never the query (task #27649)")

	e.db.Exec("PRAGMA wal_checkpoint(FULL)")
	for _, f := range []string{"sessions.db", "sessions.db-wal"} {
		if b, err := os.ReadFile(filepath.Join(e.dir, f)); err == nil {
			assert.False(t, bytes.Contains(b, []byte(routeSecret)), f)
		}
	}
}

func TestRedactQuery(t *testing.T) {
	assert.Equal(t, "", RedactQuery(""))
	assert.Equal(t, "a=1", RedactQuery("a=1"))
	got := RedactQuery("a=1&api_key=SECRET&Token=T2")
	assert.NotContains(t, got, "SECRET")
	assert.NotContains(t, got, "T2")
	assert.Contains(t, got, "a=1")
}

// #3970 (Security's #3967 finding 3b): a sign-in link's login_token, and any *_token, *_key or
// *_secret name, is redacted from a logged query; other names are left as they are.
func TestRedactQueryCredentialNames(t *testing.T) {
	got := RedactQuery("login_token=LIVE&return_to=%2F&refresh_token=R&client_secret=S&Session_Key=K&page=2")
	for _, secret := range []string{"LIVE", "=R&", "=S&", "=K&"} {
		assert.NotContains(t, got+"&", secret)
	}
	assert.Contains(t, got, "page=2")
	assert.Contains(t, got, "return_to=%2F")
	for _, name := range []string{"login_token", "LOGIN_TOKEN", "id_token", "github_key", "hmac_secret", "api_key", "password"} {
		assert.True(t, credentialQueryName(name), name)
	}
	for _, name := range []string{"page", "return_to", "tokens", "keyword", "monkey", "secrets_count"} {
		assert.False(t, credentialQueryName(name), name)
	}
}
