package routes

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/dbcrypt"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28939 item 5.3: SetDatabaseSecurity answers the same caller checks as the other settings of this computer: never through Coral Hub, never another OS user, from the dashboard, as a person, with a JSON body. A refused call changes nothing.
func TestSetDatabaseSecurityAsksForTheDashboardAPersonAndJSON(t *testing.T) {
	dbcrypt.SetEffectiveMode("disabled")
	dir := t.TempDir()
	cfg := config.Load(dir)
	db, err := storetest.Open(t, filepath.Join(dir, "sessions.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	h := NewSystemHandler(db, cfg)
	peer := [2]bool{true, true}
	h.SetPeerCheck(func(*http.Request) (bool, bool) { return peer[0], peer[1] })
	r := chi.NewRouter()
	r.Put("/api/system/database-security", h.SetDatabaseSecurity)
	const body = `{"mode":"key_file"}`
	do := func(mod func(*http.Request) *http.Request) *httptest.ResponseRecorder {
		req := dashboardPut("/api/system/database-security", bytes.NewBufferString(body))
		if mod != nil {
			req = mod(req)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}
	untouched := func(why string) {
		_, err := os.Stat(filepath.Join(dir, dbcrypt.BootstrapName))
		assert.True(t, os.IsNotExist(err), "a refused call saved a mode: "+why)
	}
	header := func(k, v string) func(*http.Request) *http.Request {
		return func(r *http.Request) *http.Request { r.Header.Set(k, v); return r }
	}
	refused := []struct {
		why  string
		mod  func(*http.Request) *http.Request
		code int
		text string
	}{
		{"through Coral Hub", header(tunnel.ViaHeader, "1"), 403, "not through Coral Hub"},
		{"a page that is not the dashboard", header("Sec-Fetch-Site", "cross-site"), 403, "local_dashboard_required"},
		{"a bearer credential", header("Authorization", "Bearer k"), 403, "local_dashboard_required"},
		{"the command line", header(cloud.CLIAuthHeader, "sig"), 403, "local_dashboard_required"},
		{"not a person", func(r *http.Request) *http.Request {
			return r.WithContext(context.WithValue(r.Context(), callerKindKey{}, "agent"))
		}, 403, "operator_only"},
		{"no caller kind at all", func(r *http.Request) *http.Request { return r.WithContext(context.Background()) }, 403, "operator_only"},
		{"not JSON", header("Content-Type", "text/plain"), 400, "application/json"},
	}
	for _, c := range refused {
		rec := do(c.mod)
		assert.Equal(t, c.code, rec.Code, c.why+": "+rec.Body.String())
		if c.text != "" {
			assert.Contains(t, rec.Body.String(), c.text, c.why)
		}
		untouched(c.why)
	}
	peer = [2]bool{false, true} // another OS user
	rec := do(nil)
	assert.Equal(t, 403, rec.Code)
	assert.Contains(t, rec.Body.String(), "other_user")
	untouched("another user")
	peer = [2]bool{true, true}

	// the dashboard, as a person, with JSON, reaches the handler (a standard build answers 501 for an encryption mode it does not include)
	rec = do(nil)
	if dbcrypt.FeatureAvailable() {
		assert.Equal(t, 200, rec.Code, rec.Body.String())
	} else {
		assert.Equal(t, http.StatusNotImplemented, rec.Code, rec.Body.String())
		assert.Contains(t, rec.Body.String(), "encryption_unavailable")
	}
}

// Task #28939 item 5.3: the update switch is a person's on this computer: Coral Hub keeps its "local_only" answer, and a caller that is not a person (an agent) is refused with "operator_only" before anything is saved.
func TestSetAutoNeedsAPersonAndKeepsItsRefusalCodes(t *testing.T) {
	e := newRelaunchEnv(t)
	saved := 0
	e.h.SetSetting = func(context.Context, string, string) error { saved++; return nil }
	js := map[string]string{"Content-Type": "application/json"}

	code, out := e.setAuto(`{"auto": false}`, map[string]string{"Content-Type": "application/json", "X-Test-Not-A-Person": "1"})
	assert.Equal(t, 403, code)
	assert.Equal(t, "operator_only", out["code"], "%v", out)
	assert.Equal(t, 0, saved, "an agent changed the setting")

	code, out = e.setAuto(`{"auto": false}`, map[string]string{"Content-Type": "application/json", tunnel.ViaHeader: "1"})
	assert.Equal(t, 403, code)
	assert.Equal(t, "local_only", out["code"], "%v", out)

	code, _ = e.setAuto(`{"auto": false}`, map[string]string{})
	assert.Equal(t, 400, code, "not JSON")
	assert.Equal(t, 0, saved)

	code, _ = e.setAuto(`{"auto": false}`, js)
	assert.Equal(t, 200, code)
	assert.Equal(t, 1, saved)
}
