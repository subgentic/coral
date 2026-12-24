package queueroutes

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

func listOf(t *testing.T, g *resRig) map[string]map[string]any {
	t.Helper()
	code, body := g.do("operator", http.MethodGet, "/api/resources", nil)
	require.Equal(t, http.StatusOK, code)
	out := map[string]map[string]any{}
	for _, r := range body["resources"].([]any) {
		m := r.(map[string]any)
		out[m["name"].(string)] = m
	}
	return out
}

// Task #29014: the list tells a pool's slots in use (the holds on its computers), says which resource each entry claimed, and shows each agent's task and team as they are now.
func TestResourceListPoolHeldClaimedResourceAndCurrentWork(t *testing.T) {
	g := newResRig(t)
	q := g.mgr.Queue()
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "a", Slots: 1, MaxLease: time.Hour, Machine: "a"}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "b", Slots: 1, MaxLease: time.Hour, Machine: "b"}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "pool", Members: []string{"a", "b"}, MaxLease: time.Hour}))
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.subscribe("alpha", "Dev B", "Developer", false)
	g.subscribe("alpha", "Dev C", "Developer", false)

	// Dev A holds computer a by name, with no task yet; Dev B waits on the pool behind it, as does Dev C; b is held too
	code, _ := g.do("token:Dev A", "POST", "/api/resources/a/claim", map[string]any{})
	require.Equal(t, http.StatusOK, code)
	code, _ = g.do("token:Dev B", "POST", "/api/resources/b/claim", map[string]any{})
	require.Equal(t, http.StatusOK, code)
	code, _ = g.do("token:Dev C", "POST", "/api/resources/pool/claim", map[string]any{})
	require.Equal(t, http.StatusAccepted, code)

	list := listOf(t, g)
	require.EqualValues(t, 2, list["pool"]["held"], "the pool's slots in use are the holds on its computers")
	require.Empty(t, list["pool"]["holders"], "the pool's own list is still its own claims")
	for _, name := range []string{"pool", "a", "b"} {
		queue := list[name]["queue"].([]any)
		require.Len(t, queue, 1, name+" is on the one line of the shared slots")
		require.Equal(t, "pool", queue[0].(map[string]any)["resource"], "and says which resource the entry claimed")
	}

	// Dev A starts a task: its hold shows it, and the team, though the claim was made before
	task, err := g.bs.CreateTask(t.Context(), "alpha", "Build it", "", "medium", "Dev B", "Dev A")
	require.NoError(t, err)
	_, err = g.bs.ClaimTask(t.Context(), "alpha", "Dev A")
	require.NoError(t, err)
	hold := listOf(t, g)["a"]["holders"].([]any)[0].(map[string]any)
	require.EqualValues(t, task.ID, hold["task"])
	require.Equal(t, "alpha", hold["project"])

	// the task is done: the hold no longer shows it, the team stays
	_, err = g.bs.CompleteTask(t.Context(), "alpha", task.ID, "Dev A", nil)
	require.NoError(t, err)
	hold = listOf(t, g)["a"]["holders"].([]any)[0].(map[string]any)
	require.Nil(t, hold["task"], "a finished task is not shown")
	require.Equal(t, "alpha", hold["project"])
	// one resource's own read says the same
	code, one := g.do("operator", http.MethodGet, "/api/resources/a", nil)
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "alpha", one["holders"].([]any)[0].(map[string]any)["project"])
}
