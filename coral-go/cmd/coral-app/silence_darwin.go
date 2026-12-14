//go:build webview && darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa

void coralInstallQuietKeys(void);
*/
import "C"

// installQuietKeys stops the system beep for a key nothing in the window uses (#26580). Safe to call once, before the window is shown.
func installQuietKeys() { C.coralInstallQuietKeys() }

//export coralSilenceSelector
func coralSilenceSelector(sel *C.char) C.int {
	if silenceUnhandledKey(C.GoString(sel)) {
		return 1
	}
	return 0
}
