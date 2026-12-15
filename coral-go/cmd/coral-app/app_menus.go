//go:build webview

package main

import "os"

// The Mac's App and Window menus (task #25902, the Operator 2026-12-11: "we need cmd+q, cmd+w, cmd+h commands on mac, they don't work on the native app right now"). macOS sends a
// key such as Cmd+Q only to a menu item that has it, and the app had only Edit and View menus. The items are listed here, apart from the Cocoa code that builds them (menu_darwin.go),
// so a test can read them without starting AppKit.

// menuTarget is who an item's action goes to.
type menuTarget int

const (
	targetResponder menuTarget = iota // the key window first (performClose:, performMiniaturize: act on it)
	targetApp                         // NSApp (hide:, hideOtherApplications:, unhideAllApplications:, orderFrontStandardAboutPanel:, arrangeInFront:)
	targetQuit                        // quitFromMenu, below
	targetFind                        // CoralFindTarget: evaluates window.__coralFind in WKWebView (task #26878)
)

// menuItem is one item; the title "-" is a separator. Key is the key with Cmd; Option adds Option.
type menuItem struct {
	Title, Key string
	Option     bool
	Action     string
	Target     menuTarget
}

// appMenu is one menu; Role "app" is the first menu (macOS shows it under the app's name), "window" the menu macOS lists the open windows in.
type appMenu struct {
	Title, Role string
	Items       []menuItem
}

func macAppMenus() []appMenu {
	return []appMenu{
		{Title: "Coral", Role: "app", Items: []menuItem{
			{Title: "About Coral", Action: "orderFrontStandardAboutPanel:", Target: targetApp},
			{Title: "-"},
			{Title: "Hide Coral", Key: "h", Action: "hide:", Target: targetApp},
			{Title: "Hide Others", Key: "h", Option: true, Action: "hideOtherApplications:", Target: targetApp},
			{Title: "Show All", Action: "unhideAllApplications:", Target: targetApp},
			{Title: "-"},
			// Quit ends this window's event loop, as SIGTERM does (main.go), so the deferred Destroy runs and no WKWebView process is left. This app is the window only: the Coral
			// server and its agents belong to the tray, which keeps them running, as when the window's close button is pressed. The tray's own Quit is what stops them.
			{Title: "Quit Coral", Key: "q", Action: "coralQuit:", Target: targetQuit},
		}},
		// Back and Forward through the dashboard's pages (task #25903, the Operator: "Cmd+[ and Cmd+] should go back and forth through the history of actions"): the WKWebView's own
		// goBack: and goForward:, on the responder chain (the web view is in it), as Safari's. Each page the person opens is a history entry (nav.js), so they step through those.
		{Title: "History", Items: []menuItem{
			{Title: "Back", Key: "[", Action: "goBack:", Target: targetResponder},
			{Title: "Forward", Key: "]", Action: "goForward:", Target: targetResponder},
		}},
		{Title: "Window", Role: "window", Items: []menuItem{
			{Title: "Minimize", Key: "m", Action: "performMiniaturize:", Target: targetResponder},
			{Title: "Close", Key: "w", Action: "performClose:", Target: targetResponder}, // the red close button's own action
			{Title: "-"},
			{Title: "Bring All to Front", Action: "arrangeInFront:", Target: targetApp},
		}},
	}
}

// macEditFindItems lists the Find items added to the Mac's Edit menu (task #26878): WKWebView has no
// built-in visual find bar, so Cmd+F, Cmd+G and Cmd+Shift+G invoke window.__coralFind in the page
// (which searches the open markdown preview first, then chat).
func macEditFindItems() []menuItem {
	return []menuItem{
		{Title: "-"},
		{Title: "Find…", Key: "f", Action: "coralFind:", Target: targetFind},
		{Title: "Find Next", Key: "g", Action: "coralFindNext:", Target: targetFind},
		{Title: "Find Previous", Key: "G", Action: "coralFindPrev:", Target: targetFind},
	}
}

// menuQuit is Quit Coral in the log, where a signal's name goes.
type menuQuit struct{}

func (menuQuit) String() string { return "Quit Coral from the menu (Cmd+Q)" }
func (menuQuit) Signal()        {}

var _ os.Signal = menuQuit{}

// quitFromMenu is Quit Coral: the same shutdown as SIGTERM and SIGINT (shutdownOn).
func quitFromMenu(window func() terminator, exit func(int)) { shutdownOn(menuQuit{}, window, exit) }
