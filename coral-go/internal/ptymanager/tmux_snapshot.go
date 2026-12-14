package ptymanager

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// Snapshot implements ScreenSnapshotter from tmux's own screen (task #26438): scrollback rows, the visible rows, the cursor and its visibility, and the
// alternate screen when the app is on it (then without scrollback, which belongs to the main screen).
func (b *TmuxBackend) Snapshot(name string, history int) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	st, err := b.client.ScreenState(ctx, name+".0", history)
	if err != nil {
		return nil, err
	}
	rows := strings.Split(strings.TrimSuffix(st.Screen, "\n"), "\n")
	for len(rows) < st.Rows { // capture-pane may drop blank rows at the end: the cursor row below counts on all of them
		rows = append(rows, "")
	}
	rows = rows[:st.Rows]
	var sb strings.Builder
	if st.AltScreen {
		sb.WriteString("\x1b[?1049h\x1b[2J\x1b[H")
	}
	if st.History != "" {
		sb.WriteString(strings.ReplaceAll(strings.TrimSuffix(st.History, "\n"), "\n", "\x1b[0m\r\n"))
		sb.WriteString("\x1b[0m\r\n")
	}
	sb.WriteString(strings.Join(rows, "\x1b[0m\r\n"))
	sb.WriteString("\x1b[0m")
	fmt.Fprintf(&sb, "\x1b[%d;%dH", min(st.CursorY, st.Rows-1)+1, min(st.CursorX, st.Cols-1)+1)
	if st.CursorShown {
		sb.WriteString("\x1b[?25h")
	} else {
		sb.WriteString("\x1b[?25l")
	}
	return []byte(sb.String()), nil
}
