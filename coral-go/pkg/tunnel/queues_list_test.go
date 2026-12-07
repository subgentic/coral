package tunnel

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #24848: only the summary list crosses the Hub; detail and mutation routes stay closed.
func TestQueuesHubReadOnlyList(t *testing.T) {
	for _, query := range []string{"", "type=resources", "type=deploys"} {
		assert.Equal(t, TierView, Classify(http.MethodGet, "/api/queues", query))
	}
	assert.Equal(t, TierNever, Classify(http.MethodGet, "/api/queues", "repo=/private/path"))
	pattern, mode := OwnerRoute(http.MethodGet, "/api/queues")
	assert.Equal(t, "/api/queues", pattern)
	assert.Equal(t, OwnerRefuse, mode)
	assert.True(t, redactsRoute(http.MethodGet, "/api/queues"))
	for _, path := range []string{"/api/queues", "/api/queues/heavy", "/api/queues/", "/api/queues/heavy/mark"} {
		for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
			if method == http.MethodGet && path == "/api/queues" {
				continue
			}
			assert.Equal(t, TierNever, Classify(method, path, ""), "%s %s", method, path)
		}
	}
	assert.Equal(t, TierNever, Classify(http.MethodGet, "/api/merges", ""))
	assert.Equal(t, TierView, Classify(http.MethodGet, "/api/resources", ""))
}

func TestQueuesHubListReplyIsRedactedThroughTheConnector(t *testing.T) {
	token := fake("ghp_", 36, alnum)
	local := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		require.NoError(t, json.NewEncoder(w).Encode(map[string]any{"queues": []any{map[string]any{"name": "heavy", "description": "gate " + token, "counts": map[string]int{"waiting": 2}}}}))
	})
	hub := newHub(t, fastCfg())
	sess, _ := connect(t, hub, local, func(l *LocalHandler) {
		l.MaxMode = func() Mode { return TierView }
		l.AllowPath = nil
		l.AllowRequest = AllowRequest(l.MaxMode)
		l.RedactTokens = func() bool { return true }
	})
	resp := do(t, sess, http.MethodGet, "/api/queues?type=resources", "", strings.NewReader(""), nil)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	assert.True(t, json.Valid(body))
	assert.NotContains(t, string(body), token)
	assert.Contains(t, string(body), `"name":"heavy"`)
	assert.Contains(t, string(body), `"waiting":2`)
}
