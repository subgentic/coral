package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/clihttp"
)

// A reply cut off mid-way is an error on every way coral-board asks (#28932), not an empty list or a task with no number.
func TestACutReplyIsAnError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "500")
		_, _ = w.Write([]byte(`[{"id":1,`))
	}))
	defer srv.Close()
	old := serverURL
	serverURL = srv.URL
	defer func() { serverURL = old }()

	var cut *clihttp.ReplyError
	data, err := getBoard("/p/messages?subscriber_id=a&limit=50")
	require.True(t, errors.As(err, &cut), "got %v", err)
	assert.Empty(t, data)
	_, _, err = apiCall("POST", "/p/tasks", map[string]any{})
	assert.True(t, errors.As(err, &cut), "got %v", err)
	_, _, err = apiCallRaw("POST", "/p/tasks", map[string]any{})
	assert.True(t, errors.As(err, &cut), "got %v", err)
}
