package hooks

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A refused post is not a sent one (#28932): after a restart Coral refuses the old session token with a 401, and every hook took that for success.
func TestARefusedRequestIsAStatusError(t *testing.T) {
	for _, code := range []int{401, 404, 500} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(code)
			_, _ = w.Write([]byte(`{"error":"no"}`))
		}))
		raw, err := CoralAPI(srv.URL, "POST", "/x", map[string]any{})
		var refused *StatusError
		require.True(t, errors.As(err, &refused), "status %d: got %v", code, err)
		assert.Equal(t, code, refused.Code)
		assert.Contains(t, err.Error(), "status=")
		assert.Nil(t, raw, "the body of a refusal is not a reply")
		assert.Error(t, CoralPost(srv.URL, "/x", map[string]any{}))
		srv.Close()
	}
}
