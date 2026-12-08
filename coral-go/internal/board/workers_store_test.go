package board

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestWorkerStoreCrud(t *testing.T) {
	ctx := context.Background()
	bs := testStore(t)
	w, err := bs.SaveWorker(ctx, "team", "", Worker{Name: "Reviewer", AgentType: "claude", Instructions: "Read only."}, false)
	require.NoError(t, err)
	require.Equal(t, "Reviewer", w.Name)
	_, err = bs.SaveWorker(ctx, "team", "", Worker{Name: "reviewer", AgentType: "codex"}, false)
	require.ErrorIs(t, err, ErrWorkerExists, "names are unique in any case")
	_, err = bs.SaveWorker(ctx, "other", "", Worker{Name: "Reviewer", AgentType: "codex"}, false)
	require.NoError(t, err, "another team has its own list")
	got, err := bs.SaveWorker(ctx, "team", "REVIEWER", Worker{Name: "Checker", AgentType: "claude"}, true)
	require.NoError(t, err)
	require.Equal(t, w.CreatedAt, got.CreatedAt, "an edit keeps the worker's age")
	_, err = bs.GetWorker(ctx, "team", "Reviewer")
	require.ErrorIs(t, err, ErrWorkerNotFound)
	list, err := bs.ListWorkers(ctx, "team")
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.NoError(t, bs.RecordWorkerLaunch(ctx, "team", "claude-1", "Checker", 7))
	m, _ := bs.WorkerLaunches(ctx, "team")
	require.Equal(t, "Checker", m["claude-1"])
	require.NoError(t, bs.DeleteWorker(ctx, "team", "checker"))
	require.ErrorIs(t, bs.DeleteWorker(ctx, "team", "checker"), ErrWorkerNotFound)
	for i := 0; i < MaxWorkersPerTeam; i++ {
		_, err = bs.SaveWorker(ctx, "full", "", Worker{Name: string(rune('A' + i)), AgentType: "claude"}, false)
		require.NoError(t, err)
	}
	_, err = bs.SaveWorker(ctx, "full", "", Worker{Name: "Z", AgentType: "claude"}, false)
	require.ErrorIs(t, err, ErrWorkerLimit)
}

// #25138: a worker carries the capabilities of its role. They are cleaned, an empty set is none, and a row saved before the field (no "capabilities") reads back as none.
func TestWorkerCapabilitiesAreCleanedAndRoundTrip(t *testing.T) {
	ctx := context.Background()
	bs := testStore(t)
	w := Worker{Name: "Reader", AgentType: "claude", Capabilities: &WorkerCapabilities{Allow: []string{" file_read ", "", "shell:go test *"}, Deny: []string{"web_access"}}}
	require.Empty(t, CleanWorker(&w))
	require.Equal(t, []string{"file_read", "shell:go test *"}, w.Capabilities.Allow, "blank rules are dropped and the rest trimmed")

	saved, err := bs.SaveWorker(ctx, "team", "", w, false)
	require.NoError(t, err)
	require.Equal(t, w.Capabilities, saved.Capabilities)
	got, err := bs.GetWorker(ctx, "team", "reader")
	require.NoError(t, err)
	require.Equal(t, &WorkerCapabilities{Allow: []string{"file_read", "shell:go test *"}, Deny: []string{"web_access"}}, got.Capabilities, "what is saved is what comes back")
	list, err := bs.ListWorkers(ctx, "team")
	require.NoError(t, err)
	require.Equal(t, got.Capabilities, list[0].Capabilities)

	empty := Worker{Name: "Plain", AgentType: "claude", Capabilities: &WorkerCapabilities{Allow: []string{" "}}}
	require.Empty(t, CleanWorker(&empty))
	require.Nil(t, empty.Capabilities, "an empty set is the launch's default")

	tooMany := Worker{Name: "Many", AgentType: "claude", Capabilities: &WorkerCapabilities{Allow: make([]string, MaxWorkerCapRules+1)}}
	for i := range tooMany.Capabilities.Allow {
		tooMany.Capabilities.Allow[i] = "shell:x"
	}
	require.NotEmpty(t, CleanWorker(&tooMany))
	long := Worker{Name: "Long", AgentType: "claude", Capabilities: &WorkerCapabilities{Deny: []string{string(make([]byte, 600))}}}
	long.Capabilities.Deny[0] = strings.Repeat("x", 600)
	require.NotEmpty(t, CleanWorker(&long))

	// a row written before the field existed
	_, err = bs.db.ExecContext(ctx, `INSERT INTO team_workers (board_id, name_key, name, setup, created_at, updated_at) VALUES ('old', 'legacy', 'Legacy', '{"name":"Legacy","agent_type":"claude"}', 'x', 'x')`)
	require.NoError(t, err)
	old, err := bs.GetWorker(ctx, "old", "Legacy")
	require.NoError(t, err)
	require.Nil(t, old.Capabilities)
}
