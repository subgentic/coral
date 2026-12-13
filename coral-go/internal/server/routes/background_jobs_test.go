package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/faketoken"
	"github.com/subgentic/coral/internal/store"
)

const bgSID = "5a5a3ca7-82d5-a51b-71df-9e6ca4b81384"

func bgTestServer(t *testing.T) (*httptest.Server, *SessionsHandler) {
	t.Helper()
	_, h, _, ss := setupSessionsTestServer(t)
	for _, id := range []string{bgSID, "other-session"} {
		require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: id, AgentType: "claude", AgentName: "dev", WorkingDir: t.TempDir(), CreatedAt: time.Now().UTC().Format(time.RFC3339)}))
	}
	r := chi.NewRouter()
	r.Get("/api/sessions/live/{name}/background-jobs", h.BackgroundJobs)
	r.Get("/api/sessions/live/{name}/background-jobs/{id}/output", h.BackgroundJobOutput)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv, h
}

func bgGet(t *testing.T, url string) (int, map[string]any, string) {
	t.Helper()
	resp, err := http.Get(url)
	require.NoError(t, err)
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out, resp.Header.Get("Content-Type")
}

func TestBackgroundJobsListIsPerSessionAndJSONOnly(t *testing.T) {
	srv, h := bgTestServer(t)
	ctx := context.Background()
	script := `echo "<img src=x onerror=alert(1)>"`
	_, err := h.ts.StartBackgroundJob(ctx, store.BackgroundJobStart{SessionID: bgSID, AgentName: "dev", AgentType: "claude", ExternalID: "bk1", ToolUseID: "t1", Command: script, Description: "<b>x</b>", Source: "transcript"})
	require.NoError(t, err)
	_, err = h.ts.StartBackgroundJob(ctx, store.BackgroundJobStart{SessionID: "other-session", AgentName: "dev", AgentType: "claude", ExternalID: "bk9", ToolUseID: "t9", Command: "secret job of another agent", Source: "transcript"})
	require.NoError(t, err)
	zero := 0
	_, err = h.ts.StartBackgroundJob(ctx, store.BackgroundJobStart{SessionID: bgSID, AgentName: "dev", AgentType: "claude", ExternalID: "bk2", ToolUseID: "t2", Command: "done one", Source: "transcript", StartedAt: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	_, err = h.ts.EndBackgroundJob(ctx, bgSID, "bk2", "", "", &zero, time.Now(), "transcript")
	require.NoError(t, err)

	code, out, ct := bgGet(t, srv.URL+"/api/sessions/live/dev/background-jobs?session_id="+bgSID)
	require.Equal(t, http.StatusOK, code)
	assert.True(t, strings.HasPrefix(ct, "application/json"), ct)
	assert.EqualValues(t, 1, out["running"])
	assert.Equal(t, "structured", out["quality"])
	jobs := out["jobs"].([]any)
	require.Len(t, jobs, 2, "this session's jobs only")
	first := jobs[0].(map[string]any)
	assert.Equal(t, "running", first["status"], "running first, though the other started later")
	assert.Equal(t, script, first["command"], "the text is returned as it was stored: a JSON string, never markup")
	assert.NotContains(t, first, "output_path")
	assert.Equal(t, false, first["has_output"])

	// A name that is not that session's, a missing session id and a bad one are refused.
	code, _, _ = bgGet(t, srv.URL+"/api/sessions/live/someone-else/background-jobs?session_id="+bgSID)
	assert.Equal(t, http.StatusNotFound, code)
	code, _, _ = bgGet(t, srv.URL+"/api/sessions/live/dev/background-jobs")
	assert.Equal(t, http.StatusBadRequest, code)
	code, _, _ = bgGet(t, srv.URL+"/api/sessions/live/dev/background-jobs?session_id=../x")
	assert.Equal(t, http.StatusBadRequest, code)
	code, _, _ = bgGet(t, srv.URL+"/api/sessions/live/dev/background-jobs?session_id=no-such-session")
	assert.Equal(t, http.StatusNotFound, code)
}

// bgLayout makes <root>/claude-501/<project>/<session>/tasks/<task>.output as Claude Code does, and returns the output file's path.
func bgLayout(t *testing.T, root, session, task, content string) string {
	t.Helper()
	dir := filepath.Join(root, "claude-501", "-Users-dev-project", session, "tasks")
	require.NoError(t, os.MkdirAll(dir, 0o700))
	p := filepath.Join(dir, task+".output")
	require.NoError(t, os.WriteFile(p, []byte(content), 0o600))
	return p
}

// bgRootsFor is the one folder the output route serves from in a test: the claude-501 folder bgLayout makes, as Coral's own claude-<uid> folder is in a real install.
func bgRootsFor(root string) []string { return []string{filepath.Join(root, "claude-501")} }

// A file in the claude-<n>/<project>/<session>/tasks shape under any other folder is never served (task #26268, Security's SHOULD on #26260).
func TestBackgroundOutputIsServedOnlyFromCoralsOwnClaudeFolder(t *testing.T) {
	root, _ := filepath.EvalSymlinks(t.TempDir())
	good := bgLayout(t, root, bgSID, "bk1", "hello\n")
	_, _, err := readBackgroundOutputTail(filepath.ToSlash(good), "bk1", bgSID, 1024, bgRootsFor(root))
	require.NoError(t, err)

	// The same shape made by an agent elsewhere, and under another user id's folder.
	elsewhere := filepath.Join(root, "other", "claude-501", "-Users-dev-project", bgSID, "tasks")
	require.NoError(t, os.MkdirAll(elsewhere, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(elsewhere, "bk1.output"), []byte("planted\n"), 0o600))
	_, _, err = readBackgroundOutputTail(filepath.ToSlash(filepath.Join(elsewhere, "bk1.output")), "bk1", bgSID, 1024, bgRootsFor(root))
	assert.ErrorIs(t, err, errBgOutputRefused)
	sibling := filepath.Join(root, "claude-502", "-Users-dev-project", bgSID, "tasks")
	require.NoError(t, os.MkdirAll(sibling, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(sibling, "bk1.output"), []byte("other user\n"), 0o600))
	_, _, err = readBackgroundOutputTail(filepath.ToSlash(filepath.Join(sibling, "bk1.output")), "bk1", bgSID, 1024, bgRootsFor(root))
	assert.ErrorIs(t, err, errBgOutputRefused)
}

func TestBackgroundDefaultClaudeRootsAreNamedByUserID(t *testing.T) {
	for _, r := range defaultBgClaudeRoots() {
		assert.True(t, strings.HasPrefix(filepath.Base(r), "claude"), r)
		assert.True(t, bgPinnedRoot(r, defaultBgClaudeRoots()), r)
	}
	assert.False(t, bgPinnedRoot("/nowhere/claude-1", defaultBgClaudeRoots()))
}

func TestBackgroundJobOutputTailIsRedactedAndDropsItsPartialFirstLine(t *testing.T) {
	srv, h := bgTestServer(t)
	root, _ := filepath.EvalSymlinks(t.TempDir())
	h.bgRoots = func() []string { return bgRootsFor(root) }
	gh := faketoken.GitHub("R8kd2LqP0vXz7TnWb4YcHs9JmQe1Ua6GfKo3")
	content := strings.Repeat("old line of text\n", 100) + "token " + gh + " in the middle\nlast line\n"
	p := bgLayout(t, root, bgSID, "bk1", content)
	j, err := h.ts.StartBackgroundJob(context.Background(), store.BackgroundJobStart{SessionID: bgSID, AgentName: "dev", AgentType: "claude", ExternalID: "bk1", ToolUseID: "t1", Command: "x", OutputPath: filepath.ToSlash(p), Source: "transcript"})
	require.NoError(t, err)
	require.Equal(t, filepath.ToSlash(p), j.OutputPath)

	url := fmt.Sprintf("%s/api/sessions/live/dev/background-jobs/%d/output?session_id=%s", srv.URL, j.ID, bgSID)
	code, out, _ := bgGet(t, url)
	require.Equal(t, http.StatusOK, code, "%v", out)
	text := out["output"].(string)
	assert.NotContains(t, text, gh, "the token is redacted")
	assert.Contains(t, text, "last line")
	assert.Equal(t, true, out["tail_only"])

	// A small tail starts inside a line: that first partial line is dropped, so the output begins at a line start.
	code, out, _ = bgGet(t, url+"&tail=40")
	require.Equal(t, http.StatusOK, code)
	text = out["output"].(string)
	assert.Equal(t, "last line\n", text)
	assert.Equal(t, true, out["truncated"])

	// A bad tail, a bad id, another session's job and a missing job are refused.
	code, _, _ = bgGet(t, url+"&tail=0")
	assert.Equal(t, http.StatusBadRequest, code)
	code, _, _ = bgGet(t, url+"&tail=abc")
	assert.Equal(t, http.StatusBadRequest, code)
	for _, bad := range []string{"abc", "-1", "0", "1.5", "99999999"} {
		code, _, _ = bgGet(t, fmt.Sprintf("%s/api/sessions/live/dev/background-jobs/%s/output?session_id=%s", srv.URL, bad, bgSID))
		assert.Contains(t, []int{http.StatusBadRequest, http.StatusNotFound}, code, bad)
	}
	code, _, _ = bgGet(t, fmt.Sprintf("%s/api/sessions/live/dev/background-jobs/%d/output?session_id=other-session", srv.URL, j.ID))
	assert.Equal(t, http.StatusNotFound, code, "a job of another session is not reachable by its id")
}

func TestBackgroundOutputPathEscapes(t *testing.T) {
	root, _ := filepath.EvalSymlinks(t.TempDir())
	good := bgLayout(t, root, bgSID, "bk1", "hello\n")
	data, size, err := readBackgroundOutputTail(filepath.ToSlash(good), "bk1", bgSID, 1024, bgRootsFor(root))
	require.NoError(t, err)
	assert.Equal(t, "hello\n", string(data))
	assert.EqualValues(t, 6, size)

	refused := func(name, stored, task, session string) {
		t.Helper()
		_, _, err := readBackgroundOutputTail(stored, task, session, 1024, bgRootsFor(root))
		assert.ErrorIs(t, err, errBgOutputRefused, name)
	}
	g := filepath.ToSlash(good)
	refused("relative path", "claude-501/p/"+bgSID+"/tasks/bk1.output", "bk1", bgSID)
	refused("dot dot", strings.Replace(g, "/tasks/", "/tasks/../tasks/", 1), "bk1", bgSID)
	refused("other task id", g, "bk2", bgSID)
	refused("other session", g, "bk1", "other-session")
	refused("bad task id", g, "../bk1", bgSID)
	refused("empty", "", "bk1", bgSID)
	refused("not a claude folder", strings.Replace(g, "claude-501", "notclaude", 1), "bk1", bgSID)

	// A file that is not there, a folder in its place and a file too deep in the tree.
	refused("missing", filepath.ToSlash(filepath.Join(root, "claude-501", "-Users-dev-project", bgSID, "tasks", "nope.output")), "nope", bgSID)
	require.NoError(t, os.Mkdir(filepath.Join(filepath.Dir(good), "bk3.output"), 0o700))
	refused("a folder", filepath.ToSlash(filepath.Join(filepath.Dir(good), "bk3.output")), "bk3", bgSID)

	if runtime.GOOS == "windows" {
		return // creating links needs a privilege there; the checks are the same code
	}
	// The file is a link to a file outside: refused, and the secret it points at is not read.
	secret := filepath.Join(root, "secret.txt")
	require.NoError(t, os.WriteFile(secret, []byte("do not read\n"), 0o600))
	link := filepath.Join(filepath.Dir(good), "bk4.output")
	require.NoError(t, os.Symlink(secret, link))
	refused("file is a link", filepath.ToSlash(link), "bk4", bgSID)

	// The tasks folder is a link to a folder holding a file of the same name.
	other := filepath.Join(root, "elsewhere", "tasks")
	require.NoError(t, os.MkdirAll(other, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(other, "bk5.output"), []byte("elsewhere\n"), 0o600))
	sessDir := filepath.Join(root, "claude-501", "-Users-dev-project", "sess-link")
	require.NoError(t, os.MkdirAll(sessDir, 0o700))
	require.NoError(t, os.Symlink(other, filepath.Join(sessDir, "tasks")))
	refused("tasks is a link", filepath.ToSlash(filepath.Join(sessDir, "tasks", "bk5.output")), "bk5", "sess-link")

	// The project folder is a link to another tree that has the same layout.
	tree := filepath.Join(root, "tree", "sess-p", "tasks")
	require.NoError(t, os.MkdirAll(tree, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(tree, "bk6.output"), []byte("tree\n"), 0o600))
	require.NoError(t, os.Symlink(filepath.Join(root, "tree"), filepath.Join(root, "claude-501", "linked-project")))
	refused("project is a link", filepath.ToSlash(filepath.Join(root, "claude-501", "linked-project", "sess-p", "tasks", "bk6.output")), "bk6", "sess-p")

	bgFIFOEscape(t, root, good)
}

func TestBackgroundStartingRowAndStopReconcile(t *testing.T) {
	_, h := bgTestServer(t)
	ctx := context.Background()
	ls, err := h.ss.GetLiveSession(ctx, bgSID)
	require.NoError(t, err)

	// PreToolUse: only a background Claude shell call makes a row; a foreground call, another tool and a bad id make none.
	h.noteBackgroundStart(ctx, bgSID, "Bash", "toolu_fg", map[string]any{"command": "ls"})
	h.noteBackgroundStart(ctx, bgSID, "Read", "toolu_rd", map[string]any{"run_in_background": true})
	h.noteBackgroundStart(ctx, bgSID, "Bash", "bad id", map[string]any{"command": "ls", "run_in_background": true})
	h.noteBackgroundStart(ctx, bgSID, "Bash", "toolu_bg", map[string]any{"command": "sleep 60", "description": "wait", "run_in_background": true})
	jobs, err := h.ts.ListBackgroundJobs(ctx, bgSID, 0)
	require.NoError(t, err)
	require.Len(t, jobs, 1)
	assert.Equal(t, store.BgStarting, jobs[0].Status)
	assert.Equal(t, "sleep 60", jobs[0].Command)
	assert.Equal(t, "hook", jobs[0].Source)

	// The Stop's list: bk1 is still there (and new to the table), the starting row has no task yet and is left, a job the table had running and the CLI dropped is closed.
	_, err = h.ts.StartBackgroundJob(ctx, store.BackgroundJobStart{SessionID: bgSID, AgentName: "dev", AgentType: "claude", ExternalID: "bgone", ToolUseID: "t2", Command: "x", Source: "transcript"})
	require.NoError(t, err)
	tasks, ok, cleaned := takeBackgroundTasks(map[string]any{"background_tasks": []any{
		map[string]any{"id": "bk1", "type": "shell", "status": "running", "command": "make", "description": "build"},
		map[string]any{"id": "../bad", "type": "shell", "status": "running"},
		map[string]any{"id": "bsub", "type": "subagent", "status": "running"},
		"not a map",
	}})
	require.True(t, ok)
	assert.Nil(t, cleaned, "the list is not stored with the event")
	h.reconcileBackgroundJobs(ctx, ls, tasks)
	jobs, _ = h.ts.ListBackgroundJobs(ctx, bgSID, 0)
	by := map[string]store.BackgroundJob{}
	for _, j := range jobs {
		by[j.ExternalID+"/"+j.ToolUseID] = j
	}
	assert.Equal(t, store.BgRunning, by["bk1/"].Status, "a listed task the table lacked is added")
	assert.Equal(t, "reconcile", by["bk1/"].Source)
	assert.Equal(t, store.BgLost, by["bgone/t2"].Status)
	assert.Equal(t, store.BgStarting, by["/toolu_bg"].Status)
	assert.Len(t, jobs, 3, "no row for the bad id or the subagent")

	// An older hook set sends no list: nothing is reconciled.
	_, ok, cleaned = takeBackgroundTasks(map[string]any{"claude_artifact_ids": []any{"a"}})
	assert.False(t, ok)
	assert.NotNil(t, cleaned)
	// An empty list means nothing runs.
	tasks, ok, _ = takeBackgroundTasks(map[string]any{"background_tasks": []any{}})
	require.True(t, ok)
	h.reconcileBackgroundJobs(ctx, ls, tasks)
	jobs, _ = h.ts.ListBackgroundJobs(ctx, bgSID, 0)
	for _, j := range jobs {
		if j.ExternalID == "bk1" {
			assert.Equal(t, store.BgLost, j.Status)
		}
	}
}

// Codex and agy jobs have no file: the output route serves the end of the output stored with the job (cut and redacted when it was written), and the list says what each agent's reader can name (task #26268).
func TestBackgroundJobOutputOfCodexAndAgyIsTheStoredTail(t *testing.T) {
	srv, h := bgTestServer(t)
	ctx := context.Background()
	for _, ls := range []store.LiveSession{
		{SessionID: "codex-sess", AgentType: "codex", AgentName: "cx", WorkingDir: t.TempDir(), CreatedAt: time.Now().UTC().Format(time.RFC3339)},
		{SessionID: "agy-sess", AgentType: "agy", AgentName: "ag", WorkingDir: t.TempDir(), CreatedAt: time.Now().UTC().Format(time.RFC3339)},
		{SessionID: "pi-sess", AgentType: "pi", AgentName: "pp", WorkingDir: t.TempDir(), CreatedAt: time.Now().UTC().Format(time.RFC3339)},
	} {
		ls := ls
		require.NoError(t, h.ss.RegisterLiveSession(ctx, &ls))
	}
	gh := faketoken.GitHub("R8kd2LqP0vXz7TnWb4YcHs9JmQe1Ua6GfKo3")
	var ids []int64
	for _, c := range []struct{ sess, typ, ext string }{{"codex-sess", "codex", "exec-1"}, {"agy-sess", "agy", "conv/task-3"}} {
		j, err := h.ts.StartBackgroundJob(ctx, store.BackgroundJobStart{SessionID: c.sess, AgentName: c.sess, AgentType: c.typ, ExternalID: c.ext, Command: "make", Source: "transcript"})
		require.NoError(t, err)
		require.NoError(t, h.ts.SetBackgroundOutput(ctx, c.sess, c.ext, "built\nkey "+gh+"\n<b>done</b>\n"))
		ids = append(ids, j.ID)
	}
	for i, c := range []struct{ name, sess, quality string }{{"cx", "codex-sess", "end_only"}, {"ag", "agy-sess", "structured"}, {"pp", "pi-sess", "none"}} {
		code, out, _ := bgGet(t, srv.URL+"/api/sessions/live/"+c.name+"/background-jobs?session_id="+c.sess)
		require.Equal(t, http.StatusOK, code)
		assert.Equal(t, c.quality, out["quality"], c.name)
		if i < 2 {
			job := out["jobs"].([]any)[0].(map[string]any)
			assert.Equal(t, true, job["has_output"])
			assert.NotContains(t, job, "output_tail")
			code, o, _ := bgGet(t, fmt.Sprintf("%s/api/sessions/live/%s/background-jobs/%d/output?session_id=%s", srv.URL, c.name, ids[i], c.sess))
			require.Equal(t, http.StatusOK, code)
			text := o["output"].(string)
			assert.NotContains(t, text, gh)
			assert.Contains(t, text, "<b>done</b>", "a JSON string, never markup")
			assert.Equal(t, true, o["tail_only"])
			assert.Equal(t, false, o["truncated"])
		}
	}
	// Another agent's id for the same job is not reachable.
	code, _, _ := bgGet(t, fmt.Sprintf("%s/api/sessions/live/ag/background-jobs/%d/output?session_id=agy-sess", srv.URL, ids[0]))
	assert.Equal(t, http.StatusNotFound, code)
}
