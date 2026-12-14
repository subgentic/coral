package ptymanager

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/naming"
)

// ReplayCut implements ReplayRedrawer: the replay is the last ReplayBytes of the pipe-pane log, so it is cut when the log is longer (task #26417).
func (b *TmuxBackend) ReplayCut(name string) bool {
	b.mu.RLock()
	sess, ok := b.sessions[name]
	b.mu.RUnlock()
	if !ok {
		return false
	}
	fi, err := os.Stat(sess.logPath)
	return err == nil && fi.Size() > int64(ReplayBytes())
}

// Redraw implements ReplayRedrawer: SIGWINCH to the pane's foreground process group, at the size the pane already has. tmux sends one itself only
// when the size changes, so the signal is sent from here: the pane's shell pid from tmux, its terminal's foreground group from ps.
func (b *TmuxBackend) Redraw(name string) error {
	b.mu.RLock()
	sess, ok := b.sessions[name]
	b.mu.RUnlock()
	if !ok {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := b.client.DisplayMessage(ctx, naming.SessionName(sess.info.AgentType, sess.info.SessionID), "#{pane_pid}")
	if err != nil {
		return err
	}
	pid, err := strconv.Atoi(strings.TrimSpace(out))
	if err != nil || pid <= 1 {
		return nil
	}
	tp, err := exec.CommandContext(ctx, "ps", "-o", "tpgid=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return err
	}
	pgid, err := strconv.Atoi(strings.TrimSpace(string(tp)))
	if err != nil {
		return nil
	}
	return winchGroup(pgid)
}
