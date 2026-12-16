package background

import (
	"context"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/store"
)

// ClaudeBgJobs follows each awake Claude agent's transcript for the background jobs it starts and ends (task #26260, spec #26256) and keeps the background_jobs table. Claude Code writes the start (the Bash result's
// backgroundTaskId) and the end (the queue-operation task-notification) there; no hook fires when a job ends. A session that ended or went to sleep ends its running jobs. The first look at a transcript reads only
// its last claudeBgTail bytes: a job older than that is not listed until a Stop's background_tasks names it.
type ClaudeBgJobs struct {
	ts       *store.TaskStore
	ss       *store.SessionStore
	logger   *slog.Logger
	now      func() time.Time
	Interval time.Duration

	mu      sync.Mutex
	cursors map[string]*claudeBgCursor
}

const claudeBgTail = 4 << 20

// claudeBgStartingMax is how long a call seen at PreToolUse may wait for its result record to name the task: a call that was refused or failed starts no job.
const claudeBgStartingMax = 2 * time.Minute

type claudeBgCursor struct {
	path   string
	claude string // the Claude session id: the transcript's file name; for agy the conversation id
	cursor jsonl.TranscriptCursor
	parser jsonl.ClaudeBgParser
	codex  jsonl.CodexBgParser
	agy    jsonl.AgyBgParser
}

// NewClaudeBgJobs returns the reader for the stores.
func NewClaudeBgJobs(ts *store.TaskStore, ss *store.SessionStore) *ClaudeBgJobs {
	return &ClaudeBgJobs{ts: ts, ss: ss, logger: slog.Default(), now: time.Now, Interval: 5 * time.Second, cursors: map[string]*claudeBgCursor{}}
}

// Run reads every Interval until ctx is done.
func (j *ClaudeBgJobs) Run(ctx context.Context) error {
	waitFirstList(ctx, firstListWaitMax) // the first agent list goes first (task #26922)
	return runEvery(ctx, j.Interval, j.Interval, func() { j.RunOnce(ctx) })
}

// RunOnce reads each awake Claude session's new transcript lines and closes the jobs of sessions that are gone.
func (j *ClaudeBgJobs) RunOnce(ctx context.Context) {
	live, err := j.ss.GetAllLiveSessions(ctx)
	if err != nil {
		j.logger.Warn("background jobs: could not list sessions", "error", err)
		return
	}
	awake := map[string]bool{}
	for _, ls := range live {
		if !bgReads(ls.AgentType) || ls.IsSleeping != 0 || ls.IsArchived != 0 {
			continue
		}
		awake[ls.SessionID] = true
		j.scan(ctx, ls)
	}
	j.mu.Lock()
	for id := range j.cursors {
		if !awake[id] {
			delete(j.cursors, id)
		}
	}
	j.mu.Unlock()
	if _, err := j.ts.ExpireStartingBackgroundJobs(ctx, j.now().Add(-claudeBgStartingMax), j.now()); err != nil {
		j.logger.Warn("background jobs: could not expire starting jobs", "error", err)
	}
	ids, err := j.ts.SessionsWithRunningBackgroundJobs(ctx)
	if err != nil {
		return
	}
	for _, id := range ids {
		if awake[id] {
			continue
		}
		if n, err := j.ts.EndSessionBackgroundJobs(ctx, id, j.now()); err == nil && n > 0 {
			j.logger.Info("background jobs: session ended with jobs running", "jobs", n)
		}
	}
}

// bgReads is whether the agent type has a transcript reader: Claude (its transcript), Codex (its rollout: ends only) and agy (its transcript_full.jsonl).
func bgReads(agentType string) bool {
	switch agentType {
	case at.Claude, at.Codex, at.Agy, at.Antigravity:
		return true
	}
	return false
}

func (j *ClaudeBgJobs) scan(ctx context.Context, ls store.LiveSession) {
	path := jsonl.TranscriptPath(ls.SessionID, ls.WorkingDir, ls.AgentType)
	if path == "" {
		return
	}
	id := strings.TrimSuffix(filepath.Base(path), ".jsonl")
	if ls.AgentType == at.Agy || ls.AgentType == at.Antigravity {
		// agy keeps transcript.jsonl and, beside it, transcript_full.jsonl with the system messages and the background starts.
		path = filepath.Join(filepath.Dir(path), "transcript_full.jsonl")
		if id = jsonl.AgyBgConversation(path); id == "" {
			return
		}
	}
	j.mu.Lock()
	c := j.cursors[ls.SessionID]
	if c == nil || c.path != path {
		c = &claudeBgCursor{path: path, claude: id}
		j.cursors[ls.SessionID] = c
	}
	j.mu.Unlock()
	board := ""
	if ls.BoardName != nil {
		board = *ls.BoardName
	}
	c.cursor.ScanTail(path, claudeBgTail, c.parser.Reset, func(line []byte) {
		var evs []jsonl.BgEvent
		switch ls.AgentType {
		case at.Claude:
			evs = c.parser.Line(line, c.claude)
		case at.Codex:
			evs = c.codex.Line(line)
		default:
			evs = c.agy.Line(line, c.claude)
		}
		for _, ev := range evs {
			j.apply(ctx, ls, board, ev)
		}
	})
}

// apply writes one event. An end for a job this table never saw start (its start is older than the first look) is recorded as an ended job, so it still shows.
func (j *ClaudeBgJobs) apply(ctx context.Context, ls store.LiveSession, board string, ev jsonl.ClaudeBgEvent) {
	start := store.BackgroundJobStart{
		SessionID: ls.SessionID, AgentName: ls.AgentName, AgentType: ls.AgentType, BoardID: board,
		ExternalID: ev.TaskID, ToolUseID: ev.ToolUseID, Kind: ev.Kind, Command: ev.Command, Description: ev.Desc,
		OutputPath: ev.OutputPath, Source: "transcript", Status: store.BgRunning, StartedAt: ev.At,
	}
	if !ev.StartedAt.IsZero() {
		start.StartedAt = ev.StartedAt // Codex and agy know when the job began from its end or its notice
	}
	var err error
	switch ev.Op {
	case "start":
		_, err = j.ts.StartBackgroundJob(ctx, start)
	case "end", "stop":
		var ok bool
		ok, err = j.ts.EndBackgroundJob(ctx, ls.SessionID, ev.TaskID, "", ev.Status, ev.Exit, ev.At, "transcript")
		if err == nil && !ok {
			if seen, e := j.ts.BackgroundJobExists(ctx, ls.SessionID, ev.TaskID); e == nil && !seen {
				if _, err = j.ts.StartBackgroundJob(ctx, start); err == nil {
					_, err = j.ts.EndBackgroundJob(ctx, ls.SessionID, ev.TaskID, "", ev.Status, ev.Exit, ev.At, "transcript")
				}
			}
		}
		if err == nil && ev.Output != "" {
			err = j.ts.SetBackgroundOutput(ctx, ls.SessionID, ev.TaskID, ev.Output)
		}
	}
	if err != nil && err != store.ErrBackgroundJobsFull {
		j.logger.Warn("background jobs: could not record", "op", ev.Op, "error", err)
	}
}
