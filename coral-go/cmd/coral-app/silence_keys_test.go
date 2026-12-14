package main

import "testing"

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
