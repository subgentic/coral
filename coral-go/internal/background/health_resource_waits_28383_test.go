package background

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #28383: active resource holds, active resource queue waits, and active expected/scheduled
// waits must suppress TaskOverdue ("in progress for X; the usual is Y"), stalled lines, claim
// expiry, stale-task sweep, and stale-task reminders, while keeping normal alerts for agents with
// no active hold/wait or whose hold/wait expired or was abandoned.
func TestResourceHoldAndQueueWaitSuppressOverdueAndStalled_28383(t *testing.T) {
	d := newDeviationHarness(t)
	d.member("Orchestrator", "Orchestrator", 1, 0)
	d.member("QA", "QA", 2, 0)
	d.member("QueueWorker", "Developer", 3, 0)
	d.member("IdleDev", "Developer", 4, 0)

	// Give all three a 10-minute task history so 50 minutes is well past TaskOverdue (20 min).
	for _, who := range []string{"QA", "QueueWorker", "IdleDev"} {
		d.finished(who, 5, 10*time.Minute)
		d.running(who, 49*time.Minute)
	}

	q, err := resourcequeue.New(resourcequeue.Config{Now: func() time.Time { return d.now }})
	require.NoError(t, err)
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "epoch-rig", Slots: 1, MaxLease: time.Hour}))
	_, err = q.Claim("epoch-rig", resourcequeue.Claimant{Agent: "QA", Project: "team", Note: "SECRET_CLAIM_NOTE_28383"})
	require.NoError(t, err)
	_, err = q.Claim("epoch-rig", resourcequeue.Claimant{Agent: "QueueWorker", Project: "team"})
	require.NoError(t, err)
	d.m.SetResourceQueue(q)

	out := d.check()
	assert.NotContains(t, out, "QA: #", "active resource holder must not trigger TaskOverdue: "+out)
	assert.NotContains(t, out, "QueueWorker: #", "active resource queue waiter must not trigger TaskOverdue: "+out)
	assert.Contains(t, out, "IdleDev: #", "agent with no hold/wait must still trigger TaskOverdue: "+out)
	assert.Contains(t, out, "epoch-rig", "health check roster must make resource hold/queue visible: "+out)
	assert.NotContains(t, out, "SECRET_CLAIM_NOTE_28383", "claim note prose must never leak into health check")
}

func TestResourceHoldAndQueueWaitSuppressStalled_28383(t *testing.T) {
	h := newCheckHarness(t)
	ctx := context.Background()
	h.member("Orchestrator", "Orchestrator", 1, 0)
	for _, who := range []string{"QA", "QueueWorker", "SilentDev"} {
		task, err := h.s.CreateTask(ctx, "team", "work "+who, "", "high", "Operator", who)
		require.NoError(t, err)
		_, err = h.s.ClaimTask(ctx, "team", who, task.ID)
		require.NoError(t, err)
	}
	h.now = h.now.Add(6 * time.Hour)
	h.member("QA", "QA", 2, 6*time.Hour)
	h.member("QueueWorker", "Developer", 3, 6*time.Hour)
	h.member("SilentDev", "Developer", 4, 6*time.Hour)

	q, err := resourcequeue.New(resourcequeue.Config{Now: func() time.Time { return h.now }})
	require.NoError(t, err)
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "go-pool", Slots: 1, MaxLease: time.Hour}))
	_, err = q.Claim("go-pool", resourcequeue.Claimant{Agent: "QA", Project: "team"})
	require.NoError(t, err)
	_, err = q.Claim("go-pool", resourcequeue.Claimant{Agent: "QueueWorker", Project: "team"})
	require.NoError(t, err)
	h.m.SetResourceQueue(q)

	out := h.checkTo("Orchestrator")
	assert.NotContains(t, out, "QA's #", "active resource holder must not be flagged stalled: "+out)
	assert.NotContains(t, out, "QueueWorker's #", "active resource queue waiter must not be flagged stalled: "+out)
	assert.Contains(t, out, "SilentDev's #", "agent with no hold/wait must still be flagged stalled: "+out)
	assert.Contains(t, out, "go-pool", "health check roster must show active resource queue state: "+out)
	assert.Contains(t, out, "1 working · 1 waiting", "holder should count as working and queue waiter as waiting: "+out)
}

func TestScheduledWaitsAndBoardWaitSuppressOverdueAndStalled_28383(t *testing.T) {
	d := newDeviationHarness(t)
	ctx := context.Background()

	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "sched.db"))
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	ss := store.NewScheduleStore(db)

	d.member("Orchestrator", "Orchestrator", 1, 0)
	d.member("OnceQA", "QA", 2, 0)
	d.member("TaskRemQA", "QA", 3, 0)
	d.member("BoardWaitQA", "QA", 4, 0)
	d.member("RecurringDev", "Developer", 5, 0)
	d.member("PastOnceDev", "Developer", 6, 0)

	sid := func(n int) string { return fmt.Sprintf("%08d-0000-0000-0000-000000000000", n) }
	for _, who := range []string{"OnceQA", "TaskRemQA", "BoardWaitQA", "RecurringDev", "PastOnceDev"} {
		d.finished(who, 5, 10*time.Minute)
	}
	d.running("OnceQA", 49*time.Minute)
	taskRemID := d.running("TaskRemQA", 49*time.Minute)
	d.running("BoardWaitQA", 49*time.Minute)
	d.running("RecurringDev", 49*time.Minute)
	d.running("PastOnceDev", 49*time.Minute)

	// Future one-time reminder for OnceQA -> MUST suppress.
	futureOnce := d.now.UTC().Add(30 * time.Minute)
	_, err = ss.SaveChiefCheck(ctx, store.ChiefCheck{
		Name: "rig check", Instruction: "SECRET_SCHEDULE_TEXT_28383",
		TargetBoard: "team", TargetSession: sid(2), NotifyMode: "every_time",
		ScheduleKind: "once", At: futureOnce.Format("2006-01-02T15:04"), Timezone: "UTC",
		Enabled: true, Origin: "agent", CreatedBy: "OnceQA",
	})
	require.NoError(t, err)

	// Future task.RemindAt for TaskRemQA -> MUST suppress.
	require.NoError(t, d.s.SetTaskRemindAt(ctx, "team", taskRemID, d.now.UTC().Add(45*time.Minute)))

	// Active coral-board wait for BoardWaitQA -> MUST suppress.
	d.wait(4, "BoardWaitQA", "commit", "abc123")

	// Recurring daily reminder for RecurringDev -> MUST NOT suppress.
	_, err = ss.SaveChiefCheck(ctx, store.ChiefCheck{
		Name: "daily standup", Instruction: "daily check",
		TargetBoard: "team", TargetSession: sid(5), NotifyMode: "every_time",
		ScheduleKind: "daily", At: "09:00", Timezone: "UTC",
		Enabled: true, Origin: "agent", CreatedBy: "RecurringDev",
	})
	require.NoError(t, err)

	// Past one-time reminder for PastOnceDev -> MUST NOT suppress.
	pastOnce := d.now.UTC().Add(-15 * time.Minute)
	_, err = ss.SaveChiefCheck(ctx, store.ChiefCheck{
		Name: "expired check", Instruction: "past check",
		TargetBoard: "team", TargetSession: sid(6), NotifyMode: "every_time",
		ScheduleKind: "once", At: pastOnce.Format("2006-01-02T15:04"), Timezone: "UTC",
		Enabled: true, Origin: "agent", CreatedBy: "PastOnceDev",
	})
	require.NoError(t, err)

	d.m.SetScheduledWaits(ScheduledWaitsFromStore(ss))
	out := d.check()
	assert.NotContains(t, out, "OnceQA: #", "future one-time scheduled wait must suppress TaskOverdue: "+out)
	assert.NotContains(t, out, "TaskRemQA: #", "future task RemindAt must suppress TaskOverdue: "+out)
	assert.NotContains(t, out, "BoardWaitQA: #", "active coral-board wait must suppress TaskOverdue: "+out)
	assert.Contains(t, out, "RecurringDev: #", "recurring daily reminder must NOT suppress TaskOverdue: "+out)
	assert.Contains(t, out, "PastOnceDev: #", "past one-time reminder must NOT suppress TaskOverdue: "+out)
	assert.Contains(t, out, "OnceQA scheduled until ", "scheduled wait must be visible in roster: "+out)
	assert.NotContains(t, out, "SECRET_SCHEDULE_TEXT_28383", "reminder prose must never leak into health check")
}

func TestHealthNudgesSuppressStaleRemindersForResourcesAndScheduledWaits_28383(t *testing.T) {
	n := newNudgeHarness(t, "")
	ctx := context.Background()

	type agentCase struct {
		name, sid  string
		wantNudged bool
	}
	cases := []agentCase{
		{"HolderQA", "aaaaaaaa-0001-4000-8000-000000000001", false},
		{"QueuedDev", "aaaaaaaa-0002-4000-8000-000000000002", false},
		{"SchedQA", "aaaaaaaa-0003-4000-8000-000000000003", false},
		{"TaskRemQA", "aaaaaaaa-0004-4000-8000-000000000004", false},
		{"ExpiredHoldDev", "aaaaaaaa-0005-4000-8000-000000000005", true},
		{"AwayQueueDev", "aaaaaaaa-0006-4000-8000-000000000006", true},
		{"OtherBoardDev", "aaaaaaaa-0007-4000-8000-000000000007", true},
		{"NoWaitDev", "aaaaaaaa-0008-4000-8000-000000000008", true},
	}
	taskIDs := map[string]int64{}
	for _, c := range cases {
		n.agent(c.name, c.sid)
		task, err := n.bs.CreateTask(ctx, "team", "work "+c.name, "", "high", "Operator", c.name)
		require.NoError(t, err)
		_, err = n.bs.ClaimTask(ctx, "team", c.name, task.ID)
		require.NoError(t, err)
		taskIDs[c.name] = task.ID
		n.sig[c.sid] = agentSignal{Since: n.now, LastEvent: n.now}
	}

	// Set up resource queue: clock tracks n.now.
	qNow := n.now
	q, err := resourcequeue.New(resourcequeue.Config{Now: func() time.Time { return qNow }})
	require.NoError(t, err)
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "epoch-rig", Slots: 1, MaxLease: 2 * time.Hour}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "short-rig", Slots: 1, MaxLease: 10 * time.Minute}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "other-rig", Slots: 1, MaxLease: 2 * time.Hour}))

	// Active holder + active waiter + away waiter on epoch-rig.
	_, err = q.Claim("epoch-rig", resourcequeue.Claimant{Agent: "HolderQA", Project: "team"})
	require.NoError(t, err)
	_, err = q.Claim("epoch-rig", resourcequeue.Claimant{Agent: "QueuedDev", Project: "team"})
	require.NoError(t, err)
	_, err = q.Claim("epoch-rig", resourcequeue.Claimant{Agent: "AwayQueueDev", Project: "team"})
	require.NoError(t, err)
	require.NoError(t, q.Leave("epoch-rig", "AwayQueueDev", time.Hour)) // stepped away -> must NOT suppress

	// Short lease hold that will be expired by the time nudges run (+40 min > 10 min MaxLease).
	_, err = q.Claim("short-rig", resourcequeue.Claimant{Agent: "ExpiredHoldDev", Project: "team"})
	require.NoError(t, err)

	// Hold tagged with another board -> must NOT suppress on "team".
	_, err = q.Claim("other-rig", resourcequeue.Claimant{Agent: "OtherBoardDev", Project: "other-team"})
	require.NoError(t, err)

	n.h.SetResourceQueue(q)
	n.h.SetScheduledWaits(func(_ context.Context, now time.Time) []ScheduledWaitInfo {
		return []ScheduledWaitInfo{
			{Project: "team", SessionID: "aaaaaaaa-0003-4000-8000-000000000003", Until: now.Add(30 * time.Minute)},
		}
	})
	require.NoError(t, n.bs.SetTaskRemindAt(ctx, "team", taskIDs["TaskRemQA"], n.now.Add(2*time.Hour)))

	qNow = n.now.Add(40 * time.Minute)
	n.run(40 * time.Minute)

	for _, c := range cases {
		got := n.sentTo(c.name)
		if c.wantNudged {
			assert.NotEmpty(t, got, "%s must still receive stale reminder", c.name)
		} else {
			assert.Empty(t, got, "%s must NOT receive stale reminder while actively holding/queued/scheduled: %v", c.name, got)
		}
	}
}

func TestExpireClaimsAndStaleSweepRespectResourcesAndScheduledWaits_28383(t *testing.T) {
	t.Run("expireClaims skips active holder, queue waiter, board wait, and scheduled wait", func(t *testing.T) {
		h := newCheckHarness(t)
		ctx := context.Background()
		hs := h.s.GetHealthSettings(ctx, "team")
		hs.ClaimExpireHours = 2
		require.NoError(t, h.s.SetHealthSettings(ctx, "team", hs))

		h.member("Orchestrator", "Orchestrator", 1, 0)
		ids := map[string]int64{}
		for _, who := range []string{"Holder", "Queued", "BoardWait", "Scheduled", "ExpiredHold", "Idle"} {
			task, err := h.s.CreateTask(ctx, "team", "task "+who, "", "high", "Operator", who)
			require.NoError(t, err)
			_, err = h.s.ClaimTask(ctx, "team", who, task.ID)
			require.NoError(t, err)
			ids[who] = task.ID
		}
		h.member("Holder", "QA", 2, 3*time.Hour)
		h.member("Queued", "Dev", 3, 3*time.Hour)
		h.member("BoardWait", "Dev", 4, 3*time.Hour)
		h.member("Scheduled", "QA", 5, 3*time.Hour)
		h.member("ExpiredHold", "Dev", 6, 3*time.Hour)
		h.member("Idle", "Dev", 7, 3*time.Hour)
		h.wait(4, "BoardWait", "commit", "def456")

		qNow := h.now
		q, err := resourcequeue.New(resourcequeue.Config{Now: func() time.Time { return qNow }})
		require.NoError(t, err)
		require.NoError(t, q.Define(resourcequeue.Resource{Key: "epoch-rig", Slots: 1, MaxLease: 6 * time.Hour}))
		require.NoError(t, q.Define(resourcequeue.Resource{Key: "short-rig", Slots: 1, MaxLease: 10 * time.Minute}))
		_, err = q.Claim("epoch-rig", resourcequeue.Claimant{Agent: "Holder", Project: "team"})
		require.NoError(t, err)
		_, err = q.Claim("epoch-rig", resourcequeue.Claimant{Agent: "Queued", Project: "team"})
		require.NoError(t, err)
		_, err = q.Claim("short-rig", resourcequeue.Claimant{Agent: "ExpiredHold", Project: "team"})
		require.NoError(t, err)
		h.m.SetResourceQueue(q)
		h.m.SetScheduledWaits(func(_ context.Context, now time.Time) []ScheduledWaitInfo {
			return []ScheduledWaitInfo{
				{Project: "team", SessionID: fmt.Sprintf("%08d-0000-0000-0000-000000000000", 5), Until: now.Add(time.Hour)},
			}
		})

		h.now = h.now.Add(4 * time.Hour)
		qNow = h.now
		_ = h.checkTo("Orchestrator")

		statusOf := func(who string) string {
			got, err := h.s.GetTask(ctx, "team", ids[who])
			require.NoError(t, err)
			return got.Status
		}
		assert.Equal(t, "in_progress", statusOf("Holder"), "active resource holder must not be requeued")
		assert.Equal(t, "in_progress", statusOf("Queued"), "active queue waiter must not be requeued")
		assert.Equal(t, "in_progress", statusOf("BoardWait"), "coral-board waiter must not be requeued")
		assert.Equal(t, "in_progress", statusOf("Scheduled"), "active scheduled waiter must not be requeued")
		assert.Equal(t, "pending", statusOf("ExpiredHold"), "expired resource lease must still expire claim")
		assert.Equal(t, "pending", statusOf("Idle"), "idle owner with no hold/wait must still expire claim")
	})

	t.Run("staleSweepText skips in_progress tasks with active resource or expected wait", func(t *testing.T) {
		now := time.Date(2026, 12, 20, 20, 0, 0, 0, time.UTC)
		old := now.Add(-48 * time.Hour).Format(time.RFC3339)
		assign := func(s string) *string { return &s }
		in := staleInput{
			Now: now,
			Open: []board.Task{
				{ID: 1, Title: "running on rig", Status: "in_progress", AssignedTo: assign("QA"), CreatedAt: old, ClaimedAt: &old},
				{ID: 2, Title: "scheduled wait", Status: "in_progress", AssignedTo: assign("Sched"), CreatedAt: old, ClaimedAt: &old},
				{ID: 3, Title: "task wait-on", Status: "in_progress", AssignedTo: assign("WaitTask"), CreatedAt: old, ClaimedAt: &old},
				{ID: 4, Title: "truly stale", Status: "in_progress", AssignedTo: assign("StaleDev"), CreatedAt: old, ClaimedAt: &old},
			},
			ActiveOnResource:  map[string]bool{"qa": true},
			ExpectedWaitAgent: map[string]bool{"sched": true},
			ExpectedWaitTask:  map[int64]bool{3: true},
			Title:             func(s string) string { return s },
		}
		text, n := staleSweepText(in)
		assert.Equal(t, 1, n)
		assert.Contains(t, text, "#4 truly stale")
		assert.NotContains(t, text, "#1")
		assert.NotContains(t, text, "#2")
		assert.NotContains(t, text, "#3")
	})
}

func TestResourceHoldDoesNotSpamHealthCheck_28383(t *testing.T) {
	h := newCheckHarness(t)
	ctx := context.Background()
	hs := h.s.GetHealthSettings(ctx, "team")
	hs.HeartbeatMin = 0
	hs.AllClear = false
	require.NoError(t, h.s.SetHealthSettings(ctx, "team", hs))

	h.member("Orchestrator", "Orchestrator", 1, 0)
	h.member("QA", "QA", 2, 0)
	goal, err := h.s.CreateGoal(ctx, "team", board.GoalInput{Title: "Rig test", DoneWhen: "Green", CreatedBy: "Operator"})
	require.NoError(t, err)
	task, err := h.s.CreateTask(ctx, "team", "rig run", "", "high", "Operator", "QA")
	require.NoError(t, err)
	require.NoError(t, h.s.SetTaskGoal(ctx, "team", task.ID, &goal.ID))
	_, err = h.s.ClaimTask(ctx, "team", "QA", task.ID)
	require.NoError(t, err)
	qaSID := fmt.Sprintf("%08d-0000-0000-0000-000000000000", 2)
	h.sig[qaSID] = agentSignal{InTurn: true, Since: h.now, LastEvent: h.now}

	// First scan establishes baseline (all clear -> nothing sent).
	h.m.scan(ctx)
	assert.Empty(t, h.sent["Orchestrator"])

	// Now QA claims a resource slot and stops being in-turn (e.g., waiting on long remote run).
	q, err := resourcequeue.New(resourcequeue.Config{Now: func() time.Time { return h.now }})
	require.NoError(t, err)
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "frontier", Slots: 1, MaxLease: time.Hour}))
	_, err = q.Claim("frontier", resourcequeue.Claimant{Agent: "QA", Project: "team"})
	require.NoError(t, err)
	h.m.SetResourceQueue(q)
	h.sig[qaSID] = agentSignal{InTurn: false, Since: h.now.Add(-45 * time.Minute), LastEvent: h.now.Add(-45 * time.Minute)}

	h.now = h.now.Add(15 * time.Minute)
	h.m.scan(ctx)
	assert.Empty(t, h.sent["Orchestrator"], "claiming a resource slot must not trigger a spurious health check")
}
