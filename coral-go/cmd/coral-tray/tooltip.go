package main

import (
	"sync"

	"fyne.io/systray"
)

// trayTooltip sets the status item's tooltip only when its text changes (#25452). Every
// server state change (starting, running, a restart after sleep) used to set the same text
// again; on macOS, setting an NSStatusItem's tooltip while it is showing can leave the
// tooltip window floating mid-screen, away from the menu bar.
type trayTooltip struct {
	mu   sync.Mutex
	last string
	have bool
	set  func(string)
}

func (t *trayTooltip) Set(text string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.have && t.last == text {
		return
	}
	t.last, t.have = text, true
	t.set(text)
}

var tooltip = &trayTooltip{set: systray.SetTooltip}
