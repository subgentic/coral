package main

import (
	"encoding/json"
	"fmt"
	"github.com/subgentic/coral/internal/clihelp"
	"io"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clitext"
)

// taskShowArtifact is one artifact of a task as task show prints it: its link, never an inline artifact's content (#285).
type taskShowArtifact struct {
	Name        string `json:"name"`
	URI         string `json:"uri,omitempty"`
	MediaType   string `json:"media_type,omitempty"`
	Digest      string `json:"digest,omitempty"`
	InlineBytes int    `json:"inline_bytes,omitempty"`
	Landed      bool   `json:"landed,omitempty"`
}

// taskShow is task show's view of a task: what a person needs to read a task's result (#285).
type taskShow struct {
	ID          int64  `json:"id"`
	Title       string `json:"title"`
	Status      string `json:"status"`
	Priority    string `json:"priority,omitempty"`
	AssignedTo  string `json:"assigned_to,omitempty"`
	CreatedBy   string `json:"created_by,omitempty"`
	CompletedBy string `json:"completed_by,omitempty"`
	Body        string `json:"body,omitempty"`
	Outcome     string `json:"outcome,omitempty"`
	Message     string `json:"message,omitempty"`
	// WaitingOn: what the owner waits on and why (task wait-on, #21697).
	WaitingOn string `json:"waiting_on,omitempty"`
	// TargetRelease and ShippedIn: the release it is planned for and the first release tag that holds it (#25154).
	TargetRelease string `json:"target_release,omitempty"`
	// TargetReleaseFrom: "own" or "goal" (the goal GoalID); how the planned release was set.
	TargetReleaseFrom string `json:"target_release_from,omitempty"`
	GoalID            int64  `json:"goal_id,omitempty"`
	ShippedIn         string `json:"shipped_in,omitempty"`
	ReleaseState      string `json:"release_state,omitempty"`
	// FollowUpOf is the task this one was made from (task add --follow-up), and FollowUps the tasks made from it (#7791).
	FollowUpOf int64              `json:"follow_up_of,omitempty"`
	FollowUps  []taskShowFollowUp `json:"follow_ups,omitempty"`
	Artifacts  []taskShowArtifact `json:"artifacts"`
}

// taskShowFollowUp is one follow-up of a task as task show lists it.
type taskShowFollowUp struct {
	ID         int64  `json:"id"`
	Title      string `json:"title"`
	Status     string `json:"status"`
	AssignedTo string `json:"assigned_to,omitempty"`
}

// cmdTaskShow is `coral-board task show <id> [--json]`: a task's title, status, assignee, body, outcome, result message and its
// artifacts' links, from the same read as task detail (GET /tasks/<id>), so it shows a worker nothing task detail doesn't.
// Server text is printed without terminal controls.
func cmdTaskShow(st *boardState, args []string) {
	wantJSON := clihelp.HasFlag(args, "--json")
	args = clihelp.WithoutFlag(args, "--json")
	if len(args) != 1 {
		fmt.Fprintln(os.Stderr, "usage: coral-board task show <id> [--json]")
		os.Exit(clierr.ExitUsage)
	}
	id, err := strconv.ParseInt(args[0], 10, 64)
	if err != nil || id <= 0 {
		fmt.Fprintln(os.Stderr, "task show needs a task id, a whole number from 1 up")
		os.Exit(clierr.ExitUsage)
	}
	data, status, err := apiCallRaw("GET", fmt.Sprintf("/%s/tasks/%d", url.PathEscape(st.Project), id), nil)
	if err != nil || status != 200 {
		fmt.Fprintln(os.Stderr, "Unable to read task: "+clierr.Describe(err, status, data))
		clierr.Exit1()
	}
	t, err := parseTaskShow(data)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Unable to read task: "+err.Error())
		clierr.Exit1()
	}
	if wantJSON {
		out, _ := json.MarshalIndent(t, "", "  ")
		fmt.Println(string(out))
		return
	}
	printTaskShow(os.Stdout, t)
}

// parseTaskShow reads the server's task (GET /tasks/<id>) into task show's view, its text without terminal controls.
func parseTaskShow(data []byte) (taskShow, error) {
	var raw struct {
		ID                int64   `json:"id"`
		Title             string  `json:"title"`
		Status            string  `json:"status"`
		Priority          string  `json:"priority"`
		AssignedTo        *string `json:"assigned_to"`
		CreatedBy         string  `json:"created_by"`
		CompletedBy       *string `json:"completed_by"`
		Body              *string `json:"body"`
		CompletionMessage *string `json:"completion_message"`
		TargetRelease     string  `json:"target_release"`
		TargetReleaseFrom string  `json:"target_release_from"`
		GoalID            *int64  `json:"goal_id"`
		ShippedIn         string  `json:"shipped_in"`
		ReleaseState      string  `json:"release_state"`
		FollowUps         []struct {
			ID         int64   `json:"id"`
			Title      string  `json:"title"`
			Status     string  `json:"status"`
			AssignedTo *string `json:"assigned_to"`
		} `json:"follow_ups"`
		Workflow struct {
			WaitingOn *struct {
				Member    string `json:"member"`
				Condition string `json:"condition"`
				Reason    string `json:"reason"`
				SetAt     string `json:"set_at"`
			} `json:"waiting_on"`
			ParentTaskID int64  `json:"parent_task_id"`
			Outcome      string `json:"outcome"`
			Artifacts    []struct {
				Name      string `json:"name"`
				URI       string `json:"uri"`
				Content   string `json:"content"`
				MediaType string `json:"media_type"`
				Digest    string `json:"digest"`
				Landed    bool   `json:"landed"`
			} `json:"artifacts"`
		} `json:"workflow"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return taskShow{}, err
	}
	val := func(p *string) string {
		if p == nil {
			return ""
		}
		return clitext.Clean(*p)
	}
	t := taskShow{ID: raw.ID, Title: clitext.CleanName(raw.Title), Status: clitext.CleanName(raw.Status), Priority: clitext.CleanName(raw.Priority),
		AssignedTo: clitext.CleanName(val(raw.AssignedTo)), CreatedBy: clitext.CleanName(raw.CreatedBy), CompletedBy: clitext.CleanName(val(raw.CompletedBy)),
		Body: val(raw.Body), Outcome: clitext.CleanName(raw.Workflow.Outcome), Message: val(raw.CompletionMessage), Artifacts: []taskShowArtifact{}}
	t.FollowUpOf = raw.Workflow.ParentTaskID
	t.TargetRelease, t.ShippedIn, t.ReleaseState = clitext.CleanName(raw.TargetRelease), clitext.CleanName(raw.ShippedIn), clitext.CleanName(raw.ReleaseState)
	t.TargetReleaseFrom = clitext.CleanName(raw.TargetReleaseFrom)
	if raw.GoalID != nil {
		t.GoalID = *raw.GoalID
	}
	if w := raw.Workflow.WaitingOn; w != nil {
		target := w.Member
		if target == "" {
			target = w.Condition
		}
		t.WaitingOn = clitext.CleanName(target) + " since " + clitext.CleanName(w.SetAt) + ": " + clitext.Clean(w.Reason)
	}
	for _, f := range raw.FollowUps {
		t.FollowUps = append(t.FollowUps, taskShowFollowUp{ID: f.ID, Title: clitext.CleanName(f.Title), Status: clitext.CleanName(f.Status), AssignedTo: clitext.CleanName(val(f.AssignedTo))})
	}
	for _, a := range raw.Workflow.Artifacts {
		t.Artifacts = append(t.Artifacts, taskShowArtifact{Name: clitext.CleanName(a.Name), URI: clitext.CleanName(a.URI), MediaType: clitext.CleanName(a.MediaType),
			Digest: clitext.CleanName(a.Digest), InlineBytes: len(a.Content), Landed: a.Landed})
	}
	return t, nil
}

// printTaskShow writes the task for a person.
func printTaskShow(w io.Writer, t taskShow) {
	fmt.Fprintf(w, "Task #%d: %s\n", t.ID, t.Title)
	line := "Status: " + t.Status
	if t.Outcome != "" {
		line += " (" + t.Outcome + ")"
	}
	if t.Priority != "" {
		line += "  Priority: " + t.Priority
	}
	fmt.Fprintln(w, line)
	var who []string
	for _, p := range [][2]string{{"Assigned to", t.AssignedTo}, {"Created by", t.CreatedBy}, {"Completed by", t.CompletedBy}} {
		if p[1] != "" {
			who = append(who, p[0]+": "+p[1])
		}
	}
	if len(who) > 0 {
		fmt.Fprintln(w, strings.Join(who, "  "))
	}
	if words := releaseWords(t.TargetRelease, t.ShippedIn, t.ReleaseState); words != "" {
		fmt.Fprintln(w, "Release: "+words+releaseSource(t.TargetRelease, t.TargetReleaseFrom, t.GoalID))
	}
	if t.WaitingOn != "" {
		fmt.Fprintln(w, "Waiting on: "+t.WaitingOn)
	}
	if t.FollowUpOf > 0 {
		fmt.Fprintf(w, "Follow-up of task #%d\n", t.FollowUpOf)
	}
	if t.Body != "" {
		fmt.Fprintln(w, "\n"+t.Body)
	}
	if len(t.FollowUps) > 0 {
		open := 0
		for _, f := range t.FollowUps {
			if f.Status != "completed" && f.Status != "skipped" && f.Status != "cancelled" {
				open++
			}
		}
		fmt.Fprintf(w, "\nFollow-ups (%d, %d open):\n", len(t.FollowUps), open)
		for _, f := range t.FollowUps {
			who := ""
			if f.AssignedTo != "" {
				who = "  (" + f.AssignedTo + ")"
			}
			fmt.Fprintf(w, "  #%d  [%s]  %s%s\n", f.ID, f.Status, f.Title, who)
		}
	}
	if t.Message != "" {
		fmt.Fprintln(w, "\nResult: "+t.Message)
	}
	if len(t.Artifacts) == 0 {
		fmt.Fprintln(w, "\nArtifacts: none")
		return
	}
	fmt.Fprintf(w, "\nArtifacts (%d):\n", len(t.Artifacts))
	for _, a := range t.Artifacts {
		where := a.URI
		if where == "" && a.InlineBytes > 0 {
			where = fmt.Sprintf("(inline, %d bytes; task detail %d shows it)", a.InlineBytes, t.ID)
		}
		extra := ""
		if a.MediaType != "" {
			extra += " " + a.MediaType
		}
		if a.Landed {
			extra += " landed"
		}
		if extra != "" {
			extra = "  [" + strings.TrimSpace(extra) + "]"
		}
		fmt.Fprintf(w, "  %s  %s%s\n", a.Name, where, extra)
	}
}
