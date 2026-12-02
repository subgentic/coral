package routes

import (
	"context"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/background"
)

func knowledgeLoopRunning() bool {
	buf := make([]byte, 1<<20)
	return strings.Contains(string(buf[:runtime.Stack(buf, true)]), "SetKnowledgeScheduler.func1")
}

// Task #23785 (v2.1.25 red, race (internal/startup)): the loop that makes every awake team's nightly job ended only with the process, so the leak check failed. It ends when its context does.
func TestTheKnowledgeJobLoopEndsWithItsContext(t *testing.T) {
	h := &SessionsHandler{}
	ctx, cancel := context.WithCancel(context.Background())
	h.SetKnowledgeScheduler(ctx, &background.JobScheduler{})
	assert.Eventually(t, knowledgeLoopRunning, 2*time.Second, 5*time.Millisecond, "the loop is running")
	cancel()
	assert.Eventually(t, func() bool { return !knowledgeLoopRunning() }, 5*time.Second, 10*time.Millisecond, "and it is gone once the context ends")
}
