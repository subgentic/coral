//go:build webview

package main

import "C"

import "os"

// coralGoQuit is Quit Coral (Cmd+Q) from the App menu (menu_darwin.go, task #25902): the window's own shutdown, as SIGTERM's (quitFromMenu).
//
//export coralGoQuit
func coralGoQuit() {
	quitFromMenu(func() terminator {
		if w := webviewInstance; w != nil {
			return w
		}
		return nil
	}, os.Exit)
}
