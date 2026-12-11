package clihttp

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestNewRequestSendsJSONOnlyWithABody(t *testing.T) {
	req, err := NewRequest(http.MethodPost, "http://127.0.0.1:1/x", map[string]string{"a": "b"})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(req.Body)
	if string(b) != `{"a":"b"}` || req.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("body %q type %q", b, req.Header.Get("Content-Type"))
	}
	req, _ = NewRequest(http.MethodGet, "http://127.0.0.1:1/x", nil)
	if req.Body != nil || req.Header.Get("Content-Type") != "" {
		t.Fatalf("a nil body must send no body and no type: %v %q", req.Body, req.Header.Get("Content-Type"))
	}
}

func TestDoReturnsTheReplyAndCannotReachWhenClosed(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	req, _ := http.NewRequest(http.MethodGet, srv.URL, nil)
	resp, err := Do(srv.URL, req, time.Second)
	if err != nil || resp.StatusCode != 204 {
		t.Fatalf("resp %v err %v", resp, err)
	}
	resp.Body.Close()
	url := srv.URL
	srv.Close() // a closed address
	req, _ = http.NewRequest(http.MethodGet, url, nil)
	if _, err = Do("http://user:secret@"+strings.TrimPrefix(url, "http://"), req, time.Second); err == nil {
		t.Fatal("a closed server must be an error")
	} else if strings.Contains(err.Error(), "secret") {
		t.Fatalf("the error shows the credentials: %v", err)
	}
}
