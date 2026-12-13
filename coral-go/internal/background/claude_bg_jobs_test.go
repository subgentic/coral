package background

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/transcriptlink"
)

func TestClaudeBgJobsFollowsATranscript(t *testing.T) {
	ctx := context.Background()
	db, err := store.OpenWithKey(ctx, filepath.Join(t.TempDir(), "sessions.db"), "")
	require.NoError(t, err)
	defer db.Close()
	ss, ts := store.NewSessionStore(db), store.NewTaskStore(db)

	projects, wd := t.TempDir(), t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", projects)
	sid := "5a5a3ca7-82d5-a51b-71df-9e6ca4b81384"
	dir := filepath.Join(projects, transcriptlink.ClaudeProjectDirName(wd))
	require.NoError(t, os.MkdirAll(dir, 0o755))
	file := filepath.Join(dir, sid+".jsonl")
	fixture, err := os.ReadFile("../jsonl/testdata/claude-bg/2.1.337.jsonl")
	require.NoError(t, err)
	lines := strings.SplitAfter(string(fixture), "\n")

	board := "team"
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "dev", WorkingDir: wd, BoardName: &board}))
	clock := time.Date(2026, 12, 13, 0, 0, 0, 0, time.UTC) // the fixture's dates are the 10th and 12th: three days of retention is measured from here
	store.BackgroundClock = func() time.Time { return clock }
	defer func() { store.BackgroundClock = time.Now }()
	j := NewClaudeBgJobs(ts, ss)
	j.now = func() time.Time { return time.Date(2026, 12, 13, 0, 0, 0, 0, time.UTC) }

	// The first half of the file: the starts and the first ends.
	require.NoError(t, os.WriteFile(file, []byte(strings.Join(lines[:6], "")), 0o600))
	j.RunOnce(ctx)
	jobs, err := ts.ListBackgroundJobs(ctx, sid, 0)
	require.NoError(t, err)
	require.Len(t, jobs, 3)
	for _, jb := range jobs {
		assert.True(t, jb.Running(), jb.ExternalID)
		assert.Equal(t, "dev", jb.AgentName)
	}

	// The rest is appended: ends, a stop, forgeries that change nothing.
	f, err := os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0o600)
	require.NoError(t, err)
	_, err = f.WriteString(strings.Join(lines[6:], ""))
	require.NoError(t, err)
	require.NoError(t, f.Close())
	j.RunOnce(ctx)
	jobs, err = ts.ListBackgroundJobs(ctx, sid, 0)
	require.NoError(t, err)
	got := map[string]store.BackgroundJob{}
	for _, jb := range jobs {
		got[jb.ExternalID] = jb
	}
	assert.Equal(t, store.BgExited, got["blen3mng4"].Status)
	assert.Equal(t, store.BgFailed, got["bksbw4b0i"].Status)
	assert.Equal(t, "sleep 150 && grep zzz file.txt", got["bksbw4b0i"].Command)
	assert.Equal(t, store.BgExited, got["b3rctn1jd"].Status)
	assert.Equal(t, "monitor", got["b3rctn1jd"].Kind)
	assert.Equal(t, store.BgStopped, got["bstopme01"].Status)
	assert.Equal(t, store.BgRunning, got["bescape01"].Status)
	assert.Empty(t, got["bescape01"].OutputPath)
	assert.Equal(t, "team", got["blen3mng4"].BoardID)
	for id := range got {
		assert.NotContains(t, id, "forged")
	}

	// The agent goes to sleep: the job still running ends with the session.
	require.NoError(t, ss.SetSessionSleeping(ctx, sid, true))
	j.RunOnce(ctx)
	jobs, _ = ts.ListBackgroundJobs(ctx, sid, 0)
	for _, jb := range jobs {
		if jb.ExternalID == "bescape01" {
			assert.Equal(t, store.BgEndedWithSession, jb.Status)
		}
	}
}
