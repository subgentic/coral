// Package clihttp is the one way the command-line programs (coral-agent, coral-board) send a request to Coral:
// the client with its timeout, and the "could not reach Coral" error when the send fails. A program still
// picks its own timeout, headers and what it does with the reply; the same timeouts, headers and error text
// as before the move (task #25743).
package clihttp

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/hooks"
)

// Client is the client for a request that waits at most wait (the caller has already applied clierr.Timeout).
func Client(wait time.Duration) *http.Client { return &http.Client{Timeout: wait} }

// Do sends req with a client that waits at most wait. A failed send is clierr.CannotReach for serverURL,
// whose credentials are redacted. The status is not noted: the caller does that when it reads the reply.
func Do(serverURL string, req *http.Request, wait time.Duration) (*http.Response, error) {
	resp, err := Client(wait).Do(req)
	if err != nil {
		return nil, clierr.CannotReach(hooks.RedactedURL(serverURL), err, wait)
	}
	return resp, nil
}

// NewRequest is http.NewRequest with body sent as JSON: a nil body sends none (and no Content-Type).
func NewRequest(method, url string, body any) (*http.Request, error) {
	var r io.Reader
	if body != nil {
		data, _ := json.Marshal(body)
		r = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, url, r)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req, nil
}
