package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHistorySearchSaysWhenResultsArePartialOrTheSearchWasBusy(t *testing.T) {
	old := serverURL
	defer func() { serverURL = old }()
	for body, want := range map[string]string{
		`{"query":"x","total_matches":0,"truncated":true}`:                                              "partial",
		`{"query":"x","total_matches":1,"truncated":true,"results":[{"session_id":"s","excerpt":"x"}]}`: "partial",
		`{"query":"x","total_matches":0,"truncated":true,"busy":true}`:                                  "another history search is running",
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, body) }))
		serverURL = srv.URL
		t.Setenv("CORAL_SESSION_NAME", "claude-00000000-0000-4000-8000-000000000001")
		out := captureStdout(t, func() { cmdHistorySearch([]string{"x"}) })
		srv.Close()
		if !strings.Contains(out, want) {
			t.Errorf("%s: want %q in %q", body, want, out)
		}
	}
}
