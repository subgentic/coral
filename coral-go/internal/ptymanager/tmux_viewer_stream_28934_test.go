//go:build !windows

package ptymanager

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// open reports whether ch is still open (a closed channel answers at once).
func open28934(ch <-chan []byte) bool {
	for {
		select {
		case _, ok := <-ch:
			if !ok {
				return false
			}
		default:
			return true
		}
	}
}

// attachable waits until a viewer can attach to the new session (its pane and log are there): the condition, not a settle time (task #29271).
func attachable28934(t *testing.T, b *TmuxBackend, name string) {
	t.Helper()
	require.Eventually(t, func() bool {
		if _, err := b.Attach(name, "probe"); err != nil {
			return false
		}
		b.Unsubscribe(name, "probe")
		return true
	}, 20*time.Second, 10*time.Millisecond, "the session %s can be attached to", name)
}

// blockedOnLock28934 waits until a goroutine running fn is parked on a lock: the interleaving a test forces is then in place, with no guess at how long it takes to get there.
func blockedOnLock28934(t *testing.T, fn string) {
	t.Helper()
	require.Eventually(t, func() bool {
		buf := make([]byte, 1<<20)
		for {
			n := runtime.Stack(buf, true)
			if n < len(buf) {
				buf = buf[:n]
				break
			}
			buf = make([]byte, 2*len(buf))
		}
		for _, g := range strings.Split(string(buf), "\n\n") {
			head, _, _ := strings.Cut(g, "\n")
			if strings.Contains(g, fn) && strings.Contains(head, "Lock") {
				return true
			}
		}
		return false
	}, 20*time.Second, 5*time.Millisecond, "a goroutine in %s waits on a lock", fn)
}

// #28934: a viewer attaching while the last viewer leaves gets a stream that stays open and is written to.
func TestTmuxAttachRacingTheLastUnsubscribeKeepsItsStreamOpen(t *testing.T) {
	b := newTestTmuxBackend(t)
	require.NoError(t, b.Spawn("race28934", "claude", t.TempDir(), "sid-race", "sleep 600", 80, 24))
	defer b.Kill("race28934")
	attachable28934(t, b, "race28934")

	for i := 0; i < 200; i++ {
		first, err := b.Attach("race28934", "first")
		require.NoError(t, err)
		_ = first
		var second <-chan []byte
		var attachErr error
		var wg sync.WaitGroup
		wg.Add(2)
		go func() { defer wg.Done(); b.Unsubscribe("race28934", "first") }()
		go func() { defer wg.Done(); second, attachErr = b.Attach("race28934", "second") }()
		wg.Wait()
		require.NoError(t, attachErr)
		require.True(t, open28934(second), "round %d: the new viewer's stream was closed by the last viewer leaving", i)
		b.mu.RLock()
		tail := b.tails["race28934"]
		b.mu.RUnlock()
		require.NotNil(t, tail, "round %d: the new viewer has no tail", i)
		tail.mu.Lock()
		_, joined := tail.subscribers["second"]
		tail.mu.Unlock()
		require.True(t, joined, "round %d: the new viewer is on a tail that is not the live one", i)
		b.Unsubscribe("race28934", "second")
	}
}

// A tmux that cannot be asked (a failed fork, a stalled server) does not end a viewer's stream; only tmux's own "can't find session" does.
func TestTmuxStreamStaysOpenWhileTmuxCannotBeAsked(t *testing.T) {
	realTmux, err := exec.LookPath("tmux")
	if err != nil {
		t.Skip("tmux not available")
	}
	b := newTestTmuxBackend(t)
	flag := filepath.Join(t.TempDir(), "broken")
	wrapper := filepath.Join(t.TempDir(), "tmux")
	asked := filepath.Join(t.TempDir(), "asked") // one line for each time the wrapper failed an ask
	script := fmt.Sprintf("#!/bin/sh\nif [ -f %q ]; then echo x >> %q; echo 'fork failed: Resource temporarily unavailable' >&2; exit 1; fi\nexec %q \"$@\"\n", flag, asked, realTmux)
	require.NoError(t, os.WriteFile(wrapper, []byte(script), 0o755))
	b.client.TmuxBin = wrapper

	require.NoError(t, b.Spawn("stall28934", "claude", t.TempDir(), "sid-stall", "sleep 600", 80, 24))
	defer b.Kill("stall28934")
	attachable28934(t, b, "stall28934")
	ch, err := b.Attach("stall28934", "viewer")
	require.NoError(t, err)

	require.NoError(t, os.WriteFile(flag, nil, 0o644))
	// the check ends the stream after tailSessionMisses misses in a row: wait until it has failed twice that many times, counted by the wrapper
	require.Eventually(t, func() bool {
		data, _ := os.ReadFile(asked)
		return strings.Count(string(data), "x") >= 2*tailSessionMisses
	}, 30*time.Second, 20*time.Millisecond, "the check asked tmux, and was failed, %d times", 2*tailSessionMisses)
	assert.True(t, open28934(ch), "a tmux that could not be asked ended the viewer's stream")
	b.Unsubscribe("stall28934", "viewer")
}

// A tail that could not start is an error to the viewer, not a dead tail left in the map for the next one.
func TestTmuxTailThatFailedToStartIsNotCached(t *testing.T) {
	b := newTestTmuxBackend(t)
	tail, err := b.startTail("gone28934", "claude-x", filepath.Join(t.TempDir(), "no", "such.log"))
	require.Error(t, err)
	assert.Nil(t, tail)
	b.mu.RLock()
	_, cached := b.tails["gone28934"]
	b.mu.RUnlock()
	assert.False(t, cached)
}

// The same race with the interleaving forced: the last viewer's Unsubscribe is in flight (held on the tail's lock) when a new viewer attaches. The new viewer must get a live stream on a live tail.
func TestTmuxAttachDuringTheLastUnsubscribeGetsALiveStream(t *testing.T) {
	b := newTestTmuxBackend(t)
	require.NoError(t, b.Spawn("force28934", "claude", t.TempDir(), "sid-force", "sleep 600", 80, 24))
	defer b.Kill("force28934")
	attachable28934(t, b, "force28934")

	for i := 0; i < 10; i++ {
		_, err := b.Attach("force28934", "first")
		require.NoError(t, err)
		b.mu.RLock()
		old := b.tails["force28934"]
		b.mu.RUnlock()

		old.mu.Lock() // holds the leaving viewer's removal where it is
		var wg sync.WaitGroup
		var second <-chan []byte
		var attachErr error
		wg.Add(2)
		go func() { defer wg.Done(); b.Unsubscribe("force28934", "first") }()
		blockedOnLock28934(t, "(*TmuxBackend).Unsubscribe") // the removal is held on the tail's lock, with b.mu taken
		go func() { defer wg.Done(); second, attachErr = b.Attach("force28934", "second") }()
		blockedOnLock28934(t, "(*TmuxBackend).Attach") // and the new viewer is waiting for b.mu behind it
		old.mu.Unlock()
		wg.Wait()

		require.NoError(t, attachErr)
		require.True(t, open28934(second), "round %d: the new viewer's stream was closed", i)
		b.mu.RLock()
		live := b.tails["force28934"]
		b.mu.RUnlock()
		require.NotNil(t, live, "round %d: no live tail", i)
		live.mu.Lock()
		_, joined := live.subscribers["second"]
		live.mu.Unlock()
		require.True(t, joined, "round %d: the new viewer is not on the live tail", i)
		b.Unsubscribe("force28934", "second")
	}
}
