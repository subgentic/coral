package routes

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// gatedScreenTerminal is the mock terminal whose screen read waits until the test opens the gate.
type gatedScreenTerminal struct {
	*mockSessionTerminal
	gate   chan struct{}
	mu     sync.Mutex
	screen string
	reads  int
}

func (g *gatedScreenTerminal) AgentScreen(context.Context, string, string, string) (string, error) {
	g.mu.Lock()
	g.reads++
	g.mu.Unlock()
	<-g.gate
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.screen, nil
}

func (g *gatedScreenTerminal) readCount() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.reads
}

// Task #25616: a big list never waits on a screen read per agent. The first call answers "not ready" at once while the read runs in the background (one read, however many lists ask); the next call has it.
func TestABigListDoesNotWaitOnTheReadyStateScreenReadAndTheNextOneHasIt(t *testing.T) {
	_, h, mock, _ := setupSessionsTestServer(t)
	term := &gatedScreenTerminal{mockSessionTerminal: mock, gate: make(chan struct{}), screen: corpusScreen(t, "codex", "0.155.1", "idle.ansi")}
	h.terminal = term
	h.startupScreens = loginScreens{}
	sid := "00000000-0000-4000-8000-000000025616"

	assert.False(t, h.startupReadyState("codex-x", "codex", sid, true), "the first big list answers without the screen")
	assert.False(t, h.startupReadyState("codex-x", "codex", sid, true), "a second list while the read is under way answers too, and starts no second read")
	close(term.gate)
	h.startupWarmWG.Wait()
	assert.Equal(t, 1, term.readCount(), "one background read in all")
	assert.True(t, h.startupReadyState("codex-x", "codex", sid, true), "the next list has the reading")
	assert.Equal(t, 1, term.readCount(), "a fresh reading is not read again")
}

// A reading answers a big list for startupReadyWarmTTL; an older one does not, but its last value is kept.
func TestAFreshReadingAnswersAndAStaleOneDoesNot(t *testing.T) {
	var l loginScreens
	now := time.Now()
	_, _, ok := l.fresh("k", "", now, startupReadyWarmTTL)
	assert.False(t, ok, "no reading yet")
	l.read("k", "", now, func() (bool, string) { return true, "why" })
	on, why, ok := l.fresh("k", "", now.Add(startupReadyWarmTTL-time.Second), startupReadyWarmTTL)
	require.True(t, ok)
	assert.True(t, on)
	assert.Equal(t, "why", why)
	_, _, ok = l.fresh("k", "", now.Add(startupReadyWarmTTL+time.Second), startupReadyWarmTTL)
	assert.False(t, ok, "a reading older than the ttl does not answer")
	last, ok := l.last("k")
	assert.True(t, ok)
	assert.True(t, last, "but the last value is kept")
}
