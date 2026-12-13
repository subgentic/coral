package store

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/faketoken"
)

func bgStart(sid, ext, tool, cmd string) BackgroundJobStart {
	return BackgroundJobStart{SessionID: sid, AgentName: "dev", AgentType: "claude", BoardID: "team", ExternalID: ext, ToolUseID: tool, Command: cmd, Source: "transcript"}
}

func TestBackgroundJobLifecycle(t *testing.T) {
	ts := NewTaskStore(openTestDB(t))
	ctx := context.Background()

	// PreToolUse: an early row with no task id; the result record then names the task and the same row turns running.
	early := bgStart("s1", "", "toolu_1", "sleep 60")
	early.Status, early.Source = BgStarting, "hook"
	a, err := ts.StartBackgroundJob(ctx, early)
	require.NoError(t, err)
	assert.Equal(t, BgStarting, a.Status)
	b, err := ts.StartBackgroundJob(ctx, bgStart("s1", "bk1", "toolu_1", ""))
	require.NoError(t, err)
	assert.Equal(t, a.ID, b.ID, "the result record fills the early row, it does not add a second")
	assert.Equal(t, BgRunning, b.Status)
	assert.Equal(t, "sleep 60", b.Command, "the command the early row had is kept")
	assert.Equal(t, "bk1", b.ExternalID)

	n, err := ts.CountRunningBackgroundJobs(ctx, "s1")
	require.NoError(t, err)
	assert.Equal(t, 1, n)

	code := 1
	ok, err := ts.EndBackgroundJob(ctx, "s1", "bk1", "", "", &code, time.Now(), "transcript")
	require.NoError(t, err)
	assert.True(t, ok)
	jobs, err := ts.ListBackgroundJobs(ctx, "s1", 0)
	require.NoError(t, err)
	require.Len(t, jobs, 1)
	assert.Equal(t, BgFailed, jobs[0].Status)
	require.NotNil(t, jobs[0].ExitCode)
	assert.Equal(t, 1, *jobs[0].ExitCode)

	// An end that arrives again changes nothing; a late start never reopens an ended job.
	ok, err = ts.EndBackgroundJob(ctx, "s1", "bk1", "", "", nil, time.Now(), "reconcile")
	require.NoError(t, err)
	assert.False(t, ok)
	re, err := ts.StartBackgroundJob(ctx, bgStart("s1", "bk1", "toolu_1", "sleep 60"))
	require.NoError(t, err)
	assert.Equal(t, BgFailed, re.Status)
}

func TestBackgroundJobCommandIsStoredRedactedAndBounded(t *testing.T) {
	ts := NewTaskStore(openTestDB(t))
	ctx := context.Background()
	gh := faketoken.GitHub("R8kd2LqP0vXz7TnWb4YcHs9JmQe1Ua6GfKo3")
	in := bgStart("s1", "bk1", "toolu_1", "git push https://x:"+gh+"@github.com/org/repo")
	in.Description = "push " + gh
	j, err := ts.StartBackgroundJob(ctx, in)
	require.NoError(t, err)
	assert.NotContains(t, j.Command, gh)
	assert.NotContains(t, j.Description, gh)
	var raw string
	require.NoError(t, ts.db.QueryRowContext(ctx, `SELECT command || description FROM background_jobs`).Scan(&raw))
	assert.NotContains(t, raw, gh, "the row holds no token")

	long := bgStart("s1", "bk2", "toolu_2", strings.Repeat("echo hi; ", 5000))
	long.Description = strings.Repeat("d", 5000)
	l, err := ts.StartBackgroundJob(ctx, long)
	require.NoError(t, err)
	assert.LessOrEqual(t, len(l.Command), BackgroundCommandMax)
	assert.LessOrEqual(t, len(l.Description), BackgroundDescriptionMax)

	// Format characters that reorder text are not stored.
	odd, err := ts.StartBackgroundJob(ctx, bgStart("s1", "bk3", "toolu_3", "ls\u202e -la\u200b\x00"))
	require.NoError(t, err)
	assert.Equal(t, "ls -la", odd.Command)
}

func TestBackgroundJobRefusesBadIdsAndCodes(t *testing.T) {
	ts := NewTaskStore(openTestDB(t))
	ctx := context.Background()
	for _, bad := range []string{"../x", "a b", "a\nb", strings.Repeat("a", 65), "x/../y", "<b>"} {
		_, err := ts.StartBackgroundJob(ctx, bgStart("s1", bad, "toolu_1", "x"))
		assert.Error(t, err, bad)
	}
	_, err := ts.StartBackgroundJob(ctx, bgStart("s1", "bk1", "toolu_1", "x"))
	require.NoError(t, err)
	for _, c := range []int{-1, 256, 100000} {
		c := c
		ok, err := ts.EndBackgroundJob(ctx, "s1", "bk1", "", BgExited, &c, time.Now(), "transcript")
		require.NoError(t, err)
		if ok { // an out-of-range code is stored as unknown, never as given
			jobs, _ := ts.ListBackgroundJobs(ctx, "s1", 0)
			assert.Nil(t, jobs[0].ExitCode)
			_, err = ts.db.ExecContext(ctx, `UPDATE background_jobs SET status='running', ended_at=NULL`)
			require.NoError(t, err)
		}
	}
}

func TestBackgroundJobCapsAndRetention(t *testing.T) {
	ts := NewTaskStore(openTestDB(t))
	ctx := context.Background()
	for i := 0; i < BackgroundJobsPerSession; i++ {
		_, err := ts.StartBackgroundJob(ctx, bgStart("s1", fmt.Sprintf("r%d", i), fmt.Sprintf("t%d", i), "x"))
		require.NoError(t, err)
	}
	_, err := ts.StartBackgroundJob(ctx, bgStart("s1", "over", "tover", "x"))
	assert.ErrorIs(t, err, ErrBackgroundJobsFull)
	_, err = ts.StartBackgroundJob(ctx, bgStart("s2", "r", "t", "x"))
	assert.NoError(t, err, "another session has its own room")

	// End 150 of them: only the newest BackgroundEndedKeep ended rows stay, and every running row stays.
	base := time.Now().Add(-time.Hour)
	for i := 0; i < 150; i++ {
		ok, err := ts.EndBackgroundJob(ctx, "s1", fmt.Sprintf("r%d", i), "", "", nil, base.Add(time.Duration(i)*time.Second), "transcript")
		require.NoError(t, err)
		require.True(t, ok)
	}
	_, err = ts.StartBackgroundJob(ctx, bgStart("s1", "fresh", "tfresh", "x")) // a write sweeps
	require.NoError(t, err)
	var ended, running int
	require.NoError(t, ts.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM background_jobs WHERE session_id='s1' AND status='exited'`).Scan(&ended))
	require.NoError(t, ts.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM background_jobs WHERE session_id='s1' AND status IN ('starting','running')`).Scan(&running))
	assert.Equal(t, BackgroundEndedKeep, ended)
	assert.Equal(t, 51, running)

	// Ended rows older than three days go at the next write; the list never exceeds 100.
	_, err = ts.db.ExecContext(ctx, `UPDATE background_jobs SET ended_at = ? WHERE session_id='s1' AND status='exited'`, time.Now().Add(-4*24*time.Hour).UTC().Format(ISOFormat))
	require.NoError(t, err)
	_, err = ts.StartBackgroundJob(ctx, bgStart("s1", "fresh2", "tfresh2", "x"))
	require.NoError(t, err)
	require.NoError(t, ts.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM background_jobs WHERE session_id='s1' AND status='exited'`).Scan(&ended))
	assert.Equal(t, 0, ended)
	jobs, err := ts.ListBackgroundJobs(ctx, "s1", 1000)
	require.NoError(t, err)
	assert.LessOrEqual(t, len(jobs), 100)
	assert.True(t, jobs[0].Running(), "running jobs first")
}

func TestBackgroundJobReconcileSessionEndAndClear(t *testing.T) {
	ts := NewTaskStore(openTestDB(t))
	ctx := context.Background()
	for _, id := range []string{"a", "b", "c"} {
		_, err := ts.StartBackgroundJob(ctx, bgStart("s1", id, "t"+id, "x"))
		require.NoError(t, err)
	}
	early := bgStart("s1", "", "tearly", "y")
	early.Status = BgStarting
	_, err := ts.StartBackgroundJob(ctx, early)
	require.NoError(t, err)

	closed, err := ts.ReconcileBackgroundJobs(ctx, "s1", map[string]bool{"a": true}, time.Now())
	require.NoError(t, err)
	assert.Equal(t, 2, closed, "b and c are gone from the CLI's list; the starting row is left")
	jobs, _ := ts.ListBackgroundJobs(ctx, "s1", 0)
	by := map[string]string{}
	for _, j := range jobs {
		by[j.ExternalID+"/"+j.ToolUseID] = j.Status
	}
	assert.Equal(t, BgRunning, by["a/ta"])
	assert.Equal(t, BgLost, by["b/tb"])
	assert.Equal(t, BgStarting, by["/tearly"])

	n, err := ts.EndSessionBackgroundJobs(ctx, "s1", time.Now())
	require.NoError(t, err)
	assert.Equal(t, 2, n)

	require.NoError(t, ts.ClearAgentEvents(ctx, "dev", nil))
	jobs, _ = ts.ListBackgroundJobs(ctx, "s1", 0)
	assert.Empty(t, jobs, "the agent's history clear removes its jobs")
}

func TestBackgroundJobStartingRowExpiresAndReopens(t *testing.T) {
	ts := NewTaskStore(openTestDB(t))
	ctx := context.Background()
	early := bgStart("s1", "", "toolu_1", "make build")
	early.Status, early.Source = BgStarting, "hook"
	early.StartedAt = time.Now().Add(-10 * time.Minute)
	_, err := ts.StartBackgroundJob(ctx, early)
	require.NoError(t, err)
	fresh := bgStart("s1", "", "toolu_2", "fresh")
	fresh.Status, fresh.Source = BgStarting, "hook"
	_, err = ts.StartBackgroundJob(ctx, fresh)
	require.NoError(t, err)

	n, err := ts.ExpireStartingBackgroundJobs(ctx, time.Now().Add(-2*time.Minute), time.Now())
	require.NoError(t, err)
	assert.Equal(t, 1, n, "only the old starting row")

	// The permission prompt was answered late: the result record names the task and the row runs again.
	j, err := ts.StartBackgroundJob(ctx, bgStart("s1", "bk1", "toolu_1", ""))
	require.NoError(t, err)
	assert.Equal(t, BgRunning, j.Status)
	jobs, _ := ts.ListBackgroundJobs(ctx, "s1", 0)
	require.Len(t, jobs, 2)
	for _, jb := range jobs {
		if jb.ToolUseID == "toolu_1" {
			assert.Nil(t, jb.EndedAt)
			assert.Equal(t, "make build", jb.Command)
		}
	}
}

func TestBackgroundJobTranscriptEndReplacesAStopsGuess(t *testing.T) {
	ts := NewTaskStore(openTestDB(t))
	ctx := context.Background()
	_, err := ts.StartBackgroundJob(ctx, bgStart("s1", "bk1", "t1", "x"))
	require.NoError(t, err)
	_, err = ts.ReconcileBackgroundJobs(ctx, "s1", map[string]bool{}, time.Now())
	require.NoError(t, err)
	code := 3
	ok, err := ts.EndBackgroundJob(ctx, "s1", "bk1", "", "", &code, time.Now(), "transcript")
	require.NoError(t, err)
	assert.True(t, ok)
	jobs, _ := ts.ListBackgroundJobs(ctx, "s1", 0)
	assert.Equal(t, BgFailed, jobs[0].Status)
	require.NotNil(t, jobs[0].ExitCode)
	assert.Equal(t, 3, *jobs[0].ExitCode)
	// The reverse never happens: a reconcile does not overwrite a recorded end.
	ok, err = ts.EndBackgroundJob(ctx, "s1", "bk1", "", BgLost, nil, time.Now(), "reconcile")
	require.NoError(t, err)
	assert.False(t, ok)
}

// Codex and agy have no output file: the end of the output their record carries is kept, redacted before the write, in whole lines, at most BackgroundOutputTailMax bytes (task #26268).
func TestBackgroundJobOutputTailIsRedactedBoundedAndCleared(t *testing.T) {
	ts := NewTaskStore(openTestDB(t))
	ctx := context.Background()
	gh := faketoken.GitHub("R8kd2LqP0vXz7TnWb4YcHs9JmQe1Ua6GfKo3")
	_, err := ts.StartBackgroundJob(ctx, BackgroundJobStart{SessionID: "s1", AgentName: "dev", AgentType: "codex", ExternalID: "exec-1", Kind: "terminal", Command: "make", Source: "transcript"})
	require.NoError(t, err)

	long := strings.Repeat("a line of build output\n", 600) + "key " + gh + " here\r\nlast line\n"
	require.NoError(t, ts.SetBackgroundOutput(ctx, "s1", "exec-1", long))
	j, err := ts.GetBackgroundJob(ctx, "s1", mustJobID(t, ts, "s1", "exec-1"))
	require.NoError(t, err)
	assert.LessOrEqual(t, len(j.OutputTail), BackgroundOutputTailMax)
	assert.NotContains(t, j.OutputTail, gh, "redacted before it is written")
	assert.NotContains(t, j.OutputTail, "\r")
	assert.True(t, strings.HasSuffix(j.OutputTail, "last line\n"))
	assert.True(t, strings.HasPrefix(j.OutputTail, "a line of build output\n"), "the tail starts at a line start, not inside one")
	assert.Equal(t, 1, j.OutputCut)

	// A job that has output keeps it; short output is not marked cut; empty text and bad ids change nothing.
	require.NoError(t, ts.SetBackgroundOutput(ctx, "s1", "exec-1", "replaced\n"))
	j, _ = ts.GetBackgroundJob(ctx, "s1", j.ID)
	assert.Contains(t, j.OutputTail, "last line")
	_, err = ts.StartBackgroundJob(ctx, BackgroundJobStart{SessionID: "s1", AgentName: "dev", AgentType: "agy", ExternalID: "conv/task-4", Command: "x", Source: "transcript"})
	require.NoError(t, err)
	require.NoError(t, ts.SetBackgroundOutput(ctx, "s1", "conv/task-4", "short\n"))
	require.NoError(t, ts.SetBackgroundOutput(ctx, "s1", "../x", "ignored\n"))
	require.NoError(t, ts.SetBackgroundOutput(ctx, "s1", "conv/task-4", ""))
	k, _ := ts.GetBackgroundJob(ctx, "s1", mustJobID(t, ts, "s1", "conv/task-4"))
	assert.Equal(t, "short\n", k.OutputTail)
	assert.Equal(t, 0, k.OutputCut)

	// One long line has no whole line to keep.
	_, err = ts.StartBackgroundJob(ctx, BackgroundJobStart{SessionID: "s1", AgentName: "dev", AgentType: "codex", ExternalID: "exec-2", Command: "x", Source: "transcript"})
	require.NoError(t, err)
	require.NoError(t, ts.SetBackgroundOutput(ctx, "s1", "exec-2", strings.Repeat("x", 10000)))
	l, _ := ts.GetBackgroundJob(ctx, "s1", mustJobID(t, ts, "s1", "exec-2"))
	assert.Empty(t, l.OutputTail)

	// The output goes with the agent's history.
	require.NoError(t, ts.ClearAgentEvents(ctx, "dev", nil))
	jobs, _ := ts.ListBackgroundJobs(ctx, "s1", 0)
	assert.Empty(t, jobs)
}

func mustJobID(t *testing.T, ts *TaskStore, sid, ext string) int64 {
	t.Helper()
	jobs, err := ts.ListBackgroundJobs(context.Background(), sid, 0)
	require.NoError(t, err)
	for _, j := range jobs {
		if j.ExternalID == ext {
			return j.ID
		}
	}
	t.Fatalf("no job %s", ext)
	return 0
}
