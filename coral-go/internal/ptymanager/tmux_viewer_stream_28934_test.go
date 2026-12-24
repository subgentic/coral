//go:build !windows

package ptymanager

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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

// #28934: a viewer attaching while the last viewer leaves gets a stream that stays open and is written to.
func TestTmuxAttachRacingTheLastUnsubscribeKeepsItsStreamOpen(t *testing.T) {
	b := newTestTmuxBackend(t)
	require.NoError(t, b.Spawn("race28934", "claude", t.TempDir(), "sid-race", "sleep 600", 80, 24))
	defer b.Kill("race28934")
	time.Sleep(300 * time.Millisecond)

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
	script := fmt.Sprintf("#!/bin/sh\nif [ -f %q ]; then echo 'fork failed: Resource temporarily unavailable' >&2; exit 1; fi\nexec %q \"$@\"\n", flag, realTmux)
	require.NoError(t, os.WriteFile(wrapper, []byte(script), 0o755))
	b.client.TmuxBin = wrapper

	require.NoError(t, b.Spawn("stall28934", "claude", t.TempDir(), "sid-stall", "sleep 600", 80, 24))
	defer b.Kill("stall28934")
	time.Sleep(300 * time.Millisecond)
	ch, err := b.Attach("stall28934", "viewer")
	require.NoError(t, err)

	require.NoError(t, os.WriteFile(flag, nil, 0o644))
	time.Sleep(4 * tailSessionCheckEvery) // the check runs every tailSessionCheckEvery and ends the stream after tailSessionMisses misses: four rounds, each failing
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
	time.Sleep(300 * time.Millisecond)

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
		time.Sleep(100 * time.Millisecond)
		go func() { defer wg.Done(); second, attachErr = b.Attach("force28934", "second") }()
		time.Sleep(100 * time.Millisecond)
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
