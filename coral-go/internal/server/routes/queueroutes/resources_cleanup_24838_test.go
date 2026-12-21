package queueroutes

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

type cleanRan struct {
	mu    sync.Mutex
	lines []string
	fail  bool
	told  []string
}

func (c *cleanRan) run(_ context.Context, j resourcequeue.CleanupJob) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.lines = append(c.lines, resourcequeue.CleanupText(j.Text, j.Values))
	if c.fail {
		return errors.New("rm: Permission denied")
	}
	return nil
}
func (c *cleanRan) tell(_, text string) { c.mu.Lock(); c.told = append(c.told, text); c.mu.Unlock() }
func (c *cleanRan) ran() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.lines...)
}

var folder = []map[string]any{{"name": "folder", "kind": "template", "template": "/tmp/ts-{slot}"}}

// Task #24838 (queues slice 4): the Operator's cleanup line runs when a slot goes back, an Orchestrator's is a proposal the Operator approves, and a failure closes the slot and says so.
func TestTheOperatorsCleanupRunsWhenASlotGoesBack(t *testing.T) {
	c := &cleanRan{}
	g := newResRigWith(t, func(o *resources.Options) { o.Cleanup, o.Tell = c.run, c.tell })
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.subscribe("alpha", "Dev B", "Developer", false)
	code, def := g.do("operator", "PUT", "/api/resources/ts", map[string]any{"slots": 1, "handouts": folder, "cleanup": "rm -rf {folder}"})
	require.Equal(t, 200, code)
	assert.Equal(t, "rm -rf {folder}", def["cleanup"], "the Operator sees the text")
	g.do("token:Dev A", "POST", "/api/resources/ts/claim", map[string]any{})
	_, wait := g.do("token:Dev B", "POST", "/api/resources/ts/claim", map[string]any{})
	assert.Equal(t, false, wait["granted"])

	_, seen := g.do("token:Dev B", "GET", "/api/resources/ts", nil)
	assert.Equal(t, true, seen["has_cleanup"], "an agent sees that there is one")
	assert.Nil(t, seen["cleanup"], "never the text")

	g.do("token:Dev A", "POST", "/api/resources/ts/release", map[string]any{})
	require.Eventually(t, func() bool { return len(c.ran()) == 1 }, 3*time.Second, 10*time.Millisecond)
	assert.Equal(t, []string{"rm -rf /tmp/ts-1"}, c.ran())
	require.Eventually(t, func() bool {
		_, st := g.do("token:Dev B", "GET", "/api/resources/ts", nil)
		h, _ := st["holders"].([]any)
		return len(h) == 1
	}, 3*time.Second, 10*time.Millisecond, "the waiter gets the slot once it is clean")
}

func TestAFailedCleanupClosesTheSlotAndTellsTheTeam(t *testing.T) {
	c := &cleanRan{fail: true}
	g := newResRigWith(t, func(o *resources.Options) { o.Cleanup, o.Tell = c.run, c.tell })
	g.subscribe("alpha", "Orchestrator", "Orchestrator", true)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.do("operator", "PUT", "/api/resources/ts", map[string]any{"slots": 1, "handouts": folder, "cleanup": "rm -rf {folder}"})
	g.do("token:Dev A", "POST", "/api/resources/ts/claim", map[string]any{})
	g.do("token:Dev A", "POST", "/api/resources/ts/release", map[string]any{})
	require.Eventually(t, func() bool {
		_, st := g.do("token:Dev A", "GET", "/api/resources/ts", nil)
		d, _ := st["dirty"].([]any)
		return len(d) == 1 && d[0].(map[string]any)["failed"] == true
	}, 3*time.Second, 10*time.Millisecond)
	c.mu.Lock()
	require.Len(t, c.told, 1)
	assert.Contains(t, c.told[0], "coral-board resource clean ts")
	c.mu.Unlock()
	_, again := g.do("token:Dev A", "POST", "/api/resources/ts/claim", map[string]any{})
	assert.Equal(t, false, again["granted"], "a dirty slot is not handed out")

	c.mu.Lock()
	c.fail = false
	c.mu.Unlock()
	// A regular agent cannot trigger cleanup execution; the Orchestrator or Operator can.
	code, _ := g.do("token:Dev A", "POST", "/api/resources/ts/clean", map[string]any{})
	assert.Equal(t, 403, code)
	code, out := g.do("token:Orchestrator", "POST", "/api/resources/ts/clean", map[string]any{})
	require.Equal(t, 200, code)
	assert.EqualValues(t, 1, out["started"])
	require.Eventually(t, func() bool {
		_, st := g.do("token:Dev A", "GET", "/api/resources/ts", nil)
		h, _ := st["holders"].([]any)
		return len(h) == 1
	}, 3*time.Second, 10*time.Millisecond, "after a good retry the waiting claim gets the slot")
}

func TestAnOrchestratorsCleanupIsAProposalUntilTheOperatorApprovesItsExactText(t *testing.T) {
	c := &cleanRan{}
	g := newResRigWith(t, func(o *resources.Options) { o.Cleanup, o.Tell = c.run, c.tell })
	g.subscribe("alpha", "Orchestrator", "Orchestrator", true)
	g.subscribe("alpha", "Dev A", "Developer", false)
	code, v := g.do("token:Orchestrator", "PUT", "/api/resources/ts", map[string]any{"slots": 1, "handouts": folder, "cleanup": "rm -rf {folder}"})
	require.Equal(t, 200, code)
	assert.Nil(t, v["cleanup"], "nothing is set")
	assert.Equal(t, true, v["has_cleanup_proposal"])
	assert.Nil(t, v["cleanup_proposed"], "an agent does not read the text back")

	g.do("token:Dev A", "POST", "/api/resources/ts/claim", map[string]any{})
	g.do("token:Dev A", "POST", "/api/resources/ts/release", map[string]any{})
	time.Sleep(100 * time.Millisecond)
	assert.Empty(t, c.ran(), "an unapproved line never runs")

	code, _ = g.do("token:Orchestrator", "POST", "/api/resources/ts/cleanup/approve", map[string]any{"text": "rm -rf {folder}"})
	assert.Equal(t, 403, code, "an agent cannot approve its own")
	_, op := g.do("operator", "GET", "/api/resources/ts", nil)
	assert.Equal(t, "rm -rf {folder}", op["cleanup_proposed"], "the Operator reads it")
	code, _ = g.do("operator", "POST", "/api/resources/ts/cleanup/approve", map[string]any{"text": "rm -rf /"})
	assert.Equal(t, 400, code, "other text is not approved")
	code, _ = g.do("operator", "POST", "/api/resources/ts/cleanup/approve", map[string]any{"text": "rm -rf {folder}"})
	require.Equal(t, 200, code)
	_, after := g.do("operator", "GET", "/api/resources/ts", nil)
	assert.Equal(t, "rm -rf {folder}", after["cleanup"])
	assert.Nil(t, after["cleanup_proposed"])

	g.do("token:Dev A", "POST", "/api/resources/ts/claim", map[string]any{})
	g.do("token:Dev A", "POST", "/api/resources/ts/release", map[string]any{})
	require.Eventually(t, func() bool { return len(c.ran()) == 1 }, 3*time.Second, 10*time.Millisecond)

	code, _ = g.do("token:Orchestrator", "PUT", "/api/resources/ts", map[string]any{"slots": 1, "cleanup": "echo changed"})
	assert.Equal(t, 200, code)
	_, still := g.do("operator", "GET", "/api/resources/ts", nil)
	assert.Equal(t, "rm -rf {folder}", still["cleanup"], "an Orchestrator's change does not replace the approved line")
	assert.Equal(t, "echo changed", still["cleanup_proposed"])
}
