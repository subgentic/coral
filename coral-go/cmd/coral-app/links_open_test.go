//go:build webview

package main

import (
	"encoding/json"
	"os/exec"
	"strings"
	"testing"
)

// scriptOpen runs linkInterceptScript in node against a page at pageURL, then a script's window.open(url, target), and says where it went: the system browser
// (the page-facing _coralOpenExternal, when shim is true) or the webview's own window.open, and what the call answered.
func scriptOpen(t *testing.T, node, pageURL, url, target string, shim bool) (external, webview []string, answer string) {
	t.Helper()
	harness := `
const page = new URL(process.argv[1]);
global.location = { href: page.href, origin: page.origin };
global.document = { addEventListener: () => {} };
const external = [], webview = [];
global.window = { open: (u, t) => { webview.push(String(u) + ' ' + String(t)); return 'tab'; } };
if (process.argv[5] === 'shim') window._coralOpenExternal = u => external.push(u);
eval(process.argv[2]);
const r = window.open(process.argv[3], process.argv[4] || undefined, 'noopener');
console.log(JSON.stringify({ external, webview, answer: String(r) }));`
	mode := "none"
	if shim {
		mode = "shim"
	}
	out, err := exec.Command(node, "-e", harness, pageURL, linkInterceptScript, url, target, mode).CombinedOutput()
	if err != nil {
		t.Fatalf("node: %v\n%s", err, out)
	}
	var r struct {
		External []string `json:"external"`
		Webview  []string `json:"webview"`
		Answer   string   `json:"answer"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(string(out))), &r); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	return r.External, r.Webview, r.Answer
}

// A script's window.open in the app window (task #26568): the webview drops it, so "Open in Dropbox", Dropbox's sign-in and the Hub links did nothing. A web address on
// another origin, or with _blank, goes to the system browser through the token-adding shim; the rest goes to the webview's own window.open as before.
func TestLinkInterceptScriptRoutesWindowOpen(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	const page = "http://localhost:8420/agents"
	cases := []struct {
		name, url, target string
		shim              bool
		external, webview string
	}{
		{"Open in Dropbox goes to the system browser", "https://www.dropbox.com/home/Coral/x.md", "_blank", true, "https://www.dropbox.com/home/Coral/x.md", ""},
		{"Dropbox's sign-in goes to the system browser", "https://www.dropbox.com/oauth2/authorize?client_id=k&state=s", "_blank", true, "https://www.dropbox.com/oauth2/authorize?client_id=k&state=s", ""},
		{"another origin without a target goes there too", "https://hub.example.test/teams/t", "", true, "https://hub.example.test/teams/t", ""},
		{"a same-origin page with _blank opens in the browser", "/agent/x", "_blank", true, "http://localhost:8420/agent/x", ""},
		{"a same-origin open without _blank is the webview's", "/agent/x", "pop", true, "", "/agent/x pop"},
		{"a look-alike of the origin is another origin", "http://localhost:8420@evil.example/x", "_blank", true, "", "http://localhost:8420@evil.example/x _blank"},
		{"a file address is never handed to the system", "file:///tmp/x.command", "_blank", true, "", "file:///tmp/x.command _blank"},
		{"a javascript address is never handed to the system", "javascript:alert(1)", "_blank", true, "", "javascript:alert(1) _blank"},
		{"a custom scheme is never handed to the system", "ssh://host", "_blank", true, "", "ssh://host _blank"},
		{"a page with no shim (another origin) keeps the webview's own open", "https://www.dropbox.com/home", "_blank", false, "", "https://www.dropbox.com/home _blank"},
	}
	for _, c := range cases {
		external, webview, answer := scriptOpen(t, node, page, c.url, c.target, c.shim)
		if got := strings.Join(external, ","); got != c.external {
			t.Errorf("%s: system browser got %q, want %q", c.name, got, c.external)
		}
		if got := strings.Join(webview, ","); got != c.webview {
			t.Errorf("%s: webview's open got %q, want %q", c.name, got, c.webview)
		}
		if c.external != "" && answer != "null" {
			t.Errorf("%s: answered %q, want null (as a noopener open does)", c.name, answer)
		}
		if c.webview != "" && answer != "tab" {
			t.Errorf("%s: answered %q, want the webview's own answer", c.name, answer)
		}
	}
}
