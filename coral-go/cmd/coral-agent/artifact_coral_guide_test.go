package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Task #24471: --coral-guide uploads the Getting started guide Coral ships, byte for byte, under its own name, and leaves no copy behind.
func TestCoralGuideIsTheShippedFileByteForByte(t *testing.T) {
	guide := []byte("# Getting started\n\n\tA tab, a \x1b control byte and ![pic](data:image/png;base64,AAAA) stay as shipped.\n")
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.Method+" "+r.URL.Path)
		if r.URL.Path != coralGuidePath {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(guide)
	}))
	defer srv.Close()

	path, done, err := fetchCoralGuide(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(path) != "getting-started.md" {
		t.Errorf("the upload is named getting-started.md, got %q", filepath.Base(path))
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, guide) {
		t.Fatalf("the guide is copied as shipped, not cleaned as a JSON reply: %q (err %v)", got, err)
	}
	done()
	if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
		t.Errorf("the temporary copy is removed after the upload: %v", err)
	}
	if strings.Join(asked, ",") != "GET "+coralGuidePath {
		t.Errorf("one GET of the guide where Coral serves it: %v", asked)
	}
}

func TestCoralGuideMissingSaysSo(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	defer srv.Close()
	if _, _, err := fetchCoralGuide(srv.URL); err == nil || !strings.Contains(err.Error(), "carries no Getting started guide") {
		t.Fatalf("a build with no guide says so: %v", err)
	}
}
