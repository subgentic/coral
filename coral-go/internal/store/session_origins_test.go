package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func originFixture(t *testing.T) (*SessionStore, context.Context) {
	t.Helper()
	s := NewSessionStore(openTestDB(t))
	ctx := context.Background()
	stamp := "2026-12-14T10:00:00Z"
	for _, id := range []string{"mine", "job-run", "api-run", "wf-step", "other"} {
		require.NoError(t, s.UpsertSessionIndex(ctx, &SessionIndex{SessionID: id, SourceType: "claude", SourceFile: "/fixture/" + id, FirstTimestamp: &stamp, LastTimestamp: &stamp, MessageCount: 2, AgentName: id}))
	}
	return s, ctx
}

func listIDs(t *testing.T, s *SessionStore, ctx context.Context, p SessionListParams) []string {
	t.Helper()
	p.PageSize = 50
	r, err := s.ListSessionsPaged(ctx, p)
	require.NoError(t, err)
	out := []string{}
	for _, v := range r.Sessions {
		out = append(out, v.SessionID)
	}
	return out
}

// One origin per kind of automated run; the list leaves them out on request, counts them, and keeps them otherwise.
func TestAutomatedSessionsAreLeftOutOfTheListOnRequest(t *testing.T) {
	s, ctx := originFixture(t)
	require.NoError(t, s.SetSessionOrigin(ctx, "job-run", OriginJob, "11"))
	require.NoError(t, s.SetSessionOrigin(ctx, "api-run", OriginOneshot, "12"))
	require.NoError(t, s.SetSessionOrigin(ctx, "wf-step", OriginWorkflow, "13"))

	assert.Len(t, listIDs(t, s, ctx, SessionListParams{}), 5, "nothing is left out unless asked")
	assert.ElementsMatch(t, []string{"mine", "other"}, listIDs(t, s, ctx, SessionListParams{ExcludeAutomated: true}))
	assert.ElementsMatch(t, []string{"job-run", "api-run"}, listIDs(t, s, ctx, SessionListParams{Search: "-run"}))
	assert.Empty(t, listIDs(t, s, ctx, SessionListParams{ExcludeAutomated: true, Search: "-run"}), "a search by name leaves them out too")
	n, err := s.CountAutomatedSessions(ctx, SessionListParams{ExcludeAutomated: true})
	require.NoError(t, err)
	assert.Equal(t, 3, n)
	n, err = s.CountAutomatedSessions(ctx, SessionListParams{ExcludeAutomated: true, Search: "-run"})
	require.NoError(t, err)
	assert.Equal(t, 2, n, "the count follows the search")

	for id, want := range map[string][2]string{"job-run": {OriginJob, "11"}, "api-run": {OriginOneshot, "12"}, "wf-step": {OriginWorkflow, "13"}, "mine": {"", ""}} {
		o, ref, err := s.SessionOrigin(ctx, id)
		require.NoError(t, err)
		assert.Equal(t, want, [2]string{o, ref}, id)
	}
	require.NoError(t, s.SetSessionOrigin(ctx, "job-run", OriginWorkflow, "99"))
	o, ref, _ := s.SessionOrigin(ctx, "job-run")
	assert.Equal(t, [2]string{OriginJob, "11"}, [2]string{o, ref}, "the first launch decides")
}

// Sessions that ran before the origin was recorded are classified from the run that links them: idempotent and never over an answer already given.
func TestBackfillClassifiesEarlierRunsOnceAndSafely(t *testing.T) {
	s, ctx := originFixture(t)
	db := s.db
	oneshot, err := NewScheduleStore(db).GetOrCreateSentinelJob(ctx)
	require.NoError(t, err)
	res, err := db.ExecContext(ctx, `INSERT INTO scheduled_jobs(name, cron_expr, timezone, agent_type, repo_path, prompt, created_at, updated_at) VALUES ('nightly', '0 3 * * *', 'UTC', 'claude', '/fixture', 'p', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`)
	require.NoError(t, err)
	jobID, _ := res.LastInsertId()
	for _, r := range []struct {
		job int64
		id  string
	}{{jobID, "job-run"}, {oneshot, "api-run"}} {
		_, err = db.ExecContext(ctx, `INSERT INTO scheduled_runs(job_id, scheduled_at, status, session_id, created_at) VALUES (?, '2026-12-01T00:00:00Z', 'completed', ?, '2026-12-01T00:00:00Z')`, r.job, r.id)
		require.NoError(t, err)
	}
	wf, err := db.ExecContext(ctx, `INSERT INTO workflows(name, created_at, updated_at) VALUES ('w', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`)
	require.NoError(t, err)
	wfID, _ := wf.LastInsertId()
	_, err = db.ExecContext(ctx, `INSERT INTO workflow_runs(workflow_id, status, step_results, created_at) VALUES (?, 'completed', '[{"name":"a"},{"name":"b","session_id":"wf-step"}]', '2026-12-01T00:00:00Z')`, wfID)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO workflow_runs(workflow_id, status, step_results, created_at) VALUES (?, 'completed', 'not json session_id', '2026-12-01T00:00:00Z')`, wfID)
	require.NoError(t, err)
	require.NoError(t, s.RegisterLiveSession(ctx, &LiveSession{SessionID: "other", AgentName: "other", AgentType: "claude", WorkingDir: "/fixture", IsJob: 1}))
	require.NoError(t, s.SetSessionOrigin(ctx, "api-run", OriginJob, "7"))

	n, err := s.BackfillSessionOrigins(ctx)
	require.NoError(t, err, "a run's unreadable step results do not fail the backfill")
	assert.Equal(t, 3, n)
	for id, want := range map[string]string{"job-run": OriginJob, "api-run": OriginJob, "wf-step": OriginWorkflow, "other": OriginJob, "mine": ""} {
		o, _, err := s.SessionOrigin(ctx, id)
		require.NoError(t, err)
		assert.Equal(t, want, o, id)
	}
	n, err = s.BackfillSessionOrigins(ctx)
	require.NoError(t, err)
	assert.Zero(t, n, "a second pass adds nothing")
	assert.ElementsMatch(t, []string{"mine"}, listIDs(t, s, ctx, SessionListParams{ExcludeAutomated: true}))
}

// A folder's number is its list's total: with automated runs left out the counts leave them out and say how many.
func TestFolderCountsLeaveOutAutomatedRunsAndSayHowMany(t *testing.T) {
	s, ctx := originFixture(t)
	require.NoError(t, s.SetSessionOrigin(ctx, "job-run", OriginJob, "11"))
	require.NoError(t, s.SetSessionOrigin(ctx, "wf-step", OriginWorkflow, "13"))

	hidden, err := s.CountChatFoldersShowing(ctx, nil, false)
	require.NoError(t, err)
	assert.Equal(t, 3, hidden.All)
	assert.Equal(t, 2, hidden.Automated)
	assert.Equal(t, 3, hidden.ByAgentType["claude"])

	shown, err := s.CountChatFoldersShowing(ctx, nil, true)
	require.NoError(t, err)
	assert.Equal(t, 5, shown.All)
	assert.Zero(t, shown.Automated, "nothing is left out, so nothing is said to be")

	all, err := s.CountChatFolders(ctx, nil)
	require.NoError(t, err)
	assert.Equal(t, 5, all.All, "the older call still counts every chat")
}

// #26606: a start reads only the runs it has not read. A marker in store_meta holds the last workflow and scheduled run read, never passing a workflow run that is still going.
func TestBackfillSkipsRunsItAlreadyRead(t *testing.T) {
	s, ctx := originFixture(t)
	db := s.db
	wf, err := db.ExecContext(ctx, `INSERT INTO workflows(name, created_at, updated_at) VALUES ('w', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`)
	require.NoError(t, err)
	wfID, _ := wf.LastInsertId()
	addRun := func(status, steps string) int64 {
		res, err := db.ExecContext(ctx, `INSERT INTO workflow_runs(workflow_id, status, step_results, created_at) VALUES (?, ?, ?, '2026-12-01T00:00:00Z')`, wfID, status, steps)
		require.NoError(t, err)
		id, _ := res.LastInsertId()
		return id
	}
	done := addRun("completed", `[{"session_id":"wf-step"}]`)
	going := addRun("running", `[{"name":"a"}]`)
	later := addRun("completed", `[{"session_id":"other"}]`)
	n, err := s.BackfillSessionOrigins(ctx)
	require.NoError(t, err)
	assert.Equal(t, 2, n, "the finished runs are read; the running one has no session yet")

	// A read run is not read again: its steps change under the marker and the change is not seen.
	_, err = db.ExecContext(ctx, `UPDATE workflow_runs SET step_results = '[{"session_id":"mine"}]' WHERE id = ?`, done)
	require.NoError(t, err)
	n, err = s.BackfillSessionOrigins(ctx)
	require.NoError(t, err)
	assert.Zero(t, n, "a run already read is skipped")
	o, _, _ := s.SessionOrigin(ctx, "mine")
	assert.Empty(t, o)

	// The run that was still going is read once it has finished, though runs after it were read before.
	_, err = db.ExecContext(ctx, `UPDATE workflow_runs SET status = 'completed', step_results = '[{"session_id":"api-run"}]' WHERE id = ?`, going)
	require.NoError(t, err)
	n, err = s.BackfillSessionOrigins(ctx)
	require.NoError(t, err)
	assert.Equal(t, 1, n)
	o, _, _ = s.SessionOrigin(ctx, "api-run")
	assert.Equal(t, OriginWorkflow, o)

	// And a new run is read.
	addRun("completed", `[{"session_id":"mine"}]`)
	n, err = s.BackfillSessionOrigins(ctx)
	require.NoError(t, err)
	assert.Equal(t, 1, n)
	_ = later
}
