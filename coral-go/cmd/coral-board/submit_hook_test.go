//go:build unix

package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func hookIn(dir string) submitHookInput {
	return submitHookInput{TaskID: 7, Head: "abc123", Branch: "b", Base: "main", Worktree: dir, Note: "note text", Title: "t", Body: "b"}
}

func TestSubmitHookPassesOnExitZero(t *testing.T) {
	if got := runSubmitHook("exit 0", hookIn(t.TempDir()), 5*time.Second); got != "" {
		t.Fatalf("a hook that exits 0 passes, got %q", got)
	}
}

func TestSubmitHookRefusesWithItsOutput(t *testing.T) {
	got := runSubmitHook("echo 'name the suite'; echo bad >&2; exit 3", hookIn(t.TempDir()), 5*time.Second)
	if !strings.Contains(got, "name the suite") || !strings.Contains(got, "bad") {
		t.Fatalf("the refusal carries the hook's stdout and stderr, got %q", got)
	}
	if got := runSubmitHook("exit 1", hookIn(t.TempDir()), 5*time.Second); got == "" {
		t.Fatal("a hook that fails with no output still refuses")
	}
}

func TestSubmitHookTimeoutRefusesAndKillsTheGroup(t *testing.T) {
	dir := t.TempDir()
	// Both sleeps last an hour: if the timeout did not kill the whole process group, runSubmitHook would still be waiting on the child's pipe and this test would hang until the suite's own timeout. No clock is read.
	got := runSubmitHook("sleep 3600 & sleep 3600", hookIn(dir), 300*time.Millisecond)
	if !strings.Contains(got, "ran over") {
		t.Fatalf("a hook past its limit is refused with that said, got %q", got)
	}
}

func TestSubmitHookEnvironmentIsBuiltFromNothing(t *testing.T) {
	t.Setenv("CORAL_URL", "http://127.0.0.1:1")
	t.Setenv("CORAL_SESSION_ID", "secret-session")
	t.Setenv("CORAL_TOKEN", "secret-token")
	t.Setenv("CORAL_SUBSCRIBER_ID", "agent-x")
	t.Setenv("SOME_OTHER", "leak")
	dir := t.TempDir()
	out := dir + "/env.txt"
	if got := runSubmitHook("env > "+out, hookIn(dir), 5*time.Second); got != "" {
		t.Fatalf("env should pass: %q", got)
	}
	data, _ := os.ReadFile(out)
	env := string(data)
	for _, bad := range []string{"CORAL_URL", "secret-session", "secret-token", "agent-x", "SOME_OTHER", "leak"} {
		if strings.Contains(env, bad) {
			t.Fatalf("the hook's environment holds %q:\n%s", bad, env)
		}
	}
	for _, want := range []string{"CORAL_TASK_ID=7", "CORAL_HEAD=abc123", "CORAL_BRANCH=b", "CORAL_BASE=main", "CORAL_WORKTREE=" + dir, "PATH="} {
		if !strings.Contains(env, want) {
			t.Fatalf("the hook's environment lacks %q:\n%s", want, env)
		}
	}
}

func TestSubmitHookTextGoesOnlyInEnvAndStdin(t *testing.T) {
	in := hookIn(t.TempDir())
	in.Note = "$(touch pwned) `touch pwned2`; rm -rf /"
	in.Branch = "x; touch pwned3"
	out := in.Worktree + "/stdin.json"
	if got := runSubmitHook("cat > "+out, in, 5*time.Second); got != "" {
		t.Fatalf("cat should pass: %q", got)
	}
	data, _ := os.ReadFile(out)
	if !strings.Contains(string(data), `"task_id":7`) || !strings.Contains(string(data), "touch pwned") {
		t.Fatalf("the JSON on stdin carries the task and the note: %s", data)
	}
	for _, f := range []string{"pwned", "pwned2", "pwned3"} {
		if _, err := os.Stat(in.Worktree + "/" + f); err == nil {
			t.Fatalf("note or branch text ran as a command: %s exists", f)
		}
	}
}

func TestSubmitHookOutputIsCappedAndCleaned(t *testing.T) {
	got := runSubmitHook(`printf 'ok\033[31mred\033]0;title\007\n'; head -c 100000 /dev/zero | tr '\0' x; exit 1`, hookIn(t.TempDir()), 5*time.Second)
	if strings.Contains(got, "\x1b") || strings.Contains(got, "\x07") {
		t.Fatalf("control characters were printed: %q", got)
	}
	if len(got) > submitHookOutputCap+200 || !strings.Contains(got, "more bytes of output not shown") {
		t.Fatalf("the output is cut at the cap and says so: %d bytes", len(got))
	}
}

func TestSubmitHookRunsInTheWorktree(t *testing.T) {
	dir := t.TempDir()
	if got := runSubmitHook("pwd > here.txt", hookIn(dir), 5*time.Second); got != "" {
		t.Fatal(got)
	}
	if _, err := os.Stat(dir + "/here.txt"); err != nil {
		t.Fatalf("the hook did not run in the worktree: %v", err)
	}
}

func TestFetchSubmitHookReadsTheCommandAndNeverPassesAnUnreadableOne(t *testing.T) {
	for _, c := range []struct {
		name    string
		status  int
		body    string
		cmd     string
		problem bool
	}{
		{"set", 200, `{"command":"sh check.sh","set":true}`, "sh check.sh", false},
		{"none", 200, `{"command":"","set":false}`, "", false},
		{"older Coral without the route", 404, `{}`, "", false},
		{"server error is said, not passed", 500, `boom`, "", true},
		{"junk is said, not passed", 200, `not json`, "", true},
	} {
		t.Run(c.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/board/team x/submit-review-hook" { // the team's own route, the name escaped
					t.Errorf("wrong path %s", r.URL.Path)
				}
				w.WriteHeader(c.status)
				_, _ = w.Write([]byte(c.body))
			}))
			defer srv.Close()
			old := serverURL
			serverURL = srv.URL
			defer func() { serverURL = old }()
			cmd, problem := fetchSubmitHook("team x")
			if cmd != c.cmd || (problem != "") != c.problem {
				t.Fatalf("got %q / %q", cmd, problem)
			}
			if c.problem && !strings.Contains(problem, "@Orchestrator") {
				t.Fatalf("an unreadable setting says who can override: %q", problem)
			}
		})
	}
}
