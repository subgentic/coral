package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRunPatternMatchingNeverSendsCommand(t *testing.T) {
	requests := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method != "GET" || r.URL.Path != "/api/resources" || r.ContentLength > 0 {
			t.Errorf("only reads of definitions expected: %s %s", r.Method, r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"resources":[{"name":"box","overflow_for":["go-pool"]},{"name":"go-pool","members":["box"],"match":["go test ./...","npm run test:cloud"]}]}`))
	}))
	defer srv.Close()
	before := serverURL
	serverURL = srv.URL
	defer func() { serverURL = before }()
	for command, want := range map[string]string{
		"go test -count=1 ./... --token SECRET": "go test ./...",
		"npm run test:cloud -- --token SECRET":  "npm run test:cloud",
		"echo 'go test ./...' SECRET":           "",
		"curl --token SECRET":                   "",
	} {
		if got := matchedRunPattern("box", command); got != want {
			t.Errorf("classification got %q want %q", got, want)
		}
	}
	if requests != 4 {
		t.Fatalf("read definitions for every classification: %d", requests)
	}
}
