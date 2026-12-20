package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28338: goalsNoticeOnRead honors goals_remind_min (default 30, custom, 0), suppresses
// repeated prints when only task seq moves, re-prints after timer elapses, prints immediately
// on goal add/close/reopen, and applies a 2-minute burst cooldown when multiple goals change at once.
func TestGoalsNoticeOnReadTimerAndBurstCooldown(t *testing.T) {
	isolateBoardEnv(t)
	dir := t.TempDir()
	t.Setenv("CORAL_DATA_DIR", dir)
	t.Setenv("CORAL_SESSION_NAME", "remind-test")
	t.Setenv("CORAL_SUBSCRIBER_ID", "Orchestrator")

	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	oldNow := boardNow
	boardNow = func() time.Time { return now }
	t.Cleanup(func() { boardNow = oldNow })

	var goalsReply string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(goalsReply))
	}))
	defer ts.Close()
	oldURL := serverURL
	serverURL = ts.URL
	t.Cleanup(func() { serverURL = oldURL })

	st := &boardState{Project: "team", JobTitle: "Orchestrator", ServerURL: ts.URL}
	saveState(st)

	runNotice := func() string {
		s := loadState()
		require.NotNil(t, s)
		var buf bytes.Buffer
		goalsNoticeOnReadTo(s, &buf)
		return buf.String()
	}

	// 1. Initial read prints open goals and persists GoalsPrintedAt + GoalsDigest.
	goalsReply = `{"goals":[{"id":3,"title":"Ship fast","state":"active","done_when":"Green"}],"seq":10,"goals_digest":"d1","goals_remind_min":30}`
	out := runNotice()
	assert.Contains(t, out, "#3 Ship fast")
	saved := loadState()
	assert.Equal(t, "d1", saved.GoalsDigest)
	assert.Equal(t, now.Format(time.RFC3339), saved.GoalsPrintedAt)

	// 2. Routine reads within 30m are quiet even as seq climbs from task transitions.
	now = now.Add(5 * time.Minute)
	goalsReply = `{"goals":[{"id":3,"title":"Ship fast","state":"active","done_when":"Green"}],"seq":15,"goals_digest":"d1","goals_remind_min":30}`
	assert.Empty(t, runNotice(), "unchanged goals_digest within 30m must stay quiet even when seq moves")

	now = now.Add(24 * time.Minute) // total 29m
	goalsReply = `{"goals":[{"id":3,"title":"Ship fast","state":"active","done_when":"Green"}],"seq":22,"goals_digest":"d1","goals_remind_min":30}`
	assert.Empty(t, runNotice(), "still inside 30m window")

	// 3. Once 30m elapses, unchanged goals re-print as a periodic reminder.
	now = now.Add(1 * time.Minute) // total 30m
	out = runNotice()
	assert.Contains(t, out, "#3 Ship fast", "re-prints when goals_remind_min elapses")
	assert.Equal(t, now.Format(time.RFC3339), loadState().GoalsPrintedAt)

	// 4. Custom cadence (10 min): quiet at 9m, re-prints at 10m.
	now = now.Add(9 * time.Minute)
	goalsReply = `{"goals":[{"id":3,"title":"Ship fast","state":"active","done_when":"Green"}],"seq":25,"goals_digest":"d1","goals_remind_min":10}`
	assert.Empty(t, runNotice())
	now = now.Add(1 * time.Minute)
	assert.Contains(t, runNotice(), "#3 Ship fast")

	// 5. goals_remind_min = 0: never re-prints unchanged goals even hours later.
	now = now.Add(3 * time.Hour)
	goalsReply = `{"goals":[{"id":3,"title":"Ship fast","state":"active","done_when":"Green"}],"seq":30,"goals_digest":"d1","goals_remind_min":0}`
	assert.Empty(t, runNotice(), "goals_remind_min=0 suppresses timer reminders")

	// 6. Goal added (digest d1 -> d2): prints immediately even with goals_remind_min=0!
	now = now.Add(10 * time.Second)
	goalsReply = `{"goals":[{"id":3,"title":"Ship fast","state":"active"},{"id":4,"title":"Cut noise","state":"active"}],"seq":31,"goals_digest":"d2","goals_remind_min":0}`
	out = runNotice()
	assert.Contains(t, out, "#4 Cut noise", "goal add prints immediately")

	// 7. Second goal change 30s later (burst: d2 -> d3): suppressed by 2-min burst cooldown.
	now = now.Add(30 * time.Second)
	goalsReply = `{"goals":[{"id":3,"title":"Ship fast","state":"active"},{"id":4,"title":"Cut noise","state":"active"},{"id":5,"title":"Third","state":"active"}],"seq":32,"goals_digest":"d3","goals_remind_min":0}`
	assert.Empty(t, runNotice(), "burst of rapid goal changes is throttled for 2 min")
	assert.Equal(t, "d2", loadState().GoalsDigest, "suppressed burst keeps old digest so catch-up runs after cooldown")

	// 8. After 2-min burst cooldown elapses, the next read catches up and prints goal #5.
	now = now.Add(2 * time.Minute)
	out = runNotice()
	assert.Contains(t, out, "#5 Third", "catches up once 2-min burst cooldown elapses")
	assert.Equal(t, "d3", loadState().GoalsDigest)
}

// Task #28338: CLI setter for per-team board settings (coral-board settings set --board <team> goals_remind_min <N>).
func TestSettingsSetBoardGoalsRemindMin(t *testing.T) {
	isolateBoardEnv(t)
	var gotMethod, gotPath string
	var gotBody map[string]any
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod, gotPath = r.Method, r.URL.Path
		gotBody = nil
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.WriteHeader(http.StatusOK)
		w.Write([]byte(`{"goals_remind_min":15}`))
	}))
	defer ts.Close()
	oldURL := serverURL
	serverURL = ts.URL
	t.Cleanup(func() { serverURL = oldURL })

	var out bytes.Buffer
	require.NoError(t, runSettings([]string{"set", "--board", "coral-go-team", "goals_remind_min", "15"}, &out))
	assert.Equal(t, http.MethodPut, gotMethod)
	assert.Equal(t, "/api/board/coral-go-team/settings", gotPath)
	assert.Equal(t, "Operator", gotBody["subscriber_id"])
	assert.Equal(t, float64(15), gotBody["goals_remind_min"])
	assert.Contains(t, out.String(), "goals_remind_min")

	// 0 is accepted cleanly.
	out.Reset()
	require.NoError(t, runSettings([]string{"set", "--board", "coral-go-team", "goals_remind_min", "0"}, &out))
	assert.Equal(t, float64(0), gotBody["goals_remind_min"])

	// Invalid values are refused before hitting the server.
	gotPath = ""
	for _, bad := range []string{"abc", "-5", fmt.Sprintf("%d", 2000)} {
		err := runSettings([]string{"set", "--board", "coral-go-team", "goals_remind_min", bad}, &out)
		assert.Error(t, err, "bad value %q should fail", bad)
		assert.Empty(t, gotPath, "bad value %q should not hit server", bad)
	}
}
