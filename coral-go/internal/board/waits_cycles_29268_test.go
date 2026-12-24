package board

import (
	"context"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/timefmt"
)

func cycleStore(t *testing.T, members ...string) *Store {
	t.Helper()
	s, err := NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	for _, m := range members {
		_, err := s.Subscribe(context.Background(), "proj", m, "Job "+m, "tmux-"+m, nil, "mentions")
		require.NoError(t, err)
	}
	return s
}

func waitFor(s *Store, who, target string) error {
	_, err := s.RegisterWait(context.Background(), "proj", who, "tmux-"+who, "message", target, "r", time.Hour)
	return err
}

// #29268: two agents that each wait on the other would both stay parked: the second is refused, in words that name the other's wait.
func TestAWaitOnSomeoneWhoWaitsOnYouIsRefused(t *testing.T) {
	s := cycleStore(t, "A", "B")
	require.NoError(t, waitFor(s, "B", "A"))
	w, _ := s.GetActiveWait(context.Background(), "proj", "B")
	err := waitFor(s, "A", "B")
	require.ErrorIs(t, err, ErrWaitCycle)
	assert.Contains(t, err.Error(), "B is already waiting on you (wait #")
	assert.Contains(t, err.Error(), "reply to them instead of waiting")
	assert.Equal(t, []int64{w.ID}, err.(*WaitCycleError).Waits)
	got, _ := s.GetActiveWait(context.Background(), "proj", "A")
	assert.Nil(t, got, "the refused wait is not saved")
}

func TestAThreeAgentCircleIsRefused(t *testing.T) {
	s := cycleStore(t, "A", "B", "C")
	require.NoError(t, waitFor(s, "B", "C"))
	require.NoError(t, waitFor(s, "C", "A"))
	err := waitFor(s, "A", "B")
	require.ErrorIs(t, err, ErrWaitCycle)
	assert.Equal(t, []string{"B", "C"}, err.(*WaitCycleError).Chain)
	assert.Contains(t, err.Error(), "B waits on C")
	assert.Contains(t, err.Error(), "C waits on you")
}

// A wait "from" one's own name is allowed: a same-named member of another team ends it with a cross-team post (#28774).
func TestAWaitFromOneselfByNameIsNotRefused(t *testing.T) {
	s := cycleStore(t, "A")
	require.NoError(t, waitFor(s, "A", "A"))
}

// A job title names the member too.
func TestACircleThroughAJobTitleIsRefused(t *testing.T) {
	s := cycleStore(t, "A", "B")
	require.NoError(t, waitFor(s, "B", "Job A"))
	require.ErrorIs(t, waitFor(s, "A", "B"), ErrWaitCycle)
}

// A wait on a task waits on the task's assignee.
func TestATaskWaitMakesAnEdgeToTheAssignee(t *testing.T) {
	s := cycleStore(t, "A", "B")
	task, err := s.CreateTask(context.Background(), "proj", "t", "", "medium", "A", "B")
	require.NoError(t, err)
	_, err = s.RegisterWait(context.Background(), "proj", "A", "tmux-A", "task", taskNo(task.ID), "r", time.Hour)
	require.NoError(t, err)
	require.ErrorIs(t, waitFor(s, "B", "A"), ErrWaitCycle, "B waits on A, A waits on B's task")
}

// What names nobody in particular is never a circle: a bare wait, "any", the Operator, a target that is no member, a task nobody owns, a task the waiter owns.
func TestWaitsThatNameNobodyAreNeverRefused(t *testing.T) {
	s := cycleStore(t, "A", "B")
	ctx := context.Background()
	require.NoError(t, waitFor(s, "B", ""))
	require.NoError(t, waitFor(s, "A", "B"), "B's bare wait waits on nobody")
	_, err := s.RegisterWait(ctx, "proj", "B", "tmux-B", "any", "", "r", time.Hour)
	require.NoError(t, err)
	require.NoError(t, waitFor(s, "A", "B"))
	_, err = s.RegisterWait(ctx, "proj", "B", "tmux-B", WaitOperator, "Operator", "a question", time.Hour)
	require.NoError(t, err)
	require.NoError(t, waitFor(s, "A", "B"))
	require.NoError(t, waitFor(s, "B", "Orchestrator"), "not a member here")
	own, err := s.CreateTask(ctx, "proj", "mine", "", "medium", "B", "B")
	require.NoError(t, err)
	_, err = s.RegisterWait(ctx, "proj", "B", "tmux-B", "task", taskNo(own.ID), "r", time.Hour)
	require.NoError(t, err, "a task it owns itself")
	free, err := s.CreateTask(ctx, "proj", "free", "", "medium", "B")
	require.NoError(t, err)
	_, err = s.RegisterWait(ctx, "proj", "B", "tmux-B", "task", taskNo(free.ID), "r", time.Hour)
	require.NoError(t, err, "a task nobody owns")
}

// A wait that ran out, was answered or was cancelled blocks nothing; a wait that is replaced by the agent's own new one does not count either.
func TestFinishedWaitsDoNotBlock(t *testing.T) {
	ctx := context.Background()
	t.Run("expired", func(t *testing.T) {
		s := cycleStore(t, "A", "B")
		require.NoError(t, waitFor(s, "B", "A"))
		require.ErrorIs(t, waitFor(s, "A", "B"), ErrWaitCycle)
		past := time.Now().Add(-time.Minute).UTC().Format(timefmt.Layout) // its time ran out, without waiting for it
		_, err := s.db.ExecContext(ctx, "UPDATE board_waits SET expires_at = ? WHERE subscriber_id = 'B'", past)
		require.NoError(t, err)
		require.NoError(t, waitFor(s, "A", "B"))
	})
	t.Run("fired", func(t *testing.T) {
		s := cycleStore(t, "A", "B")
		require.NoError(t, waitFor(s, "B", "A"))
		matched, err := s.ResolveMatchingMessageWaits(ctx, "proj", "A", "@B here you go")
		require.NoError(t, err)
		require.Len(t, matched, 1)
		require.NoError(t, waitFor(s, "A", "B"))
	})
	t.Run("cancelled", func(t *testing.T) {
		s := cycleStore(t, "A", "B")
		require.NoError(t, waitFor(s, "B", "A"))
		require.NoError(t, s.CancelActiveWait(ctx, "proj", "B"))
		require.NoError(t, waitFor(s, "A", "B"))
	})
	t.Run("replaced by the same agent", func(t *testing.T) {
		s := cycleStore(t, "A", "B", "C")
		require.NoError(t, waitFor(s, "B", "A"))
		require.NoError(t, waitFor(s, "B", "C"), "B now waits on C, no longer on A")
		require.NoError(t, waitFor(s, "A", "B"))
	})
	t.Run("a refused wait keeps the old one", func(t *testing.T) {
		s := cycleStore(t, "A", "B", "C")
		require.NoError(t, waitFor(s, "A", "C"))
		require.NoError(t, waitFor(s, "B", "A"))
		require.ErrorIs(t, waitFor(s, "A", "B"), ErrWaitCycle)
		w, err := s.GetActiveWait(ctx, "proj", "A")
		require.NoError(t, err)
		require.NotNil(t, w, "A's earlier wait on C stands")
		assert.Equal(t, "C", w.TargetID)
	})
}

// A and B register at the same moment, each on the other: one is refused, never both saved. Run many rounds.
func TestTwoWaitsRegisteredAtOnceNeverMakeACircle(t *testing.T) {
	for round := 0; round < 40; round++ {
		s := cycleStore(t, "A", "B")
		var wg sync.WaitGroup
		errs := make([]error, 2)
		start := make(chan struct{})
		for i, p := range [][2]string{{"A", "B"}, {"B", "A"}} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				errs[i] = waitFor(s, p[0], p[1])
			}()
		}
		close(start)
		wg.Wait()
		refused := 0
		for _, e := range errs {
			if e != nil {
				require.ErrorIs(t, e, ErrWaitCycle)
				refused++
			}
		}
		require.Equal(t, 1, refused, "round %d: exactly one of the two is refused: %v", round, errs)
	}
}

func taskNo(n int64) string { return strconv.FormatInt(n, 10) }
