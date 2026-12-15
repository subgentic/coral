//go:build webview

package main

import (
	"os"
	"strings"
	"testing"
)

// #26580: the only thing the app swallows is the unanswered key (the beep); every other message keeps the system's answer.
func TestSilenceUnhandledKey(t *testing.T) {
	for sel, want := range map[string]bool{
		"keyDown:":              true,
		"keyUp:":                false,
		"flagsChanged:":         false,
		"mouseDown:":            false,
		"rightMouseDown:":       false,
		"performKeyEquivalent:": false,
		"insertText:":           false,
		"doCommandBySelector:":  false,
		"cancelOperation:":      false,
		"":                      false,
	} {
		if got := silenceUnhandledKey(sel); got != want {
			t.Errorf("silenceUnhandledKey(%q) = %v, want %v", sel, got, want)
		}
	}
}

// The swap does nothing until the start path installs it (Security Reviewer's finding on 9fd93f3640: it was defined and never called).
func TestStartPathInstallsQuietKeys(t *testing.T) {
	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "\tinstallQuietKeys()") {
		t.Fatal("main.go no longer calls installQuietKeys(): the system beep for an unused key is back")
	}
}
