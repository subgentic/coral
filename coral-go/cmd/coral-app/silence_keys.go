//go:build webview

package main

// silenceUnhandledKey says whether the app swallows what the window is about to do with a message nobody answered (#26580).
// On a Mac a key the page does not use travels up the responder chain; with no taker AppKit sends the window noResponderFor:keyDown:,
// and NSResponder's answer to that is the system beep. Only that one message is swallowed: every key the page, a text field or a menu
// takes is answered before the chain ends, so shortcuts (Cmd+C, V, X, A, Z, Q, W, H, M, Plus and Minus) and typing never get here.
// Anything else the window is asked (mouse, menus, actions) keeps the system's own answer.
func silenceUnhandledKey(selector string) bool { return selector == "keyDown:" }
