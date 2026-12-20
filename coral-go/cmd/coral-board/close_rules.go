package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/subgentic/coral/internal/artifactjson"
)

// The close rule (task #24957) that stays in coral-board: a flake task with a code change owes a stated cause and its first failure's output at close. It reads only the task's own text and note, so it names no repo.
// The submit-time test rules moved out of this binary (#28367): the Operator sets a submit-review hook, and this repo's hook is tools/submit-review-check.sh.

// skipFlagHelp is the override's help text.
const skipFlagHelp = "Operator override of the close rule and of the submit-review hook: say why; the reason goes into the note"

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

// skipLine is the one line a skipped rule adds to the note: the reason and how many problems it overrode, never the list (a list of suites went past the 64 KiB message limit on task #25329).
func skipLine(skip string, problems []string) string {
	reason := strings.TrimSpace(skip)
	if len(reason) > 300 {
		reason = reason[:300] + "..."
	}
	return fmt.Sprintf("Test rules skipped (%s): %d unmet.", reason, len(problems))
}

// refuseTestProblems prints the problems and exits 1; with a skip reason it lets the call go on and returns the line to add to the note.
func refuseTestProblems(what string, problems []string, skip string) string {
	if len(problems) == 0 {
		return ""
	}
	if strings.TrimSpace(skip) != "" {
		return skipLine(skip, problems)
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
	data, err := artifactjson.Read(path)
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
