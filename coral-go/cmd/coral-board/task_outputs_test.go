package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/artifactjson"
)

// Task #25025 (the Windows team's local-model findings, coral://artifacts/c570747960f2…): a worker needed 4 to 5 tries to complete a task with a required output. --output builds the
// manifest, a refusal prints the command that completes the task, and task detail shows it before the first try.

const requiredName = "feat/multi-currency branch with feature and tests"

// stubGit answers git rev-parse for the commits in known (short or full id -> full id) and HEAD, and git branch --points-at with branch.
func stubGit(t *testing.T, known map[string]string, branch string) {
	t.Helper()
	before := gitOut
	t.Cleanup(func() { gitOut = before })
	gitOut = func(args ...string) (string, error) {
		switch args[0] {
		case "rev-parse":
			ref := strings.TrimSuffix(args[len(args)-1], "^{commit}")
			if full, ok := known[ref]; ok {
				return full, nil
			}
			return "", errors.New("exit status 1")
		case "branch":
			return branch, nil
		}
		return "", errors.New("unexpected git call")
	}
}

func TestAnOutputIsANameAKindAndAValue(t *testing.T) {
	for _, c := range []struct{ in, name, kind, value string }{
		{requiredName + "=commit:4f2a9c1", requiredName, "commit", "4f2a9c1"},
		{"a=b: the report=text:x=y: z", "a=b: the report", "text", "x=y: z"},
		{"screens=file: shots/a b.png ", "screens", "file", "shots/a b.png"},
		{"notes=text:line one\nline two", "notes", "text", "line one\nline two"},
	} {
		n, k, v, err := parseOutputSpec(c.in)
		require.NoError(t, err, c.in)
		assert.Equal(t, []string{c.name, c.kind, c.value}, []string{n, k, v}, c.in)
	}
	for _, c := range []struct{ in, want string }{
		{"just a name", `give --output "<name>=commit:<sha or branch>"`},
		{"=commit:abc", "the output's name is missing"},
		{"x=commit:  ", "nothing after commit:"},
		{"x=url:https://x", `give --output`},
	} {
		_, _, _, err := parseOutputSpec(c.in)
		require.Error(t, err, c.in)
		assert.Contains(t, err.Error(), c.want, c.in)
	}
}

func TestACommitOutputMustBeACommitInThisRepository(t *testing.T) {
	full := strings.Repeat("4f2a9c1e07", 4)
	stubGit(t, map[string]string{"4f2a9c1": full}, "feat/multi-currency")
	rows, err := outputRows(3, []string{requiredName + "=commit:4f2a9c1", "summary=text:Feature and tests pass", "report=file:coral://artifacts/" + strings.Repeat("ab", 32)})
	require.NoError(t, err)
	assert.Equal(t, []map[string]any{
		{"name": requiredName, "kind": "commit", "revision": full, "branch": "feat/multi-currency", "content": "commit " + full + " on branch feat/multi-currency"},
		{"name": "summary", "content": "Feature and tests pass"},
		{"name": "report", "uri": "coral://artifacts/" + strings.Repeat("ab", 32)},
	}, rows, "the full id and its branch; the words; a link uploaded already, as it is")

	_, err = outputRows(3, []string{requiredName + "=commit:deadbee"})
	require.Error(t, err)
	assert.Contains(t, err.Error(), `"deadbee" is not a commit or a branch in this folder's git repository`)
	_, err = outputRows(3, []string{"a=text:x", "a=text:y"})
	require.Error(t, err)
	assert.Contains(t, err.Error(), `--output "a" is given twice`)
	_, err = outputRows(3, []string{"a=file:" + filepath.Join(t.TempDir(), "none.txt")})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "is not a file here")
}

func TestTheReadyCommandHasTheTasksNamesAndKeepsWhatWasGiven(t *testing.T) {
	stubGit(t, map[string]string{"HEAD": strings.Repeat("c0ffee", 7)[:40]}, "")
	cmd, wrong := completeHelp(3, []string{requiredName}, nil, "")
	assert.Equal(t, `coral-board task complete 3 --output '`+requiredName+`=commit:c0ffeec0ffee'`, cmd, "nothing given: this folder's HEAD")
	assert.Empty(t, wrong)

	cmd, wrong = completeHelp(3, []string{requiredName, "Test report"}, map[string]string{"  FEAT/Multi-Currency branch with feature  and tests": "commit:4f2a9c1", "test report": "text:ok"}, "--message 'done'")
	assert.Equal(t, `coral-board task complete 3 --output '`+requiredName+`=commit:4f2a9c1' --output 'Test report=text:ok' --message 'done'`, cmd, "names that differ in case and spaces are the task's, written its way")
	assert.Empty(t, wrong)

	cmd, wrong = completeHelp(3, []string{requiredName}, map[string]string{"fix/discount branch": "commit:4f2a9c1"}, "")
	assert.Equal(t, []string{"fix/discount branch"}, wrong, "a name the task does not ask for is named")
	assert.Contains(t, cmd, `--output '`+requiredName+`=commit:4f2a9c1'`, "one missing and one wrong: the value moves to the task's name")

}

// hostileNames are output names and messages a task (or an agent) may hold that a shell would read as code: quotes, $, backtick, ;, a line break, PowerShell's typographic quotes.
var hostileNames = []string{"it's done", `a'$(touch pwned)`, "x'; touch pwned; '", "`touch pwned`", `$(touch pwned) and ${HOME}`, `say "hi" \ \'`, "two\nlines'", "a\u2019$(x)\u2018b", "plain"}

// Task #25039 (QA Engineer 2's review of #25025): the ready command is pasted into a POSIX shell on a Mac or Linux and into PowerShell on Windows; each quoting is one word of exactly the text,
// with nothing run. The POSIX form is run through sh; the PowerShell form is read by PowerShell's rules for a single-quoted string (and run through pwsh when it is installed).
func TestTheReadyCommandQuotesHostileTextAsOneLiteralWordInBothShells(t *testing.T) {
	sh, shErr := exec.LookPath("sh") // none on a plain Windows runner: the POSIX form is checked where it is pasted
	dir := t.TempDir()
	for _, s := range hostileNames {
		if shErr == nil {
			q := shellQuoteFor("linux", s)
			cmd := exec.Command(sh, "-c", "printf %s "+q)
			cmd.Dir = dir
			out, err := cmd.Output()
			require.NoError(t, err, q)
			assert.Equal(t, s, string(out), "sh reads %s as the text", q)
			assert.NoFileExists(t, filepath.Join(dir, "pwned"), q)
		}

		p := shellQuoteFor("windows", s)
		assert.Equal(t, s, readPowerShellSingleQuoted(t, p), "PowerShell reads %s as the text", p)
	}
	assert.Equal(t, `'it'\''s done'`, shellQuoteFor("darwin", "it's done"))
	assert.Equal(t, `'it''s done'`, shellQuoteFor("windows", "it's done"))
	assert.Equal(t, "'a\u2019\u2019$(x)\u2018\u2018b'", shellQuoteFor("windows", "a\u2019$(x)\u2018b"), "a typographic quote ends a PowerShell string too: doubled")

	if pwsh, err := exec.LookPath("pwsh"); err == nil {
		for _, s := range hostileNames {
			cmd := exec.Command(pwsh, "-NoProfile", "-NonInteractive", "-Command", "[Console]::Out.Write("+shellQuoteFor("windows", s)+")")
			cmd.Dir = dir
			out, err := cmd.Output()
			require.NoError(t, err, s)
			assert.Equal(t, s, string(out), "pwsh")
		}
		assert.NoFileExists(t, filepath.Join(dir, "pwned"))
	}
}

// readPowerShellSingleQuoted is PowerShell's reading of a single-quoted string (about_Quoting_Rules): it opens and closes with a single-quote character (ASCII or U+2018 to U+201B), a doubled
// one inside is one, and nothing else is special. It fails the test when the word ends early (the rest would be code).
func readPowerShellSingleQuoted(t *testing.T, word string) string {
	t.Helper()
	rs := []rune(word)
	require.True(t, len(rs) >= 2 && strings.ContainsRune(psSingleQuotes, rs[0]), "opens with a quote: %s", word)
	var b strings.Builder
	for i := 1; i < len(rs); i++ {
		if !strings.ContainsRune(psSingleQuotes, rs[i]) {
			b.WriteRune(rs[i])
			continue
		}
		if i+1 < len(rs) && strings.ContainsRune(psSingleQuotes, rs[i+1]) {
			b.WriteRune(rs[i])
			i++
			continue
		}
		require.Equal(t, len(rs)-1, i, "the string ends before the word does, so the rest is code: %s", word)
	}
	return b.String()
}

// The whole complete: --output rows are sent as the manifest, with --artifacts rows (a single object, CRLF) before them.
func TestTaskCompleteSendsTheOutputsAsItsManifest(t *testing.T) {
	dir := isolateBoardEnv(t)
	t.Setenv("CORAL_SUBSCRIBER_ID", "Lead")
	saveState(&boardState{Project: "invoice", JobTitle: "Lead"})
	full := strings.Repeat("4f2a9c1e07", 4)
	stubGit(t, map[string]string{"4f2a9c1": full}, "")
	manifest := filepath.Join(dir, "out.json")
	require.NoError(t, os.WriteFile(manifest, []byte("{\r\n \"name\": \"notes\",\r\n \"content\": \"one\r\ntwo\"\r\n}\r\n"), 0600))
	var mu sync.Mutex
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path == "/api/board/invoice/tasks/3/complete" {
			require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"id":3,"title":"Multi-currency"}`))
	}))
	defer srv.Close()
	serverURL = srv.URL
	before := os.Args
	defer func() { os.Args = before }()
	os.Args = []string{"coral-board", "task", "complete", "3", "--artifacts", manifest, "--output", requiredName + "=commit:4f2a9c1", "--message", "done"}
	out := captureStdout(t, cmdTask)
	assert.Contains(t, out, "Finished Task #3 (success)")
	mu.Lock()
	defer mu.Unlock()
	rows, _ := body["artifacts"].([]any)
	require.Len(t, rows, 2, "%v", body)
	assert.Equal(t, map[string]any{"name": "notes", "content": "one\ntwo"}, rows[0])
	assert.Equal(t, full, rows[1].(map[string]any)["revision"])
	assert.Equal(t, requiredName, rows[1].(map[string]any)["name"])
}

// A refusal for a missing or misnamed output prints the command that completes the task, ready to run: in a subprocess, as an agent runs it, since a refusal exits.
func TestARefusedCompletionPrintsTheReadyCommand(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/health":
			w.Write([]byte(`{"status":"ok","version":"test"}`))
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/tasks/3/complete"):
			w.WriteHeader(400)
			w.Write([]byte(`{"error":"required output \"` + requiredName + `\" is missing"}`))
		case r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/tasks/3"):
			w.Write([]byte(`{"id":3,"title":"Multi-currency","status":"in_progress","workflow":{"required_outputs":["` + requiredName + `"]}}`))
		default:
			w.Write([]byte(`{}`))
		}
	}))
	defer srv.Close()
	dir := subscribedDataDir(t, srv.URL)
	res := runBoard(t, srv.URL, dir, "task", "complete", "3", "--message", "it's done", "--output", "fix branch=text:see the PR")
	assert.NotEqual(t, 0, res.code, res.stderr)
	assert.Contains(t, res.stderr, `required output "`+requiredName+`" is missing`)
	assert.Contains(t, res.stderr, "Task #3 asks for 1 required output(s) matched by name exactly:\n  - "+requiredName)
	assert.Contains(t, res.stderr, `Output "fix branch" is not a name this task asks for.`)
	assert.Contains(t, res.stderr, `coral-board task complete 3 --output '`+requiredName+`=text:see the PR' --message `+shellQuote("it's done"))

	res = runBoard(t, srv.URL, dir, "task", "complete", "3")
	assert.Regexp(t, regexp.MustCompile(`coral-board task complete 3 --output '`+regexp.QuoteMeta(requiredName)+`=commit:([0-9a-f]{12}|<sha>)'`), res.stderr, "nothing given: a commit, this folder's HEAD")
}

func TestTaskDetailOfAnOpenTaskShowsTheCommandThatCompletesIt(t *testing.T) {
	stubGit(t, map[string]string{"HEAD": strings.Repeat("c0ffee", 7)[:40]}, "")
	task := map[string]any{"id": float64(3), "revision": 1, "priority": "high", "status": "in_progress", "title": "Multi-currency", "workflow": map[string]any{"required_outputs": []any{requiredName}}}
	out := captureStdout(t, func() { printTaskRead(task, false) })
	assert.Contains(t, out, "Task #3 asks for 1 required output(s) matched by name exactly:")
	assert.Contains(t, out, `coral-board task complete 3 --output '`+requiredName+`=commit:c0ffeec0ffee' --message 'what was done'`)

	task["status"] = "completed"
	assert.NotContains(t, captureStdout(t, func() { printTaskRead(task, false) }), "Complete it with", "a finished task has nothing to complete")
	task["status"], task["workflow"] = "in_progress", map[string]any{}
	assert.NotContains(t, captureStdout(t, func() { printTaskRead(task, false) }), "Complete it with", "a task that asks for no output")
}

func TestAManifestWithALocalFileAsItsURIIsToldTheOutputThatUploadsIt(t *testing.T) {
	dir := t.TempDir()
	report := filepath.Join(dir, "report.md")
	require.NoError(t, os.WriteFile(report, []byte("# ok"), 0600))
	manifest := filepath.Join(dir, "m.json")
	data, _ := json.Marshal(map[string]any{"name": "Test report", "uri": report})
	require.NoError(t, os.WriteFile(manifest, data, 0600))
	_, err := readArtifactsManifest(manifest)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "has the local file")
	assert.Contains(t, err.Error(), "--output 'Test report=file:"+report+"'")
}

// Task #25039: on a detached checkout git lists "(HEAD detached at X)" first; the output names the branch at that commit, or none, never the detached line. A real repository, not a stub.
func TestACommitOutputOnADetachedCheckoutNamesARealBranchOrNone(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	repo := t.TempDir()
	git := func(args ...string) string {
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.invalid", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.invalid", "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1")
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, "git %v: %s", args, out)
		return strings.TrimSpace(string(out))
	}
	git("init", "-q", "-b", "main")
	git("commit", "-q", "--allow-empty", "-m", "one")
	first := git("rev-parse", "HEAD")
	git("checkout", "-q", "--detach")
	t.Chdir(repo)

	row, err := commitOutput("fix", first[:9])
	require.NoError(t, err)
	assert.Equal(t, "main", row["branch"], "the branch at that commit, not the detached line git lists first")
	assert.Equal(t, "commit "+first+" on branch main", row["content"])

	git("commit", "-q", "--allow-empty", "-m", "two, on no branch")
	row, err = commitOutput("fix", "HEAD")
	require.NoError(t, err)
	assert.NotContains(t, row, "branch", "a commit no branch points at names none")
	assert.NotContains(t, row["content"], "no branch")
	assert.NotContains(t, row["content"], "detached")
}

// Task #25243: a branch is a commit output, and the first commit of the repository is warned about. Task #25332: a near output name is NOT the name (the server refuses it); the advice only offers the
// value the caller gave under the near name, under the name the task asks for, in the command it prints for the caller to run.

func TestTheAdviceOffersANearNamesValueUnderTheRequiredName(t *testing.T) {
	cmd, wrong := completeHelp(7, []string{"fix commit"}, map[string]string{"fix-commit.txt": "text:done"}, "")
	assert.Empty(t, wrong, "the printed command carries the value under the required name")
	assert.Contains(t, cmd, `--output 'fix commit=text:done'`)
	for _, c := range []struct{ a, b string }{{"Fix_Commit", "fix commit"}, {"fix  commit.md", "FIX-COMMIT"}, {`"fix commit"`, "fix commit"}} {
		assert.Equal(t, nameKey(c.a), nameKey(c.b), c.a+" / "+c.b)
	}
	assert.NotEqual(t, nameKey("fix commit"), nameKey("fix commits"))
}

func TestACommitOutputTakesABranchAndRecordsItsTip(t *testing.T) {
	const tip = "4f2a9c1e07b3d5a8c6e1f0a9b8d7c6e5f4a3b2c1"
	stubGit(t, map[string]string{"fd2-7": tip, "refs/heads/fd2-7": tip}, "main\nfd2-7")
	row, err := commitOutput("the branch", "fd2-7")
	require.NoError(t, err)
	assert.Equal(t, tip, row["revision"], "the branch is resolved to its tip commit")
	assert.Equal(t, "fd2-7", row["branch"], "the branch the caller named, not another branch at the same commit")
	assert.Equal(t, "commit "+tip+" on branch fd2-7", row["content"])

	// a branch only on the remote
	stubGit(t, map[string]string{"refs/remotes/origin/fd2-9": tip}, "")
	row, err = commitOutput("the branch", "fd2-9")
	require.NoError(t, err)
	assert.Equal(t, tip, row["revision"])
	assert.Equal(t, "fd2-9", row["branch"])

	// neither a commit nor a branch
	_, err = commitOutput("the branch", "no-such")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "not a commit or a branch")
}

func TestARootCommitOutputWarnsAndStillCompletes(t *testing.T) {
	const root, later = "1111111111111111111111111111111111111111", "2222222222222222222222222222222222222222"
	before := gitOut
	t.Cleanup(func() { gitOut = before })
	gitOut = func(args ...string) (string, error) {
		switch args[0] {
		case "rev-parse":
			ref := strings.TrimSuffix(args[len(args)-1], "^{commit}")
			if ref == "root" || ref == root {
				return root, nil
			}
			if ref == "later" || ref == later {
				return later, nil
			}
			return "", errors.New("exit status 1")
		case "rev-list": // --parents -n 1 <id>: the id, then its parents
			if args[len(args)-1] == root {
				return root, nil
			}
			return later + " " + root, nil
		case "branch":
			return "main", nil
		}
		return "", errors.New("unexpected git call")
	}
	var warned []string
	beforeWarn := outputWarn
	t.Cleanup(func() { outputWarn = beforeWarn })
	outputWarn = func(m string) { warned = append(warned, m) }

	row, err := commitOutput("the work", "root")
	require.NoError(t, err, "a warning, not a refusal")
	assert.Equal(t, root, row["revision"])
	require.Len(t, warned, 1)
	assert.Contains(t, warned[0], "first (root) commit")
	assert.Contains(t, warned[0], root[:12])

	warned = nil
	_, err = commitOutput("the work", "later")
	require.NoError(t, err)
	assert.Empty(t, warned, "a commit with a parent is not warned about")
}

// Task #25351: task detail prints the same completion as a manifest to fill, with the task's own output names, and the line that passes it; task list names an open task's required outputs under the table.
func TestTaskDetailPrintsAReadyManifestWithTheTasksOwnNames(t *testing.T) {
	stubGit(t, map[string]string{"HEAD": strings.Repeat("c0ffee", 7)[:40]}, "")
	task := map[string]any{"id": float64(3), "revision": 1, "priority": "high", "status": "in_progress", "title": "Ship", "workflow": map[string]any{"required_outputs": []any{"fix commit", "test report"}}}
	out := captureStdout(t, func() { printTaskRead(task, false) })
	assert.Contains(t, out, `[{"name":"fix commit","content":"<text>"},{"name":"test report","content":"<text>"}]`)
	assert.Contains(t, out, `coral-board task complete 3 --artifacts outputs.json --message 'what was done'`)
	assert.Contains(t, out, `{"name":"<output name>","revision":"<full commit id>"}`)
	assert.Less(t, strings.Index(out, "--output '"), strings.Index(out, "--artifacts outputs.json"), "--output first, the manifest second")

	// the manifest is real JSON a person can save as it is
	start := strings.Index(out, "[{")
	var rows []map[string]string
	require.NoError(t, json.Unmarshal([]byte(out[start:start+strings.Index(out[start:], "\n")]), &rows))
	require.Len(t, rows, 2)
	assert.Equal(t, "fix commit", rows[0]["name"])

	task["status"] = "completed"
	assert.NotContains(t, captureStdout(t, func() { printTaskRead(task, false) }), "outputs.json")
}

func TestTaskListNamesAnOpenTasksRequiredOutputsExactly(t *testing.T) {
	tasks := []map[string]any{
		{"id": float64(3), "status": "in_progress", "priority": "high", "title": "Ship", "workflow": map[string]any{"required_outputs": []any{"fix commit", "test report"}}},
		{"id": float64(4), "status": "completed", "priority": "high", "title": "Old", "workflow": map[string]any{"required_outputs": []any{"gone"}}},
		{"id": float64(5), "status": "pending", "priority": "low", "title": "Plain"},
	}
	out := captureStdout(t, func() { printTaskList(tasks, false) })
	assert.Contains(t, out, "Required outputs, by exact name")
	assert.Contains(t, out, "  #3: fix commit; test report")
	assert.NotContains(t, out, "gone", "a finished task has nothing left to name")
	assert.NotContains(t, out, "#5:")
	assert.NotContains(t, captureStdout(t, func() { printTaskList(tasks[2:], false) }), "Required outputs")
}

// Task #25482 (the Windows team's QA on v2.1.35): the ready command gave every missing output this folder's HEAD, so a text output such as "test report" showed a commit hash. Only an output
// named as a commit, revision or branch gets the commit; any other gets a placeholder in its own name.
func TestTheReadyCommandGivesACommitOnlyToACommitOutput(t *testing.T) {
	stubGit(t, map[string]string{"HEAD": strings.Repeat("c0ffee", 7)[:40]}, "")
	cmd, _ := completeHelp(7, []string{"Fix commit", "test report"}, nil, "")
	assert.Equal(t, `coral-board task complete 7 --output 'Fix commit=commit:c0ffeec0ffee' --output 'test report=text:<test report>'`, cmd)

	for _, name := range []string{"commit", "Fix-Commit.txt", "head SHA", "revision", "rev", "the hash", "fix branch", "feat/x branch with tests", "HEAD"} {
		assert.True(t, isCommitOutput(name), name)
	}
	for _, name := range []string{"test report", "summary", "screenshot", "shadow notes", "committee notes", "prevision", "headline", "Change log"} {
		assert.False(t, isCommitOutput(name), name)
	}

	cmd, _ = completeHelp(7, []string{"it's a report"}, nil, "")
	assert.Equal(t, `coral-board task complete 7 --output `+shellQuote("it's a report=text:<it's a report>"), cmd, "a text placeholder keeps the PowerShell-safe quoting of task #25039")
	assert.Equal(t, `'it''s a report=text:<it''s a report>'`, shellQuoteFor("windows", "it's a report=text:<it's a report>"))
}

// #25873: --artifacts takes a file, "-" for stdin; the JSON itself is told what to pass instead.
func TestTaskCompleteArtifactsTakesStdinAndRefusesTheJSONItself(t *testing.T) {
	isolateBoardEnv(t)
	t.Setenv("CORAL_SUBSCRIBER_ID", "Lead")
	saveState(&boardState{Project: "invoice", JobTitle: "Lead"})
	var mu sync.Mutex
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path == "/api/board/invoice/tasks/3/complete" {
			require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"id":3,"title":"T"}`))
	}))
	defer srv.Close()
	serverURL = srv.URL
	before := os.Args
	defer func() { os.Args = before; artifactjson.SetStdin(os.Stdin) }()

	artifactjson.SetStdin(strings.NewReader(`[{"name":"notes","content":"hi"}]`))
	os.Args = []string{"coral-board", "task", "complete", "3", "--artifacts", "-", "--message", "done"}
	out := captureStdout(t, cmdTask)
	assert.Contains(t, out, "Finished Task #3")
	mu.Lock()
	rows, _ := body["artifacts"].([]any)
	mu.Unlock()
	require.Len(t, rows, 1, "%v", body)
	assert.Equal(t, "notes", rows[0].(map[string]any)["name"])

	_, err := readArtifactsManifest(`[{"name":"notes"}]`)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "not the JSON itself")
	assert.NotContains(t, err.Error(), "cannot find")
}
