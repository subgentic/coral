package routes

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/logparse"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/internal/store"
)

// An agent's background jobs (task #26260, spec #26256): the jobs its CLI moved off its turn, for the Info tab of its right sidebar. Through Coral Hub the list is a View read with tunnel redaction and a job's
// output is never carried (pkg/tunnel/routes.go). An agent's token reads its own session's alone (agentSessionRoutes). Every text in a reply is a JSON string: nothing here is HTML.

const (
	bgOutputTailMax     = 64 << 10
	bgOutputTailDefault = 64 << 10
)

// bgSession is the live session a background-jobs request names: the session id with the agent's own name (or its tmux name or display name), as every per-session read pairs them. A sleeping or archived agent is
// answered too: its jobs ended with it and the list says so.
func (h *SessionsHandler) bgSession(w http.ResponseWriter, r *http.Request) *store.LiveSession {
	name := chi.URLParam(r, "name")
	sessionID := r.URL.Query().Get("session_id")
	if namesNoSession(name, sessionID) {
		writeSessionIDRequired(w)
		return nil
	}
	if sessionID == "" {
		_, sessionID = logparse.ParseSessionName(name)
	}
	if !store.ValidBackgroundID(sessionID) || len(sessionID) > 64 {
		errBadRequest(w, "invalid session_id")
		return nil
	}
	ls, err := h.ss.GetLiveSession(r.Context(), sessionID)
	if err != nil {
		errInternalServer(w, "Agent metadata is temporarily unavailable; try again.")
		return nil
	}
	if ls == nil || !bgNameIs(ls, name) {
		errNotFound(w, "live session not found")
		return nil
	}
	return ls
}

func bgNameIs(ls *store.LiveSession, name string) bool {
	if name == ls.AgentName || name == ls.SessionID || name == naming.SessionName(ls.AgentType, ls.SessionID) {
		return true
	}
	return ls.DisplayName != nil && *ls.DisplayName != "" && name == *ls.DisplayName
}

// BackgroundJobs lists one agent's background jobs, the running first.
// GET /api/sessions/live/{name}/background-jobs?session_id=<id>
func (h *SessionsHandler) BackgroundJobs(w http.ResponseWriter, r *http.Request) {
	ls := h.bgSession(w, r)
	if ls == nil {
		return
	}
	jobs, err := h.ts.ListBackgroundJobs(r.Context(), ls.SessionID, 100)
	if err != nil {
		errInternalServer(w, "could not read the background jobs")
		return
	}
	type jobOut struct {
		ID          int64   `json:"id"`
		Kind        string  `json:"kind"`
		Command     string  `json:"command"`
		Description string  `json:"description"`
		Status      string  `json:"status"`
		ExitCode    *int    `json:"exit_code"`
		StartedAt   string  `json:"started_at"`
		EndedAt     *string `json:"ended_at"`
		Source      string  `json:"source"`
		HasOutput   bool    `json:"has_output"`
	}
	out := make([]jobOut, 0, len(jobs))
	running := 0
	for _, j := range jobs {
		if j.Running() {
			running++
		}
		out = append(out, jobOut{ID: j.ID, Kind: j.Kind, Command: j.Command, Description: j.Description, Status: j.Status, ExitCode: j.ExitCode,
			StartedAt: j.StartedAt, EndedAt: j.EndedAt, Source: j.Source, HasOutput: j.OutputPath != "" && j.AgentType == at.Claude || j.OutputTail != ""})
	}
	// quality says what the list can name: Claude's and agy's jobs are read from their transcripts (structured); Codex writes a record when a command ends only (end_only: a running one is the footer's count);
	// another agent's are not read, so the list is empty and says so.
	quality := "none"
	switch ls.AgentType {
	case at.Claude, at.Agy, at.Antigravity:
		quality = "structured"
	case at.Codex:
		quality = "end_only"
	}
	writeJSON(w, http.StatusOK, map[string]any{"session_id": ls.SessionID, "jobs": out, "running": running, "quality": quality})
}

// BackgroundJobOutput is the end of a job's output file, redacted. The job is named by its id alone: the file is derived again from the session and the task id, never taken from the request.
// GET /api/sessions/live/{name}/background-jobs/{id}/output?session_id=<id>&tail=<bytes>
func (h *SessionsHandler) BackgroundJobOutput(w http.ResponseWriter, r *http.Request) {
	ls := h.bgSession(w, r)
	if ls == nil {
		return
	}
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id <= 0 {
		errBadRequest(w, "invalid job id")
		return
	}
	tail := int64(bgOutputTailDefault)
	if v := r.URL.Query().Get("tail"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n <= 0 {
			errBadRequest(w, "invalid tail")
			return
		}
		tail = min(n, bgOutputTailMax)
	}
	job, err := h.ts.GetBackgroundJob(r.Context(), ls.SessionID, id)
	if errors.Is(err, sql.ErrNoRows) || err == nil && job.OutputPath == "" && job.OutputTail == "" {
		errNotFound(w, "no output for this job")
		return
	}
	if err != nil {
		errInternalServer(w, "could not read the job")
		return
	}
	if job.OutputTail != "" && job.AgentType != at.Claude { // Codex, agy: the end of the output the record carried, cut and redacted when it was stored
		writeJSON(w, http.StatusOK, map[string]any{"output": job.OutputTail, "tail_only": true, "file_size": len(job.OutputTail), "shown_bytes": len(job.OutputTail), "truncated": job.OutputCut != 0})
		return
	}
	if job.AgentType != at.Claude {
		errNotFound(w, "no output for this job")
		return
	}
	claudeSession := ls.SessionID
	if p := jsonl.TranscriptPath(ls.SessionID, ls.WorkingDir, at.Claude); p != "" {
		claudeSession = strings.TrimSuffix(filepath.Base(p), ".jsonl") // after a /clear the CLI's session id is not Coral's
	}
	data, size, err := readBackgroundOutputTail(job.OutputPath, job.ExternalID, claudeSession, tail, h.bgClaudeRoots())
	switch {
	case errors.Is(err, errBgOutputRefused):
		errNotFound(w, "the output is not available")
		return
	case errors.Is(err, errBgOutputUnchecked):
		errInternalServer(w, "the output could not be checked for secrets, so it is not shown")
		return
	case err != nil:
		errNotFound(w, "the output is not available")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"output": string(data), "tail_only": true, "file_size": size, "shown_bytes": len(data), "truncated": size > int64(len(data))})
}

var (
	errBgOutputRefused   = errors.New("background output: refused")
	errBgOutputUnchecked = errors.New("background output: could not be checked for secrets")
)

// readBackgroundOutputTail reads the end of the output file of job taskID of the Claude session claudeSession, from the path the transcript gave (stored text). It derives the folder again and refuses anything but
// <claude-root>/<project>/<session>/tasks/<task>.output as it is on disk now: the task id and session must be words, the folder is resolved (links followed) and must still lie under the Claude root with the session
// and tasks as its last two names, and the file is a regular file opened without following a link (safefs). The tail drops its first, possibly partial, line, is redacted, and a redaction that fails shows nothing.
func readBackgroundOutputTail(stored, taskID, claudeSession string, tail int64, roots []string) ([]byte, int64, error) {
	text := jsonl.ClaudeBgOutputPath(stored, taskID, claudeSession)
	if text == "" || !store.ValidBackgroundID(taskID) {
		return nil, 0, errBgOutputRefused
	}
	p := filepath.FromSlash(text)
	if !filepath.IsAbs(p) {
		return nil, 0, errBgOutputRefused
	}
	tasksDir, base := filepath.Dir(p), filepath.Base(p)
	rootDir := filepath.Dir(filepath.Dir(filepath.Dir(tasksDir))) // <claude-root>/<project>/<session>/tasks
	if !bgPinnedRoot(rootDir, roots) {                            // task #26268: only Coral's own claude-<uid> folder, not any folder of that shape
		return nil, 0, errBgOutputRefused
	}
	rel, err := safefs.Within(rootDir, tasksDir)
	if err != nil {
		return nil, 0, errBgOutputRefused
	}
	parts := strings.Split(filepath.ToSlash(rel), "/")
	if len(parts) != 3 || parts[1] != claudeSession || parts[2] != "tasks" || parts[0] == "" || parts[0] == ".." {
		return nil, 0, errBgOutputRefused
	}
	root, err := safefs.OpenRoot(tasksDir)
	if err != nil {
		return nil, 0, errBgOutputRefused
	}
	defer root.Close()
	f, fi, err := root.Open(base)
	if err != nil {
		return nil, 0, errBgOutputRefused
	}
	defer f.Close()
	size := fi.Size()
	start := int64(0)
	if size > tail {
		start = size - tail
	}
	buf := make([]byte, size-start)
	if n, err := f.ReadAt(buf, start); err != nil && !errors.Is(err, io.EOF) {
		return nil, 0, errBgOutputRefused
	} else {
		buf = buf[:n]
	}
	if start > 0 { // a tail starts in the middle of a line: that line is dropped, so no secret is cut in two at its start
		if i := bytes.IndexByte(buf, '\n'); i >= 0 {
			buf = buf[i+1:]
		} else {
			buf = nil
		}
	}
	for len(buf) > 0 && !utf8.Valid(buf) { // an end cut inside a character
		buf = buf[:len(buf)-1]
	}
	buf = bytes.ReplaceAll(buf, []byte{0}, nil)
	if len(buf) == 0 {
		return []byte{}, size, nil
	}
	red, err := secrets.Redactor().Text(buf)
	if err != nil {
		return nil, 0, errBgOutputUnchecked
	}
	return red, size, nil
}

// noteBackgroundStart records the early "starting" row of a shell call the agent launched in the background (PreToolUse: tool_input.run_in_background), before its task id exists; the transcript's result record
// names the task later and turns the same row running. Only Claude Code's Bash and PowerShell, only from the agent's own verified hook; the command is redacted and cut by the store. A failure is not the call's.
func (h *SessionsHandler) noteBackgroundStart(ctx context.Context, sessionID, tool, toolUseID string, input map[string]any) {
	if (tool != "Bash" && tool != "PowerShell") || toolUseID == "" || !store.ValidBackgroundID(toolUseID) {
		return
	}
	if bg, _ := input["run_in_background"].(bool); !bg {
		return
	}
	ls, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || ls == nil || ls.AgentType != at.Claude {
		return
	}
	command, _ := input["command"].(string)
	desc, _ := input["description"].(string)
	board := ""
	if ls.BoardName != nil {
		board = *ls.BoardName
	}
	if _, err := h.ts.StartBackgroundJob(ctx, store.BackgroundJobStart{SessionID: ls.SessionID, AgentName: ls.AgentName, AgentType: ls.AgentType, BoardID: board, ToolUseID: toolUseID,
		Kind: "shell", Command: command, Description: desc, Source: "hook", Status: store.BgStarting}); err != nil && !errors.Is(err, store.ErrBackgroundJobsFull) {
		slog.Debug("background jobs: could not record a starting job", "error", err)
	}
}

// bgTaskIsOver says a status word of Claude Code's background_tasks means the task has ended. The words are not published, so only the ones that say so are read as ended: any other (or none) is a task still there.
func bgTaskIsOver(status string) bool {
	switch strings.ToLower(status) {
	case "completed", "complete", "done", "exited", "failed", "error", "stopped", "killed", "cancelled", "canceled", "finished", "terminated":
		return true
	}
	return false
}

// takeBackgroundTasks removes background_tasks from a Stop event's detail and returns what it listed; ok is false when the event had none (an older hook set). The list is the agent's own and is read as data: ids are
// validated, only shell and monitor tasks count, and a field of the wrong type is skipped.
func takeBackgroundTasks(detail any) (tasks []map[string]any, ok bool, cleaned any) {
	d, isMap := detail.(map[string]any)
	if !isMap {
		return nil, false, detail
	}
	raw, has := d["background_tasks"]
	if !has {
		return nil, false, detail
	}
	delete(d, "background_tasks")
	list, isList := raw.([]any)
	if !isList {
		return nil, false, d
	}
	for _, e := range list {
		if m, _ := e.(map[string]any); m != nil && len(tasks) < 200 {
			tasks = append(tasks, m)
		}
	}
	if len(d) == 0 {
		return tasks, true, nil
	}
	return tasks, true, d
}

// reconcileBackgroundJobs is what a Claude Stop's background_tasks says about the session's jobs: a job this table has running that the CLI no longer lists is closed (lost: ended, exit unknown, unless the transcript says
// more later); a listed shell or monitor task the table does not have is added (source reconcile). A task listed as over closes the job the same way. Nothing in the list is run.
func (h *SessionsHandler) reconcileBackgroundJobs(ctx context.Context, ls *store.LiveSession, tasks []map[string]any) {
	if ls == nil || ls.AgentType != at.Claude {
		return
	}
	now := time.Now()
	present := map[string]bool{}
	board := ""
	if ls.BoardName != nil {
		board = *ls.BoardName
	}
	for _, t := range tasks {
		id, _ := t["id"].(string)
		typ, _ := t["type"].(string)
		status, _ := t["status"].(string)
		if !store.ValidBackgroundID(id) || (typ != "shell" && typ != "monitor" && typ != "bash") {
			continue
		}
		if bgTaskIsOver(status) {
			_, _ = h.ts.EndBackgroundJob(ctx, ls.SessionID, id, "", store.BgLost, nil, now, "reconcile")
			continue
		}
		present[id] = true
		if seen, err := h.ts.BackgroundJobExists(ctx, ls.SessionID, id); err == nil && !seen {
			kind := "shell"
			if typ == "monitor" {
				kind = "monitor"
			}
			command, _ := t["command"].(string)
			desc, _ := t["description"].(string)
			_, _ = h.ts.StartBackgroundJob(ctx, store.BackgroundJobStart{SessionID: ls.SessionID, AgentName: ls.AgentName, AgentType: ls.AgentType, BoardID: board, ExternalID: id,
				Kind: kind, Command: command, Description: desc, Source: "reconcile", Status: store.BgRunning, StartedAt: now})
		}
	}
	if n, err := h.ts.ReconcileBackgroundJobs(ctx, ls.SessionID, present, now); err == nil && n > 0 {
		slog.Info("background jobs: jobs the CLI no longer lists were closed", "jobs", n)
	}
}

// bgClaudeRoots is the folders the output route serves from: Claude Code's task folders for this user (defaultBgClaudeRoots), or what a test set.
func (h *SessionsHandler) bgClaudeRoots() []string {
	if h.bgRoots != nil {
		return h.bgRoots()
	}
	return defaultBgClaudeRoots()
}

// defaultBgClaudeRoots names the folders Claude Code writes its task output under for this user: <temp>/claude-<uid> on macOS and Linux (the temp folder as /tmp, /private/tmp or the process's own).
func defaultBgClaudeRoots() []string {
	var out []string
	seen := map[string]bool{}
	for _, tmp := range []string{os.TempDir(), "/tmp", "/private/tmp"} {
		if runtime.GOOS == "windows" && tmp != os.TempDir() {
			continue
		}
		name := "claude-" + strconv.Itoa(os.Getuid())
		if runtime.GOOS == "windows" {
			name = "claude" // os.Getuid is -1 there; the folder is not per user id
		}
		d := filepath.Join(tmp, name)
		if !seen[d] {
			seen[d] = true
			out = append(out, d)
		}
	}
	return out
}

// bgPinnedRoot is true when dir is one of roots, by its name or by where its links lead (/tmp is a link to /private/tmp on macOS).
func bgPinnedRoot(dir string, roots []string) bool {
	dir = filepath.Clean(dir)
	for _, root := range roots {
		if dir == filepath.Clean(root) {
			return true
		}
		if real, err := safefs.Resolve(root); err == nil && dir == real {
			return true
		}
	}
	return false
}
