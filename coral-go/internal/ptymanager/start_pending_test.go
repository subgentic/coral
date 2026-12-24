package ptymanager

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

// A start spaced past MaxStartWait (the Codex first-start gap) keeps its mark for its whole delay (#18991).
func TestMarkStartPending_StandsForTheStartsOwnDelay(t *testing.T) {
	done := MarkStartPending("s-18991-long.0", 3*time.Minute)
	defer done()
	pendingStarts.Lock()
	until := pendingStarts.until["s-18991-long"]
	pendingStarts.Unlock()
	if want := time.Now().Add(3 * time.Minute); until.Before(want) {
		t.Fatalf("mark stands until %v, before the start's own %v", until, want)
	}
	if !StartPending("S-18991-LONG") {
		t.Fatal("not pending")
	}
}

func TestMarkStartPending_DoneNotesWhenItWasTyped(t *testing.T) {
	// the typed time is package state keyed by session: forget it now and at the end, so a second run (-count) or another order does not find the last one's (#21078)
	forget := func() {
		pendingStarts.Lock()
		delete(pendingStarts.until, "s-18991-typed")
		delete(pendingStarts.typed, "s-18991-typed")
		pendingStarts.Unlock()
	}
	forget()
	t.Cleanup(forget)
	done := MarkStartPending("s-18991-typed", 0)
	if _, ok := StartTypedAt("s-18991-typed"); ok {
		t.Fatal("typed before it was")
	}
	done()
	at, ok := StartTypedAt("s-18991-typed.0")
	if !ok || time.Since(at) > time.Second {
		t.Fatalf("typed time = %v, %v", at, ok)
	}
	if StartPending("s-18991-typed") {
		t.Fatal("still pending")
	}
}

// #28907: a start typed a moment ago still counts, for a grace; one typed long ago, or never, does not.
func TestStartRecent_PendingThenTypedWithinGrace(t *testing.T) {
	const name = "s-28907-recent"
	assert.False(t, StartRecent(name, StartGrace), "no start was ever marked")
	done := MarkStartPending(name+".0", 0)
	assert.True(t, StartRecent(name, StartGrace), "scheduled and not typed")
	done()
	assert.True(t, StartRecent(name, StartGrace), "typed just now")
	assert.False(t, StartRecent(name, 0), "a grace of nothing has run out at once")
}
