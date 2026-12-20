package main

// menuIconID names each embedded tray menu icon in cmd/coral-tray/menu_icons/.
// On macOS each icon is a 32x32 monochrome template PNG (rendered at 16x16pt @2x,
// automatically adapting to Light/Dark menus, selection highlight, and disabled state).
// On Windows each icon is a multi-size 16/24/32px 32-bit DIB .ico for Win32 menus.
type menuIconID string

const (
	menuIconOpenCoral       menuIconID = "open_coral"
	menuIconOpenBrowser     menuIconID = "open_browser"
	menuIconCheckUpdates    menuIconID = "check_updates"
	menuIconUpdateAvailable menuIconID = "update_available"
	menuIconSetupCode       menuIconID = "setup_code"
	menuIconQuit            menuIconID = "quit"
	menuIconShutdown        menuIconID = "shutdown"
	menuIconOpenLog         menuIconID = "open_log"
	menuIconRetry           menuIconID = "retry"
	menuIconStatusWarning   menuIconID = "status_warning"
)

var allMenuIconIDs = []menuIconID{
	menuIconOpenCoral,
	menuIconOpenBrowser,
	menuIconCheckUpdates,
	menuIconUpdateAvailable,
	menuIconSetupCode,
	menuIconQuit,
	menuIconShutdown,
	menuIconOpenLog,
	menuIconRetry,
	menuIconStatusWarning,
}

type menuIconTarget interface {
	SetTemplateIcon(templateIconBytes, regularIconBytes []byte)
}

// setMenuIcon applies the embedded icon for id to a tray menu item.
// Call this before Hide() or status.attach() so Windows systray does not unhide a hidden item.
func setMenuIcon(item menuIconTarget, id menuIconID) {
	if item == nil {
		return
	}
	b := menuIconBytes(id)
	if len(b) == 0 {
		return
	}
	item.SetTemplateIcon(b, b)
}
