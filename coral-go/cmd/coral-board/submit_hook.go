package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/shellscript"
)

// The submit-review hook (task #28367): the team's one command, set by the Operator (POST /api/board/submit-review-hook with the team in the body), run here, on the agent's computer, before submit-review sends anything. A non-zero exit or a timeout refuses
// the submit. Security's rules: the command is the stored text and nothing else; the task, note, branch and folder go only in the environment and in the JSON on stdin; the child gets an environment built from
// nothing (PATH, HOME, the five CORAL_ values), never this process's own, which holds the agent's token; its output is cleaned and capped.

const (
	submitHookTimeout   = 10 * time.Minute
	submitHookOutputCap = 16 << 10
)

// submitHookInput is what the hook is told: the same in the environment (the first five) and as JSON on stdin (all).
type submitHookInput struct {
	TaskID   int64  `json:"task_id"`
	Head     string `json:"head"`
	Branch   string `json:"branch"`
	Base     string `json:"base"`
	Worktree string `json:"worktree"`
	Note     string `json:"note"`
	Title    string `json:"title"`
	Body     string `json:"body"`
}

// submitHookEnv is the child's whole environment.
func submitHookEnv(in submitHookInput) []string {
	env := []string{
		"CORAL_TASK_ID=" + strconv.FormatInt(in.TaskID, 10),
		"CORAL_HEAD=" + in.Head,
		"CORAL_BRANCH=" + in.Branch,
		"CORAL_BASE=" + in.Base,
		"CORAL_WORKTREE=" + in.Worktree,
	}
	for _, k := range []string{"PATH", "HOME", "SYSTEMROOT", "USERPROFILE", "TMPDIR", "TEMP"} { // the program lookup and a home to find its tools; nothing that names this agent
		if v := os.Getenv(k); v != "" {
			env = append(env, k+"="+v)
		}
	}
	return env
}

// cappedBuffer keeps the first n bytes and counts the rest.
type cappedBuffer struct {
	buf     bytes.Buffer
	n       int
	dropped int
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	room := c.n - c.buf.Len()
	if room > len(p) {
		room = len(p)
	}
	if room > 0 {
		c.buf.Write(p[:room])
	}
	c.dropped += len(p) - max(room, 0)
	return len(p), nil
}

// hookOutputText is the hook's output as it is printed: cleaned of control characters and cut at the cap.
func hookOutputText(c *cappedBuffer) string {
	out := clitext.Clean(strings.TrimSpace(c.buf.String()))
	if c.dropped > 0 {
		out += fmt.Sprintf("\n[%d more bytes of output not shown]", c.dropped)
	}
	return out
}

// runSubmitHook runs the stored command. It returns a refusal text, "" when the hook passed or none is set. read is how the command is fetched (a test swaps it).
func runSubmitHook(command string, in submitHookInput, timeout time.Duration) string {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	c, done, _, err := shellscript.Command(ctx, heavyShell(), command)
	if err != nil {
		return "the submit-review hook could not be started: " + clitext.Clean(err.Error())
	}
	defer done()
	c.Env = submitHookEnv(in)
	c.Dir = in.Worktree
	stdin, _ := json.Marshal(in)
	c.Stdin = bytes.NewReader(stdin)
	out := &cappedBuffer{n: submitHookOutputCap}
	c.Stdout, c.Stderr = out, out
	c.WaitDelay = 5 * time.Second
	afterStart, closeJob := heavyOwnGroup(c)
	defer closeJob()
	if err := c.Start(); err != nil {
		return "the submit-review hook could not be started: " + clitext.Clean(err.Error())
	}
	if err := afterStart(); err != nil {
		_ = c.Process.Kill()
		_ = c.Wait()
		return "the submit-review hook could not be started: " + clitext.Clean(err.Error())
	}
	werr := c.Wait()
	text := hookOutputText(out)
	if ctx.Err() == context.DeadlineExceeded {
		return fmt.Sprintf("the submit-review hook ran over %s and was stopped.\n%s", timeout, text)
	}
	if werr == nil {
		return ""
	}
	if _, ok := werr.(*exec.ExitError); !ok {
		return "the submit-review hook failed to run: " + clitext.Clean(werr.Error())
	}
	if text == "" {
		text = "the submit-review hook exited with an error and printed nothing"
	}
	return text
}

// fetchSubmitHook reads the team's stored command (GET /api/board/{project}/submit-review-hook). An older Coral without the route (404) has no hook; any other failure is said and refuses the submit, so a check that cannot be read is never a silent pass.
func fetchSubmitHook(project string) (command string, problem string) {
	data, status, err := apiCallRaw("GET", "/"+url.PathEscape(project)+"/submit-review-hook", nil)
	if status == http.StatusNotFound {
		return "", ""
	}
	if err != nil || status != http.StatusOK {
		return "", "could not read the submit-review hook setting (" + clitext.Clean(clierr.Describe(err, status, data)) + "): submit-review will not pass a check it could not read. Try again, or ask @Orchestrator for an override"
	}
	var r struct {
		Command string `json:"command"`
	}
	if json.Unmarshal(data, &r) != nil {
		return "", "could not read the submit-review hook setting: the answer was not understood. Try again, or ask @Orchestrator for an override"
	}
	return strings.TrimSpace(r.Command), ""
}

// submitHookProblems is the hook's answer for a submit: the problem lines (empty when none is set or it passed).
func submitHookProblems(project string, in submitHookInput, taskText func() (string, string)) []string {
	cmd, problem := fetchSubmitHook(project)
	if problem != "" {
		return []string{problem}
	}
	if cmd == "" {
		return nil
	}
	if taskText != nil {
		in.Title, in.Body = taskText() // read only when a hook will run
	}
	if out := runSubmitHook(cmd, in, submitHookTimeout); out != "" {
		return []string{out}
	}
	return nil
}

// refuseSubmitHook prints the hook's problems and exits 1, as the old test rules did; with a skip reason the submit goes on and the line to add to the note comes back.
func refuseSubmitHook(problems []string, skip string) string {
	if len(problems) == 0 {
		return ""
	}
	if strings.TrimSpace(skip) != "" {
		return skipLine(skip, problems)
	}
	fmt.Fprintln(os.Stderr, "submit-review refused by the submit-review hook:")
	for _, p := range problems {
		fmt.Fprintln(os.Stderr, "  "+strings.ReplaceAll(p, "\n", "\n  "))
	}
	fmt.Fprintln(os.Stderr, `fix what it names and submit again, or post to @Orchestrator for an override (--skip-test-rules "why" is the Operator's or the Orchestrator's call)`)
	os.Exit(1)
	return ""
}
