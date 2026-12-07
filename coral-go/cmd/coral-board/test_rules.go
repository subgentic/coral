package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/gitutil"
)

// Test rules at submit and close (task #24957, from the Operator-approved test audit #24938). Each rule reads what the commit changed, so a case that already exists never blocks: only a new or changed one
// does. The Operator or the orchestrator overrides with --skip-test-rules "why"; the reason is added to the note, so the reviewer sees it.

// skipFlagHelp is the override's help text.
const skipFlagHelp = "Operator override of the test rules (submit-review, complete): say why; the reason goes into the note"

// parseListedSuites is the suites affected_suites.mjs lists: the lines that start with a tests/frontend path.
func parseListedSuites(out string) []string {
	var suites []string
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "tests/frontend/") && strings.Contains(line, ".test.") {
			suites = append(suites, strings.TrimSpace(line))
		}
	}
	return suites
}

// suiteRecorded is whether the note names the suite as run: by file name or by the short name without ".test.js".
func suiteRecorded(note, suite string) bool {
	base := suite[strings.LastIndex(suite, "/")+1:]
	short := strings.TrimSuffix(strings.TrimSuffix(base, ".js"), ".test")
	return strings.Contains(note, base) || strings.Contains(note, short)
}

var stressRun = regexp.MustCompile(`(?i)--stress[ =]+(\d+)`)

// hasStressRun is whether the note records a --stress run of 10 or more.
func hasStressRun(note string) bool {
	for _, m := range stressRun.FindAllStringSubmatch(note, -1) {
		if n, _ := strconv.Atoi(m[1]); n >= 10 {
			return true
		}
	}
	return false
}

// changedBrowserSuites picks the new or changed *_browser.test.js files from `git diff --name-only` output.
func changedBrowserSuites(names string) []string {
	var out []string
	for _, n := range strings.Fields(names) {
		if strings.HasPrefix(n, "tests/frontend/") && strings.HasSuffix(n, "_browser.test.js") {
			out = append(out, n)
		}
	}
	return out
}

var (
	timeoutNumber = regexp.MustCompile(`(?i)\b(\w*timeout\w*|\w*wait\w*)\b[^\n]*?(\d{3,})`)
	retryWord     = regexp.MustCompile(`(?i)\b(retries|retry\w*|attempts)\b`)
)

// raisesTimeoutOrRetry is whether a `git diff -U0` text raises a timeout (a changed line whose timeout number is larger than the removed one) or adds a retry.
func raisesTimeoutOrRetry(diff string) bool {
	oldMax := map[string]int{}
	var plus []string
	oldRetry := false
	for _, line := range strings.Split(diff, "\n") {
		if strings.HasPrefix(line, "+++") || strings.HasPrefix(line, "---") || len(line) == 0 {
			continue
		}
		switch line[0] {
		case '-':
			if m := timeoutNumber.FindStringSubmatch(line); m != nil {
				n, _ := strconv.Atoi(m[2])
				if n > oldMax[strings.ToLower(m[1])] {
					oldMax[strings.ToLower(m[1])] = n
				}
			}
			oldRetry = oldRetry || retryWord.MatchString(line)
		case '+':
			plus = append(plus, line)
		}
	}
	for _, line := range plus {
		if m := timeoutNumber.FindStringSubmatch(line); m != nil {
			n, _ := strconv.Atoi(m[2])
			if old, ok := oldMax[strings.ToLower(m[1])]; ok && n > old {
				return true
			}
		}
		if retryWord.MatchString(line) && !oldRetry {
			return true
		}
	}
	return false
}

var flakeWord = regexp.MustCompile(`(?i)\bfla(ke|kes|ky|kiness)\b`)

// saysFlake is whether the task text names a flake.
func saysFlake(text string) bool { return flakeWord.MatchString(text) }

var causeStated = regexp.MustCompile(`(?i)\bcause\s*[:=-]\s*[^\n]{12,}`)

// closeFlakeProblems is what a flake task with a code change still owes at close: a stated cause and the first failure's output attached. artifactNames are the names in the --artifacts manifest.
func closeFlakeProblems(title, body, message string, artifactNames []string) []string {
	if !saysFlake(title + "\n" + body) {
		return nil
	}
	var p []string
	if !causeStated.MatchString(message) {
		p = append(p, `state the cause in the note: "Cause: <what made it fail>" (at least a short sentence)`)
	}
	got := false
	for _, n := range artifactNames {
		l := strings.ToLower(n)
		if strings.Contains(l, "fail") && (strings.Contains(l, "first") || strings.Contains(l, "output")) {
			got = true
		}
	}
	if !got {
		p = append(p, `attach the first failure's output: an artifact named "first failure output" in --artifacts`)
	}
	return p
}

// submitTestProblems is what a submit still owes: the listed affected suites recorded, a --stress 10 run for a new or changed browser suite, and a flake task for a raised timeout or added retry.
// dir is the folder the git and node commands run in; taskText reads the task's title and body, and is only called when a raised timeout needs it.
func submitTestProblems(dir, head, note string, taskText func() string) []string {
	if head == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	git := func(args ...string) (string, bool) {
		out, err := gitutil.Command(ctx, dir, args...).Output()
		return string(out), err == nil
	}
	top, ok := git("rev-parse", "--show-toplevel")
	if !ok {
		return nil
	}
	top = strings.TrimSpace(top)
	base := ""
	for _, ref := range []string{"origin/main", "main"} {
		if out, ok := git("merge-base", ref, head); ok {
			base = strings.TrimSpace(out)
			break
		}
	}
	if base == "" {
		return nil // no base to compare with: nothing to read
	}
	var problems []string
	if _, err := os.Stat(top + "/tests/frontend/affected_suites.mjs"); err == nil {
		if node, err := exec.LookPath("node"); err == nil {
			cmd := exec.CommandContext(ctx, node, top+"/tests/frontend/affected_suites.mjs", base, head)
			cmd.Dir = top
			if out, err := cmd.Output(); err == nil {
				var missing []string
				for _, s := range parseListedSuites(string(out)) {
					if !suiteRecorded(note, s) {
						missing = append(missing, s)
					}
				}
				if len(missing) > 0 {
					problems = append(problems, "run these suites on the commit and name each in the note with its result: "+strings.Join(missing, ", "))
				}
			}
		}
	}
	if names, ok := git("diff", "--name-only", base, head); ok {
		if bs := changedBrowserSuites(names); len(bs) > 0 && !hasStressRun(note) {
			problems = append(problems, "a new or changed browser suite ("+strings.Join(bs, ", ")+") needs a stress run: run it with --stress 10 and put that line in the note")
		}
	}
	if diff, ok := git("diff", "-U0", "--no-color", base, head, "--", "tests", ":(glob)**/*_test.go"); ok && raisesTimeoutOrRetry(diff) && !saysFlake(taskText()) {
		problems = append(problems, "the commit raises a timeout or adds a retry in a test, but the task does not say flake: file a flake task that names the cause, or drop the change")
	}
	return problems
}

// refuseTestProblems prints the problems and exits 1; with a skip reason it lets the call go on and returns the line to add to the note.
func refuseTestProblems(what string, problems []string, skip string) string {
	if len(problems) == 0 {
		return ""
	}
	if strings.TrimSpace(skip) != "" {
		return "Test rules skipped (" + strings.TrimSpace(skip) + "): " + strings.Join(problems, "; ")
	}
	fmt.Fprintf(os.Stderr, "%s refused by the test rules:\n", what)
	for _, p := range problems {
		fmt.Fprintln(os.Stderr, "  - "+p)
	}
	fmt.Fprintln(os.Stderr, `fix it, or override with --skip-test-rules "why" (the Operator's call)`)
	os.Exit(1)
	return ""
}

// taskTextOf fetches the task's title, body and whether a head was submitted.
func taskTextOf(project string, id int64) (title, body string, submitted bool) {
	data, status, err := apiCallRaw("GET", fmt.Sprintf("/%s/tasks/%d", url.PathEscape(project), id), nil)
	if err != nil || status != 200 {
		return
	}
	var t struct {
		Title    string  `json:"title"`
		Body     *string `json:"body"`
		Workflow struct {
			SubmittedHead string `json:"submitted_head"`
		} `json:"workflow"`
	}
	if json.Unmarshal(data, &t) != nil {
		return
	}
	if t.Body != nil {
		body = *t.Body
	}
	return t.Title, body, t.Workflow.SubmittedHead != ""
}

// manifestNames is the artifact names in a --artifacts manifest file; none when there is no file or it does not parse (the call itself reports that).
func manifestNames(path string) []string {
	if path == "" {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var list []struct {
		Name string `json:"name"`
	}
	if json.Unmarshal(data, &list) != nil {
		return nil
	}
	var names []string
	for _, a := range list {
		names = append(names, a.Name)
	}
	return names
}
