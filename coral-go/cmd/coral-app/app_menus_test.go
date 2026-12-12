//go:build webview

package main

import (
	"strings"
	"testing"
)

// The Operator, 2026-12-11 (task #25902): "we need cmd+q, cmd+w, cmd+h commands on mac, they don't work on the native app right now". macOS routes a key to a menu item,
// and the app had only Edit and View menus. These check the App and Window menus that carry the keys, without starting AppKit (a GUI test from an agent shell made macOS
// force-quit Coral's tmux, #12836).
func TestMacMenusCarryQuitHideCloseAndMinimize(t *testing.T) {
	menus := macAppMenus()
	if len(menus) != 3 || menus[0].Role != "app" || menus[0].Title != "Coral" || menus[1].Title != "History" || menus[2].Role != "window" || menus[2].Title != "Window" {
		t.Fatalf("want the App menu (Coral), History and the Window menu, in that order: %+v", menus)
	}
	type want struct {
		title, action string
		target        menuTarget
	}
	byKey := map[string]want{
		"q":     {"Quit Coral", "coralQuit:", targetQuit},             // Cmd+Q: the window's own quit, as SIGTERM ends it
		"h":     {"Hide Coral", "hide:", targetApp},                   // Cmd+H
		"opt+h": {"Hide Others", "hideOtherApplications:", targetApp}, // Opt+Cmd+H
		"w":     {"Close", "performClose:", targetResponder},          // Cmd+W: what the red close button does
		"m":     {"Minimize", "performMiniaturize:", targetResponder},
		"[":     {"Back", "goBack:", targetResponder},       // Cmd+[: the WKWebView's own Back (task #25903)
		"]":     {"Forward", "goForward:", targetResponder}, // Cmd+]
	}
	seen := map[string]bool{}
	for _, m := range menus {
		for _, it := range m.Items {
			if it.Key == "" {
				continue
			}
			k := it.Key
			if it.Option {
				k = "opt+" + k
			}
			if seen[k] {
				t.Errorf("two items take Cmd+%s", k)
			}
			seen[k] = true
			if w, ok := byKey[k]; ok && (it.Title != w.title || it.Action != w.action || it.Target != w.target) {
				t.Errorf("Cmd+%s: got %+v, want %+v", k, it, w)
			}
			// the Edit menu (z Z x c v a), the View menu (0 + = -) and the top tabs (1 to 9, task #23249) keep their keys
			if strings.Contains("zZxcva0+=-123456789", it.Key) {
				t.Errorf("Cmd+%s is taken from the Edit or View menu or the top tabs: %+v", it.Key, it)
			}
		}
	}
	for k := range byKey {
		if !seen[k] {
			t.Errorf("no menu item takes Cmd+%s", k)
		}
	}
	titles := []string{}
	for _, it := range menus[0].Items {
		titles = append(titles, it.Title)
	}
	if got := strings.Join(titles, "|"); got != "About Coral|-|Hide Coral|Hide Others|Show All|-|Quit Coral" {
		t.Errorf("the App menu: %s", got)
	}
}

func TestQuitFromTheMenuEndsTheWindowAsSIGTERMDoes(t *testing.T) {
	quietLog(t)
	w := &fakeWindow{}
	code := -1
	quitFromMenu(func() terminator { return w }, func(c int) { code = c })
	if !w.ended || code != -1 {
		t.Errorf("with a window: terminated=%v exit=%d, want the window's event loop ended (its deferred Destroy runs) and no exit", w.ended, code)
	}
	quitFromMenu(func() terminator { return nil }, func(c int) { code = c })
	if code != 1 {
		t.Errorf("without a window: exit = %d, want 1, as SIGTERM", code)
	}
}
