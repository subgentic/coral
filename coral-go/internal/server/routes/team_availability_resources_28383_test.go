package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

func TestTeamAvailabilityShowsResourcesAndScheduledWaits_28383(t *testing.T) {
	ctx := context.Background()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "s.db"))
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { _ = bs.Close() })

	term := newMockTerminal()
	h := NewSessionsHandler(db, &config.Config{LogDir: t.TempDir()}, nil, term, bs)
	ss := store.NewSessionStore(db)
	sched := store.NewScheduleStore(db)
	h.SetScheduleStore(sched)

	agents := []struct {
		name, sid string
	}{
		{"HolderQA", "bbbbbbbb-0001-4000-8000-000000000001"},
		{"QueuedDev", "bbbbbbbb-0002-4000-8000-000000000002"},
		{"SchedQA", "bbbbbbbb-0003-4000-8000-000000000003"},
		{"ExpiredHoldDev", "bbbbbbbb-0004-4000-8000-000000000004"},
		{"RecurringDev", "bbbbbbbb-0005-4000-8000-000000000005"},
		{"OtherBoardDev", "bbbbbbbb-0006-4000-8000-000000000006"},
		{"PlainIdleDev", "bbbbbbbb-0007-4000-8000-000000000007"},
	}
	for _, a := range agents {
		wd := t.TempDir()
		term.addSession("claude-"+a.sid, wd)
		require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{
			SessionID: a.sid, AgentName: a.name, AgentType: "claude", WorkingDir: wd,
		}))
		_, err := bs.Subscribe(ctx, "team", a.name, "QA", "claude-"+a.sid, nil, "")
		require.NoError(t, err)
		task, err := bs.CreateTask(ctx, "team", "work "+a.name, "", "high", "Operator", a.name)
		require.NoError(t, err)
		_, err = bs.ClaimTask(ctx, "team", a.name, task.ID)
		require.NoError(t, err)
	}

	// Resource queue: active pool hold (HolderQA on go-pool/epoch-go), active queue wait (QueuedDev),
	// expired hold (ExpiredHoldDev), and hold on another board (OtherBoardDev).
	now := time.Now().UTC()
	qNow := now
	q, err := resourcequeue.New(resourcequeue.Config{Now: func() time.Time { return qNow }})
	require.NoError(t, err)
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "epoch-go", Slots: 1, MaxLease: 2 * time.Hour}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "go-pool", Members: []string{"epoch-go"}, MaxLease: 2 * time.Hour}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "short-rig", Slots: 1, MaxLease: 5 * time.Minute}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "other-rig", Slots: 1, MaxLease: 2 * time.Hour}))

	_, err = q.Claim("go-pool", resourcequeue.Claimant{Agent: "HolderQA", Project: "team", Note: "SECRET_CLAIM_NOTE_STATUS"})
	require.NoError(t, err)
	_, err = q.Claim("go-pool", resourcequeue.Claimant{Agent: "QueuedDev", Project: "team"})
	require.NoError(t, err)
	// Claim on short-rig in the past so its lease is already expired at time.Now().
	qNow = now.Add(-20 * time.Minute)
	_, err = q.Claim("short-rig", resourcequeue.Claimant{Agent: "ExpiredHoldDev", Project: "team"})
	require.NoError(t, err)
	qNow = now
	_, err = q.Claim("other-rig", resourcequeue.Claimant{Agent: "OtherBoardDev", Project: "other-team"})
	require.NoError(t, err)
	h.SetResourceQueue(q)

	// Future one-time reminder for SchedQA -> MUST surface scheduled_wait_until and availability "waiting".
	futureOnce := now.Add(45 * time.Minute)
	_, err = sched.SaveChiefCheck(ctx, store.ChiefCheck{
		Name: "rig slot", Instruction: "SECRET_REMINDER_INSTRUCTION_STATUS",
		TargetBoard: "team", TargetSession: "bbbbbbbb-0003-4000-8000-000000000003", NotifyMode: "every_time",
		ScheduleKind: "once", At: futureOnce.Format("2006-01-02T15:04"), Timezone: "UTC",
		Enabled: true, Origin: "agent", CreatedBy: "SchedQA",
	})
	require.NoError(t, err)

	// Recurring daily reminder for RecurringDev -> MUST NOT suppress task_idle.
	_, err = sched.SaveChiefCheck(ctx, store.ChiefCheck{
		Name: "daily", Instruction: "daily check",
		TargetBoard: "team", TargetSession: "bbbbbbbb-0005-4000-8000-000000000005", NotifyMode: "every_time",
		ScheduleKind: "daily", At: "09:00", Timezone: "UTC",
		Enabled: true, Origin: "agent", CreatedBy: "RecurringDev",
	})
	require.NoError(t, err)

	req := withURLParam(httptest.NewRequest("GET", "/api/board/team/status", nil), "project", "team")
	rec := httptest.NewRecorder()
	h.teamAvailabilityUncached(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)

	body := rec.Body.String()
	assert.NotContains(t, body, "SECRET_CLAIM_NOTE_STATUS", "claim note must not leak in status JSON")
	assert.NotContains(t, body, "SECRET_REMINDER_INSTRUCTION_STATUS", "reminder instruction must not leak in status JSON")

	var resp struct {
		Agents []availableAgent `json:"agents"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	byName := map[string]availableAgent{}
	for _, a := range resp.Agents {
		byName[a.SubscriberID] = a
	}

	holder := byName["HolderQA"]
	assert.Equal(t, "busy", holder.Availability)
	assert.Equal(t, "active", holder.TaskState)
	require.Len(t, holder.ResourceHolds, 1)
	assert.Equal(t, "go-pool", holder.ResourceHolds[0].Resource)
	assert.Equal(t, "epoch-go", holder.ResourceHolds[0].Member)
	assert.Contains(t, holder.Reason, "go-pool/epoch-go")

	queued := byName["QueuedDev"]
	assert.Equal(t, "waiting", queued.Availability)
	assert.Equal(t, "active", queued.TaskState)
	require.Len(t, queued.ResourceWaits, 1)
	assert.Equal(t, "go-pool", queued.ResourceWaits[0].Resource)
	assert.Equal(t, 1, queued.ResourceWaits[0].Place)
	assert.Contains(t, queued.Reason, "go-pool")

	schedAgent := byName["SchedQA"]
	assert.Equal(t, "waiting", schedAgent.Availability)
	assert.Equal(t, "active", schedAgent.TaskState)
	assert.NotEmpty(t, schedAgent.ScheduledWaitUntil)

	// Negative controls: expired hold, recurring reminder, cross-board hold, and plain idle all remain task_idle.
	for _, who := range []string{"ExpiredHoldDev", "RecurringDev", "OtherBoardDev", "PlainIdleDev"} {
		a := byName[who]
		assert.Equal(t, "task_idle", a.Availability, "%s must remain task_idle", who)
		assert.Equal(t, "idle", a.TaskState, "%s must remain task_state idle", who)
		assert.Empty(t, a.ResourceHolds, "%s must have no active resource_holds", who)
		assert.Empty(t, a.ResourceWaits, "%s must have no active resource_waits", who)
		assert.Empty(t, a.ScheduledWaitUntil, "%s must have no scheduled_wait_until", who)
	}
}
