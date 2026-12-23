package background

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #28774 (coral-hub 370009): the all-messages floor holds routine posts while the agent works a long turn, even when an earlier mention is still unread; what is new and urgent still goes at once.

type floorRig struct {
	ctx   context.Context
	bs    *board.Store
	rt    *mockRuntime
	n     *BoardNotifier
	clock time.Time
}

func newFloorRig(t *testing.T) *floorRig {
	t.Helper()
	r := &floorRig{ctx: context.Background(), bs: testBoardStore(t), rt: &mockRuntime{}, clock: time.Date(2026, 12, 23, 8, 0, 0, 0, time.UTC)}
	r.n = NewBoardNotifier(r.bs, r.rt, time.Second)
	r.n.now = func() time.Time { return r.clock }
	r.n.SetDiscoverFn(func(context.Context) ([]AgentInfo, error) {
		return []AgentInfo{{AgentType: "codex", SessionID: "orch", DisplayName: "Orchestrator"}}, nil
	})
	_, err := r.bs.Subscribe(r.ctx, "hub", "Orchestrator", "Orchestrator", "codex-orch", nil, "all")
	require.NoError(t, err)
	_, err = r.bs.Subscribe(r.ctx, "hub", "Dev", "Backend Dev", "claude-dev", nil, "mentions")
	require.NoError(t, err)
	return r
}

func (r *floorRig) post(t *testing.T, from, body string) {
	t.Helper()
	_, err := r.bs.PostMessage(r.ctx, "hub", from, body, nil)
	require.NoError(t, err)
}

// pass runs one notifier pass and says how many nudges have gone in all.
func (r *floorRig) pass(t *testing.T) int {
	t.Helper()
	require.NoError(t, r.n.RunOnce(r.ctx))
	r.rt.mu.Lock()
	defer r.rt.mu.Unlock()
	return len(r.rt.sent)
}

func (r *floorRig) advance(d time.Duration) { r.clock = r.clock.Add(d) }

// R1: routine posts are one nudge, never read.
func TestFloorRoutinePostsAreOneNudge(t *testing.T) {
	r := newFloorRig(t)
	got := 0
	for i := 0; i < 3; i++ {
		r.post(t, "Dev", fmt.Sprintf("routine %d", i))
		got = r.pass(t)
		r.advance(10 * time.Second)
	}
	assert.Equal(t, 1, got)
}

// R2: the first post after a read wakes the agent at once.
func TestFloorFirstPostAfterARead(t *testing.T) {
	r := newFloorRig(t)
	r.post(t, "Dev", "routine 1")
	require.Equal(t, 1, r.pass(t))
	_, err := r.bs.ReadMessages(r.ctx, "hub", "Orchestrator", 100)
	require.NoError(t, err)
	require.Equal(t, 1, r.pass(t), "nothing unread: nothing sent")
	r.advance(20 * time.Second)
	r.post(t, "Dev", "routine 2")
	assert.Equal(t, 2, r.pass(t))
}

// R3: a mention already unread when the last nudge went does not make every later routine post urgent.
func TestFloorAnOldUnreadMentionDoesNotLiftTheFloorForRoutinePosts(t *testing.T) {
	r := newFloorRig(t)
	r.post(t, "Dev", "routine 1")
	require.Equal(t, 1, r.pass(t))
	r.advance(10 * time.Second)
	r.post(t, "Dev", "@Orchestrator a decision is needed")
	require.Equal(t, 2, r.pass(t), "the new mention goes at once")
	for i := 0; i < 4; i++ {
		r.advance(10 * time.Second)
		r.post(t, "Dev", fmt.Sprintf("routine after the mention %d", i))
		assert.Equal(t, 2, r.pass(t), "a routine post stays under the floor while the mention is still unread (post %d)", i)
	}
	r.advance(10 * time.Second)
	r.post(t, "Dev", "@Orchestrator a second question")
	assert.Equal(t, 3, r.pass(t), "a new mention goes at once, whatever is unread")
}

// R3: the same for the Operator's message.
func TestFloorAnOldUnreadOperatorMessageDoesNotLiftTheFloor(t *testing.T) {
	r := newFloorRig(t)
	r.post(t, "Dev", "routine 1")
	require.Equal(t, 1, r.pass(t))
	r.advance(10 * time.Second)
	r.post(t, board.OperatorName, "please look at the release")
	require.Equal(t, 2, r.pass(t), "the Operator's new message goes at once")
	r.advance(10 * time.Second)
	r.post(t, "Dev", "routine 2")
	assert.Equal(t, 2, r.pass(t), "a routine post after it stays under the floor")
	r.advance(10 * time.Second)
	r.post(t, board.OperatorName, "and one more thing")
	assert.Equal(t, 3, r.pass(t), "another Operator message goes at once")
}

// R4: each new mention is nudged, even a few seconds apart and with none read.
func TestFloorEveryNewMentionIsNudged(t *testing.T) {
	r := newFloorRig(t)
	got := 0
	for i := 0; i < 5; i++ {
		r.post(t, "Dev", fmt.Sprintf("@Orchestrator question %d", i))
		got = r.pass(t)
		r.advance(6 * time.Second)
	}
	assert.Equal(t, 5, got)
}

// A post concurrent with a read is never lost: whichever order they land in, a pass after both finish nudges exactly when something is unread.
func TestFloorAPostConcurrentWithAReadIsNeverMissed(t *testing.T) {
	for i := 0; i < 40; i++ {
		r := newFloorRig(t)
		r.post(t, "Dev", "@Orchestrator first")
		require.Equal(t, 1, r.pass(t))
		r.advance(10 * time.Second)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			_, err := r.bs.ReadMessages(r.ctx, "hub", "Orchestrator", 100)
			assert.NoError(t, err)
		}()
		go func() {
			defer wg.Done()
			_, err := r.bs.PostMessage(r.ctx, "hub", "Dev", "@Orchestrator second", nil)
			assert.NoError(t, err)
		}()
		wg.Wait()
		unread, err := r.bs.CheckUnread(r.ctx, "hub", "Orchestrator")
		require.NoError(t, err)
		got := r.pass(t)
		if unread > 0 {
			assert.Equal(t, 2, got, "run %d: the post that the read did not cover is nudged", i)
		} else {
			assert.Equal(t, 1, got, "run %d: the read covered it: no second nudge", i)
		}
	}
}

// C1: a message a wait-resolved notice told the agent of is not nudged again; a newer one is.
func TestFloorAMessageTheWaitNoticeToldIsNotNudgedAgain(t *testing.T) {
	r := newFloorRig(t)
	r.post(t, "Dev", "the message the wait was for")
	id, err := r.bs.LatestUnreadMessageID(r.ctx, "hub", "Orchestrator")
	require.NoError(t, err)
	r.bs.NoteWaitTold("hub", "Orchestrator", id)
	require.Equal(t, 0, r.pass(t), "the wait-resolved notice stood for the nudge")
	r.advance(10 * time.Second)
	r.post(t, "Dev", "a newer routine message")
	assert.Equal(t, 0, r.pass(t), "the notice counts as the last line: a routine post is under the floor")
	r.advance(10 * time.Second)
	r.post(t, "Dev", "@Orchestrator a newer mention")
	assert.Equal(t, 1, r.pass(t), "a mention newer than the notice goes at once")
}

// C1: a notice that could not be typed is lifted, and the agent is nudged after all.
func TestFloorALiftedWaitNoteNudgesAgain(t *testing.T) {
	r := newFloorRig(t)
	r.post(t, "Dev", "the message the wait was for")
	id, err := r.bs.LatestUnreadMessageID(r.ctx, "hub", "Orchestrator")
	require.NoError(t, err)
	r.bs.NoteWaitTold("hub", "Orchestrator", id)
	r.bs.ClearWaitTold("hub", "Orchestrator", id)
	assert.Equal(t, 1, r.pass(t))
}
