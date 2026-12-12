package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestStartupTrustWaitsForAnAnswer(t *testing.T) {
	for _, tc := range []struct {
		keys     string
		accepted bool
	}{{"", false}, {"1", true}, {"2", false}, {"1\r", true}, {"2\r", false}, {"\x1b[B\r", false}, {"\x03", false}} {
		var out bytes.Buffer
		if got := readStartupTrust(strings.NewReader(tc.keys), &out); got != tc.accepted {
			t.Fatalf("%q accepted=%v", tc.keys, got)
		}
		if !strings.Contains(out.String(), "Do you trust the files in this folder?") {
			t.Fatal("missing screen")
		}
	}
}

// #669: Claude's folder-trust menu, then (after its Yes only) the Chrome menu; any choice there lets the agent go on, nothing else does.
func TestClaudeTrustThenChromeDrawsBothScreens(t *testing.T) {
	for _, tc := range []struct {
		keys   string
		goesOn bool
		chrome bool
	}{{"", false, false}, {"\r", false, false}, {"\x1b[B", false, false}, {"\x1b[B\r", false, true}, {"\x1b[B\r1", true, true}, {"\x1b[B\r2", true, true}, {"\x1b[B\r\r", true, true}, {"\x1b[B\x1b[A\r", false, false}, {"\x1b[B\r\x03", false, true}, {"\x03", false, false}} {
		var out bytes.Buffer
		if got := readClaudeTrustThenChrome(strings.NewReader(tc.keys), &out, "/work/project"); got != tc.goesOn {
			t.Fatalf("%q goes on=%v", tc.keys, got)
		}
		s := out.String()
		if !strings.Contains(s, " Accessing workspace:\r\n\r\n /work/project\r\n") || !strings.Contains(s, "Yes, I trust this folder") {
			t.Fatalf("%q: no trust screen", tc.keys)
		}
		if got := strings.Contains(s, "Claude in Chrome extension detected"); got != tc.chrome {
			t.Fatalf("%q: Chrome screen drawn=%v", tc.keys, got)
		}
	}
}
