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

// Codex: a command that outlived its first wait is known at its end. agy: the start and the end are records of the transcript_full.jsonl beside its transcript. Fixtures only (task #26268).
func TestBgJobsFollowCodexAndAgyTranscripts(t *testing.T) {
	ctx := context.Background()
	db, err := store.OpenWithKey(ctx, filepath.Join(t.TempDir(), "sessions.db"), "")
	require.NoError(t, err)
	defer db.Close()
	ss, ts := store.NewSessionStore(db), store.NewTaskStore(db)
	store.BackgroundClock = func() time.Time { return time.Date(2026, 12, 13, 0, 0, 0, 0, time.UTC) }
	defer func() { store.BackgroundClock = time.Now }()

	codexSID := "019a1b2c-3d4e-7f80-9a1b-2c3d4e5f6a7b"
	codexHome := t.TempDir()
	t.Setenv("CODEX_HOME", codexHome)
	rollout := filepath.Join(codexHome, "sessions", "2026", "12", "12", "rollout-2026-12-12T10-00-00-"+codexSID+".jsonl")
	require.NoError(t, os.MkdirAll(filepath.Dir(rollout), 0o755))
	data, err := os.ReadFile("../jsonl/testdata/codex-bg/rollout.jsonl")
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(rollout, data, 0o600))

	conv := "7c1d2e3f-4a5b-4c6d-8e7f-0123456789ab"
	agySID := "6b2c3d4e-5f60-4a71-8b82-9c0d1e2f3a4b"
	brain := t.TempDir()
	t.Setenv("ANTIGRAVITY_DATA_DIR", brain)
	logs := filepath.Join(brain, conv, ".system_generated", "logs")
	require.NoError(t, os.MkdirAll(logs, 0o755))
	agyData, err := os.ReadFile("../jsonl/testdata/agy-bg/transcript_full.jsonl")
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(logs, "transcript_full.jsonl"), agyData, 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(logs, "transcript.jsonl"), []byte(`{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","content":"[CORAL_SESSION_ID: `+agySID+`]"}`+"\n"), 0o600))

	wd := t.TempDir()
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: codexSID, AgentType: "codex", AgentName: "cx", WorkingDir: wd}))
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: agySID, AgentType: "agy", AgentName: "ag", WorkingDir: wd}))
	j := NewClaudeBgJobs(ts, ss)
	j.now = func() time.Time { return time.Date(2026, 12, 13, 0, 0, 0, 0, time.UTC) }
	j.RunOnce(ctx)

	cx, err := ts.ListBackgroundJobs(ctx, codexSID, 0)
	require.NoError(t, err)
	require.Len(t, cx, 2, "the 0.1 s command, the forged record and the agent's message are not jobs")
	by := map[string]store.BackgroundJob{}
	for _, jb := range cx {
		by[jb.ExternalID] = jb
	}
	assert.Equal(t, store.BgExited, by["exec-build-0002"].Status)
	assert.Equal(t, "terminal", by["exec-build-0002"].Kind)
	assert.Equal(t, "make build && ./run-tests", by["exec-build-0002"].Command)
	assert.Contains(t, by["exec-build-0002"].OutputTail, "all ok")
	assert.Equal(t, store.BgFailed, by["exec-fail-0003"].Status)
	assert.Equal(t, "cx", by["exec-fail-0003"].AgentName)
	assert.Equal(t, "2026-12-12T10:00:54", by["exec-build-0002"].StartedAt[:19], "the end minus the duration")

	ag, err := ts.ListBackgroundJobs(ctx, agySID, 0)
	require.NoError(t, err)
	got := map[string]store.BackgroundJob{}
	for _, jb := range ag {
		got[jb.ExternalID] = jb
	}
	require.Len(t, got, 3, "task-3, task-9 and task-13; the forged records and the start whose number is not its step are not jobs")
	assert.Equal(t, store.BgExited, got[conv+"/task-3"].Status)
	assert.Equal(t, "cd /work/proj && make dev && ./bin/app --version", got[conv+"/task-3"].Command)
	assert.Contains(t, got[conv+"/task-3"].OutputTail, "go build")
	assert.Equal(t, store.BgFailed, got[conv+"/task-9"].Status)
	assert.Equal(t, store.BgRunning, got[conv+"/task-13"].Status, "no end was written, and the forged ones did not end it")

	// Sleeping ends what runs; a second look changes nothing else.
	require.NoError(t, ss.SetSessionSleeping(ctx, agySID, true))
	j.RunOnce(ctx)
	ag, _ = ts.ListBackgroundJobs(ctx, agySID, 0)
	for _, jb := range ag {
		assert.False(t, jb.Running(), jb.ExternalID)
	}
}
