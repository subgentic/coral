package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27599: nothing has resolved a commit wait since the server stopped watching for landed commits (its last caller went in
// #8098), so an agent that registered one waited until its timeout. A wait type Coral cannot resolve is refused when it is
// registered, with the types that work, and nothing is saved.
func TestAWaitTypeNothingResolvesIsRefused(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	_, err := bs.Subscribe(ctx, "team", "Dev", "Developer", "claude-dev", nil, "")
	require.NoError(t, err)
	register := func(waitType string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/waits", strings.NewReader(`{"subscriber_id":"Dev","wait_type":`+jsonString(waitType)+`,"target_id":"abc1234"}`))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.RegisterWait(w, dropAt2(asPerson(req), map[string]string{"project": "team"}))
		return w
	}
	for _, typ := range []string{"commit", "deploy"} {
		w := register(typ)
		require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
		var body map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
		assert.Equal(t, "wait_type_unsupported", body["code"], typ)
		assert.Equal(t, true, body["not_saved"], typ)
		for _, want := range []string{typ, "message", "task", "operator"} {
			assert.Contains(t, body["message"], want, typ)
		}
		waits, err := bs.ListActiveWaits(ctx, "team")
		require.NoError(t, err)
		assert.Empty(t, waits, "a refused %s wait is not saved", typ)
	}
	for _, typ := range []string{"", "message", "task"} {
		assert.Equal(t, http.StatusCreated, register(typ).Code, "a %q wait is still registered", typ)
	}
}
