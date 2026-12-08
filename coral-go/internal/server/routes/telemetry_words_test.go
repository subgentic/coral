package routes

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Usage statistics are off until the person says yes (task #25263): only telemetry_consent yes turns them on in what the privacy view reports. A write of
// the old telemetry_enabled still says no with every word for off, a JSON false (stored "False"), off, 0 and no (#5129: "False" and "off" were read as
// on), so a script or site_docs' "coral-board settings set telemetry_enabled false" keeps working; its words for on are not a yes (an older dashboard
// sent on with every Save).
func TestTelemetrySettingIsOffForEveryWordForOff(t *testing.T) {
	server, _ := setupSystemTestServer(t)
	privacy := func() map[string]any {
		resp, err := http.Get(server.URL + "/api/system/privacy")
		require.NoError(t, err)
		defer resp.Body.Close()
		var out map[string]any
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
		return out
	}
	enabled := func() bool { return privacy()["telemetry_enabled"] == true }
	put := func(body string) {
		req, _ := http.NewRequest("PUT", server.URL+"/api/settings", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		resp.Body.Close()
		require.Equal(t, http.StatusOK, resp.StatusCode, body)
	}
	assert.False(t, enabled(), "off until a yes")
	assert.Equal(t, "", privacy()["telemetry_consent"], "not asked yet")
	put(`{"telemetry_consent":"yes"}`)
	assert.True(t, enabled(), "a yes turns it on")
	assert.Equal(t, "yes", privacy()["telemetry_consent"])
	put(`{"telemetry_consent":"no"}`)
	assert.False(t, enabled(), "a no turns it off")
	for _, off := range []string{`{"telemetry_enabled":false}`, `{"telemetry_enabled":"false"}`, `{"telemetry_enabled":"False"}`, `{"telemetry_enabled":"off"}`, `{"telemetry_enabled":"0"}`, `{"telemetry_enabled":"no"}`} {
		put(`{"telemetry_consent":"yes"}`)
		require.True(t, enabled(), "back on before "+off)
		put(off)
		assert.False(t, enabled(), off)
		assert.Equal(t, "no", privacy()["telemetry_consent"], off+" is a no")
	}
	for _, on := range []string{`{"telemetry_enabled":true}`, `{"telemetry_enabled":"true"}`, `{"telemetry_enabled":"yes"}`, `{"telemetry_enabled":"1"}`} {
		put(`{"telemetry_consent":"no"}`)
		put(on)
		assert.False(t, enabled(), on+" is not a yes")
	}
	put(`{"telemetry_consent":"yes","telemetry_enabled":false}`)
	assert.True(t, enabled(), "a write that names telemetry_consent wins over the old key")
}
