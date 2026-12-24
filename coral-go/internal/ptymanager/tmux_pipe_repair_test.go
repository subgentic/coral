//go:build !windows

package ptymanager

import (
	"context"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/naming"
)

// A dead pipe may leave an existing, empty log after a wake. That file's
// existence does not prove that an attached viewer will receive new output.
func TestTmuxAttachRepairsDeadPipeWithExistingEmptyLog(t *testing.T) {
	b := newTestTmuxBackend(t)
	const name, sid = "pipe-repair", "sid-pipe-repair"
	require.NoError(t, b.Spawn(name, "claude", t.TempDir(), sid, "", 137, 42))
	t.Cleanup(func() { _ = b.Kill(name) })
	target := naming.SessionName("claude", sid)
	require.NoError(t, b.client.ClosePipePane(context.Background(), target))
	log := b.LogPath(name)
	require.NoError(t, os.WriteFile(log, nil, 0600))
	ch, err := b.Attach(name, "reconnected-viewer")
	require.NoError(t, err)
	defer b.Unsubscribe(name, "reconnected-viewer")
	piped, err := b.client.DisplayMessage(context.Background(), target, "#{pane_pipe}")
	require.NoError(t, err)
	require.Equal(t, "1", strings.TrimSpace(piped), "an existing empty file cannot suppress pipe reattachment")
	require.NoError(t, b.SendHumanInput(name, []byte("printf 'REPAIRED_PIPE_MARKER\\n'\r")))
	timeout := time.NewTimer(5 * time.Second)
	defer timeout.Stop()
	var received string
	for !strings.Contains(received, "REPAIRED_PIPE_MARKER") {
		select {
		case data, ok := <-ch:
			require.True(t, ok, "attached stream stays open")
			received += string(data)
		case <-timeout.C:
			t.Fatal("new output never reached the attached stream after pipe repair")
		}
	}
	data, err := os.ReadFile(log)
	require.NoError(t, err)
	require.Contains(t, string(data), "REPAIRED_PIPE_MARKER", "repaired pipe writes the real log, not only a fallback capture")
}

// A transient failure to repair the pipe does not stop a person attaching (#13458, Lead's SHOULD B on #13421): only a terminal that is gone is an error; anything else is logged and the viewer attaches from
// the log as before.
func TestTmuxAttachWithAnUnreadableLogIsAnErrorNotADeadStream(t *testing.T) {
	b := newTestTmuxBackend(t)
	const name, sid = "pipe-hiccup", "sid-pipe-hiccup"
	require.NoError(t, b.Spawn(name, "claude", t.TempDir(), sid, "", 137, 42))
	t.Cleanup(func() { _ = b.Kill(name) })
	blocker := t.TempDir() + "/afile"
	require.NoError(t, os.WriteFile(blocker, []byte("x"), 0600))
	b.mu.RLock()
	sess := b.sessions[name]
	b.mu.RUnlock()
	sess.logPath = blocker + "/session.log" // a log path that cannot be looked at (not a missing file): the pipe check fails with an ordinary error
	ch, err := b.Attach(name, "viewer")
	// The pipe check failing for another reason than a gone terminal is not "the terminal is gone" (#13458). Here the same unreadable path also means the log cannot be tailed, so no stream could
	// ever be written: the attach says so instead of handing the viewer a channel nobody feeds (#28934).
	require.Error(t, err)
	require.NotErrorIs(t, err, ErrTerminalGone)
	require.Nil(t, ch)
	b.mu.RLock()
	_, cached := b.tails[name]
	b.mu.RUnlock()
	require.False(t, cached, "a tail that failed to start is not kept for the next viewer")
}

func TestTmuxAttachToAGoneTerminalIsStillErrTerminalGone(t *testing.T) {
	b := newTestTmuxBackend(t)
	const name, sid = "pipe-gone", "sid-pipe-gone"
	require.NoError(t, b.Spawn(name, "claude", t.TempDir(), sid, "", 137, 42))
	require.NoError(t, os.Remove(b.LogPath(name)))
	require.NoError(t, b.client.KillSessionOnly(context.Background(), name, "claude", sid))
	_, err := b.Attach(name, "viewer")
	require.ErrorIs(t, err, ErrTerminalGone)
}

// #28928: PipePane is not a toggle. Called again on a pane that already has a pipe (a wake of an agent that is still running), the pipe stays on and new output still reaches the log.
func TestTmuxPipePaneTwiceLeavesThePipeOn(t *testing.T) {
	b := newTestTmuxBackend(t)
	const name, sid = "pipe-twice", "sid-pipe-twice"
	require.NoError(t, b.Spawn(name, "claude", t.TempDir(), sid, "", 137, 42))
	t.Cleanup(func() { _ = b.Kill(name) })
	ctx := context.Background()
	target := naming.SessionName("claude", sid)
	log := b.LogPath(name)
	pipeOn := func() string {
		piped, err := b.client.DisplayMessage(ctx, target, "#{pane_pipe}")
		require.NoError(t, err)
		return strings.TrimSpace(piped)
	}
	require.Equal(t, "1", pipeOn(), "spawn opens the pipe")
	for i := range 3 {
		require.NoError(t, b.client.PipePane(ctx, target, log))
		require.Equal(t, "1", pipeOn(), "call %d: a pipe already on stays on", i+1)
	}
	require.NoError(t, b.SendHumanInput(name, []byte("printf 'TWICE_PIPE_MARKER\\n'\r")))
	require.Eventually(t, func() bool {
		data, err := os.ReadFile(log)
		return err == nil && strings.Contains(string(data), "TWICE_PIPE_MARKER")
	}, 5*time.Second, 50*time.Millisecond, "output still reaches the log after the repeated calls")
}

// #28928: two or more tabs reconnecting to a backend that forgot its sessions (a Coral restart) recover the session once, and the pipe is on afterwards.
func TestTmuxConcurrentRecoveryRecoversOnceAndLeavesThePipeOn(t *testing.T) {
	b := newTestTmuxBackend(t)
	const name, sid = "pipe-recover", "7a1b2c3d-0000-4000-8000-000000028928" // recovery only takes a name with a UUID in it
	require.NoError(t, b.Spawn(name, "claude", t.TempDir(), sid, "", 137, 42))
	t.Cleanup(func() { _ = b.Kill(name) })
	target := naming.SessionName("claude", sid)
	b.mu.Lock()
	b.sessions = map[string]*tmuxSession{} // the restart: tmux still has the pane, the backend does not
	b.mu.Unlock()

	const n = 8
	got := make([]*tmuxSession, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got[i] = b.recoverSession(target) // recovery matches the tmux session name
		}()
	}
	wg.Wait()
	for i := range n {
		require.NotNil(t, got[i])
		require.Same(t, got[0], got[i], "every caller gets the one session the first recovery registered")
	}
	piped, err := b.client.DisplayMessage(context.Background(), target, "#{pane_pipe}")
	require.NoError(t, err)
	require.Equal(t, "1", strings.TrimSpace(piped), "the pipe is on after concurrent recoveries")
	require.NoError(t, b.SendHumanInput(target, []byte("printf 'RECOVER_PIPE_MARKER\\n'\r")))
	require.Eventually(t, func() bool {
		data, err := os.ReadFile(got[0].logPath)
		return err == nil && strings.Contains(string(data), "RECOVER_PIPE_MARKER")
	}, 5*time.Second, 50*time.Millisecond)
}
