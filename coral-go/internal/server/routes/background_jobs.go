package routes

import (
	"bytes"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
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

// An agent's background jobs (task #26260, spec #26256): the jobs its CLI moved off its turn, for the Info tab of its right sidebar. Local only (never through Coral Hub), and an agent's token reads its own
// session's alone (agentSessionRoutes). Every text in a reply is a JSON string: nothing here is HTML.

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
			StartedAt: j.StartedAt, EndedAt: j.EndedAt, Source: j.Source, HasOutput: j.OutputPath != "" && j.AgentType == at.Claude})
	}
	// quality says what the list can name: a Claude agent's jobs are read from its transcript (structured); another agent's are not read yet, so the list is empty and says so.
	quality := "structured"
	if ls.AgentType != at.Claude {
		quality = "none"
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
	if errors.Is(err, sql.ErrNoRows) || err == nil && (job.OutputPath == "" || job.AgentType != at.Claude) {
		errNotFound(w, "no output for this job")
		return
	}
	if err != nil {
		errInternalServer(w, "could not read the job")
		return
	}
	claudeSession := ls.SessionID
	if p := jsonl.TranscriptPath(ls.SessionID, ls.WorkingDir, at.Claude); p != "" {
		claudeSession = strings.TrimSuffix(filepath.Base(p), ".jsonl") // after a /clear the CLI's session id is not Coral's
	}
	data, size, err := readBackgroundOutputTail(job.OutputPath, job.ExternalID, claudeSession, tail)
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
func readBackgroundOutputTail(stored, taskID, claudeSession string, tail int64) ([]byte, int64, error) {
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
