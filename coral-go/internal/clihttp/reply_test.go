package clihttp

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A reply cut off after a 200 is an error, never an empty answer (#28932): `coral-board read` printed "No new messages." after the server had moved the cursor.
func TestReadJSON(t *testing.T) {
	cases := []struct {
		name   string
		status int
		length string // a Content-Length longer than the body cuts the reply
		body   string
		limit  int64
		cut    bool
		want   string
	}{
		{name: "whole", status: 200, body: `[{"id":1}]`, want: `[{"id":1}]`},
		{name: "cut off", status: 200, length: "100", body: `[{"id":1}`, cut: true},
		{name: "not JSON", status: 200, body: `<html>sign in</html>`, cut: true},
		{name: "over the bound", status: 200, body: `[1,2,3,4,5]`, limit: 4, cut: true},
		{name: "no content", status: 204},
		{name: "a refusal in plain words is left to the caller", status: 401, body: "unauthorized", want: "unauthorized"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if c.length != "" {
					w.Header().Set("Content-Length", c.length)
				}
				w.WriteHeader(c.status)
				_, _ = w.Write([]byte(c.body))
			}))
			defer srv.Close()
			resp, err := http.Get(srv.URL)
			require.NoError(t, err)
			defer resp.Body.Close()
			limit := c.limit
			if limit == 0 {
				limit = MaxReply
			}
			got, err := ReadJSON(resp, false, limit)
			if c.cut {
				var cut *ReplyError
				require.True(t, errors.As(err, &cut), "got %v", err)
				assert.Empty(t, got)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, c.want, string(got))
		})
	}
}
