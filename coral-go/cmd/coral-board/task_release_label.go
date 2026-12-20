package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clitext"
)

// The release label of a task (task #25154): target_release is the release it is planned for, shipped_in the first release tag that holds its change (from git, never typed).

// releaseWords is how a list or a task says the label: "planned v2.1.33", "shipped in v2.1.33", or both when the change landed in another release than planned ("planned v2.1.33, shipped v2.1.34"). "" when it has none.
func releaseWords(planned, shipped, state string) string {
	planned, shipped = clitext.CleanName(planned), clitext.CleanName(shipped)
	if shipped == "" && state == "not_found" { // approved, a newer tag exists and no matcher found the change in a release (#25193)
		if planned != "" {
			return "planned " + planned + ", not found in a release"
		}
		return "not found in a release"
	}
	switch {
	case planned != "" && shipped != "" && planned != shipped:
		return "planned " + planned + ", shipped " + shipped
	case shipped != "":
		return "shipped in " + shipped
	case planned != "":
		return "planned " + planned
	}
	return ""
}

// releaseSource says where a planned release came from: " (from goal #474)" when the task follows its goal, " (own)" when the task carries its own value.
func releaseSource(planned, from string, goal int64) string {
	switch {
	case planned == "":
		return ""
	case from == "goal" && goal > 0:
		return fmt.Sprintf(" (from goal #%d)", goal)
	case from == "own":
		return " (own)"
	}
	return ""
}

func taskReleaseWords(task map[string]any) string {
	p, _ := task["target_release"].(string)
	s, _ := task["shipped_in"].(string)
	st, _ := task["release_state"].(string)
	return releaseWords(p, s, st)
}

// cmdTaskTargetRelease is "task target-release <task-id> <vX.Y.Z|next|none|inherit>": plan a task for a release (an orchestrator's or the Operator's), say it rides the open batch's release (next), or clear the plan.
func cmdTaskTargetRelease(st *boardState, args []string) {
	const usage = "Usage: coral-board task target-release <task-id> <vX.Y.Z|next|none|inherit>"
	if len(args) != 2 {
		fmt.Fprintln(os.Stderr, usage)
		clierr.Exit1()
	}
	taskID, err := strconv.ParseInt(strings.TrimPrefix(args[0], "#"), 10, 64)
	if err != nil || taskID <= 0 {
		fmt.Fprintf(os.Stderr, "Invalid task ID: %s\n%s\n", args[0], usage)
		clierr.Exit1()
	}
	rel := args[1]
	body := map[string]any{"target_release": rel, "subscriber_id": resolveSubscriberID()}
	data, status, err := apiCallRaw("PATCH", fmt.Sprintf("/%s/tasks/%d", url.PathEscape(st.Project), taskID), body)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error planning the task's release: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}
	var task map[string]any
	_ = json.Unmarshal(data, &task)
	if words := taskReleaseWords(task); words != "" {
		fmt.Printf("Task #%d: %s\n", taskID, words)
		return
	}
	fmt.Printf("Task #%d has no release planned\n", taskID)
}

// fetchReleaseTasks reads the board's tasks planned for, or shipped in, a release, a page at a time.
func fetchReleaseTasks(st *boardState, release string) []map[string]any {
	var tasks []map[string]any
	cursor := ""
	for {
		path := "/" + url.PathEscape(st.Project) + "/tasks?release=" + url.QueryEscape(release) + "&limit=200"
		if cursor != "" {
			path += "&cursor=" + url.QueryEscape(cursor)
		}
		data, status, err := apiCallRaw("GET", path, nil)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
		if status != http.StatusOK {
			fmt.Fprintf(os.Stderr, "Error listing the release's tasks: %s\n", clierr.Describe(nil, status, data))
			clierr.Exit1()
		}
		var page struct {
			Tasks      []map[string]any `json:"tasks"`
			NextCursor string           `json:"next_cursor"`
		}
		if err := json.Unmarshal(data, &page); err != nil {
			fmt.Fprintln(os.Stderr, "Could not read the task list:", err)
			clierr.Exit1()
		}
		tasks = append(tasks, page.Tasks...)
		if page.NextCursor == "" {
			return tasks
		}
		cursor = page.NextCursor
	}
}

// taskListRelease reads task list's --release option ("" when not given): a release tag such as v2.1.33.
func taskListRelease(args []string) string {
	for i, a := range args {
		name, value, inline := strings.Cut(a, "=")
		if name != "--release" {
			continue
		}
		if !inline && i+1 < len(args) {
			value = args[i+1]
		}
		if !regexp.MustCompile(`^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-[A-Za-z0-9.]{1,32})?$`).MatchString(value) {
			fmt.Fprintf(os.Stderr, "--release needs a release tag such as v2.1.33 (got %q)\n", value)
			clierr.Exit1()
		}
		return value
	}
	return ""
}
