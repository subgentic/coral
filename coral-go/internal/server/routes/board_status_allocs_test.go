package routes

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// statusBoardWithTasks is a team of 24 live agents and open tasks open tasks (a quarter assigned to the agents, a few critical), for the status read's cost.
func statusBoardWithTasks(tb testing.TB, open int) (*SessionsHandler, func() *http.Request) {
	tb.Helper()
	db, err := storetest.Open(tb, filepath.Join(tb.TempDir(), "s.db"))
	require.NoError(tb, err)
	tb.Cleanup(func() { db.Close() })
	bs, err := boardtest.Open(filepath.Join(tb.TempDir(), "board.db"))
	require.NoError(tb, err)
	tb.Cleanup(func() { bs.Close() })
	h := NewSessionsHandler(db, &config.Config{LogDir: tb.TempDir()}, nil, newMockTerminal(), bs)
	ss := store.NewSessionStore(db)
	ctx := context.Background()
	for i := 0; i < 24; i++ {
		sid := fmt.Sprintf("aaaaaaaa-2566-4000-8000-%012d", i)
		require.NoError(tb, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentName: fmt.Sprintf("a%d", i), AgentType: "claude", WorkingDir: tb.TempDir()}))
		_, err := bs.Subscribe(ctx, "team", fmt.Sprintf("Agent %d", i), "Dev", "claude-"+sid, nil, "")
		require.NoError(tb, err)
	}
	prio := []string{"low", "medium", "high", "critical"}
	for i := 0; i < open; i++ {
		var assignee []string
		if i%4 == 0 {
			assignee = []string{fmt.Sprintf("Agent %d", i%24)}
		}
		_, err := bs.CreateTask(ctx, "team", fmt.Sprintf("Task %d: make the thing better", i), "The body.", prio[i%4], "Orchestrator", assignee...)
		require.NoError(tb, err)
	}
	return h, func() *http.Request {
		return withURLParam(httptest.NewRequest("GET", "/api/board/team/status", nil), "project", "team")
	}
}

// BenchmarkBoardStatusOpenTasks: a board's status computed with 300 and 1,500 open tasks (#25662):
// go test ./internal/server/routes -run xxx -bench BoardStatusOpenTasks -benchmem
func BenchmarkBoardStatusOpenTasks(b *testing.B) {
	for _, n := range []int{300, 1500} {
		h, req := statusBoardWithTasks(b, n)
		b.Run(fmt.Sprintf("open=%d", n), func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				h.teamAvailabilityUncached(httptest.NewRecorder(), req())
			}
		})
	}
}

// statusBody is a status answer without its clock (observed_at), the part a kept read must not change.
func statusBody(tb testing.TB, h *SessionsHandler, req func() *http.Request) string {
	tb.Helper()
	rec := httptest.NewRecorder()
	h.teamAvailabilityUncached(rec, req())
	require.Equal(tb, http.StatusOK, rec.Code)
	return observedAtRE.ReplaceAllString(rec.Body.String(), `"observed_at":""`)
}

var observedAtRE = regexp.MustCompile(`"observed_at":"[^"]*"`)

// The status keeps a board's tasks until a task changes (#25662): the kept answer is the computed one byte for byte, and each change is in the next answer.
// CORAL_STATUS_BODY_OUT=<file> writes the first answer, to diff it with the same test on the commit before.
func TestBoardStatusKeptTasksAnswer(t *testing.T) {
	h, req := statusBoardWithTasks(t, 40)
	ctx := context.Background()
	cold := statusBody(t, h, req)
	if out := os.Getenv("CORAL_STATUS_BODY_OUT"); out != "" {
		require.NoError(t, os.WriteFile(out, []byte(cold), 0o600))
	}
	require.Equal(t, cold, statusBody(t, h, req), "the kept tasks give the same answer")

	_, err := h.bs.CreateTask(ctx, "team", "A brand new task", "", "critical", "Orchestrator")
	require.NoError(t, err)
	added := statusBody(t, h, req)
	require.Contains(t, added, "A brand new task", "a new task is in the next answer")

	_, err = h.bs.ClaimTask(ctx, "team", "Agent 3")
	require.NoError(t, err)
	claimed := statusBody(t, h, req)
	require.NotEqual(t, added, claimed, "a claim is in the next answer")
	require.NotContains(t, added, `"status":"in_progress"`)
	require.Contains(t, claimed, `"status":"in_progress"`, "the claimed task is in progress in the next answer")
}

// The status read's allocation budget (#25662): with its tasks kept, a call no longer reloads and sorts every open task, so what it allocates does not grow with the
// board's open tasks. Before: about 7,750 allocations a call with 300 open tasks and 27,900 with 1,500; after: about 2,860 for both (BenchmarkBoardStatusOpenTasks).
// The margins leave room for the server's own background work, which AllocsPerRun counts too.
func TestBoardStatusAllocationBudget(t *testing.T) {
	allocs := func(open int) float64 {
		h, req := statusBoardWithTasks(t, open)
		h.teamAvailabilityUncached(httptest.NewRecorder(), req()) // the first call reads the tasks
		return testing.AllocsPerRun(20, func() { h.teamAvailabilityUncached(httptest.NewRecorder(), req()) })
	}
	small, large := allocs(200), allocs(1000)
	t.Logf("allocations a call: %.0f with 200 open tasks, %.0f with 1,000", small, large)
	require.Less(t, large, 5000.0, "a status call with 1,000 open tasks stays within its allocation budget")
	require.Less(t, large-small, 500.0, "a status call's allocations do not grow with the open tasks")
}
