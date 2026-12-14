package ptymanager

import "errors"

// Snapshot implements ScreenSnapshotter from the session's live screen (task #26438 part 2): its rows with their colours and attributes, the cursor, the alternate screen when the
// application is on it, and the last `history` rows that scrolled off as text. The screen is kept by internal/vtscreen as the output arrives, so it does not depend on how much of the output the replay
// ring kept; its interpreter is deliberately small and everything it sends is rebuilt from numbers (see vtscreen/snapshot.go).
func (m *PTYBackend) Snapshot(name string, history int) ([]byte, error) {
	scr := m.liveScreen(name)
	if scr == nil {
		return nil, errors.New("no screen yet")
	}
	return scr.Snapshot(history), nil
}
