package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
	"github.com/subgentic/coral/internal/clitext"
)

func cmdTaskAdd(st *boardState, args []string) {
	// Reorder args: pull the title (first non-flag arg) out so flags can appear after it.
	// Go's flag package stops at the first non-flag arg, so we move flags before the title.
	var reordered, extra []string
	var title string
	for i := 0; i < len(args); i++ {
		if strings.HasPrefix(args[i], "-") {
			reordered = append(reordered, args[i])
			if switchName := strings.TrimLeft(args[i], "-"); switchName == "self" || switchName == "later" || switchName == "force" {
				continue // a switch: the word after it is the title, not its value
			}
			if i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				reordered = append(reordered, args[i+1])
				i++ // skip flag value
			}
		} else if title == "" {
			title = args[i]
		} else {
			extra = append(extra, args[i]) // a second title word, or a second value given to an option: refused below, never dropped
		}
	}

	fs := flag.NewFlagSet("task-add", flag.ContinueOnError)
	priority := fs.String("priority", "medium", "Task priority (critical, high, medium, low)")
	taskBody := fs.String("body", "", "Detailed description/instructions")
	assignee := fs.String("assignee", "", "Assign task to a specific agent")
	var blockedBy listFlag
	fs.Var(&blockedBy, "blocked-by", "Tasks it waits on (can be repeated): 2,3 or \"2 3\" or \"#2 #3\", or JSON: [1] or [{\"task_id\":1,\"condition\":\"success\",\"required_artifacts\":[\"build\"]}]")
	outputs := fs.String("outputs", "", "Comma-separated required output artifact names")
	workflow := fs.String("workflow", "", "Workflow name (e.g. Build -> Test -> Release)")
	stage := fs.String("stage", "", "Stage name")
	instructions := fs.String("workflow-instructions", "", "Additional instructions appended to Coral's default task workflow")
	reviewers := fs.String("reviewers", "", "Who reviews it, comma separated (\"Security Reviewer,QA Engineer\"): Coral delegates the review to them when the task is submitted (used when the orchestrator or the Operator adds the task)")
	notify := fs.String("notify", "", "Members told when the task completes or is approved, comma separated (\"DevOps,QA Engineer\"): they get the same notice with the head SHA, not only its creator")
	completionGates := fs.String("completion-gates", "", "JSON completion gates (experimental and disabled by default)")
	remindAt := fs.String("remind-at", "", "A one-time reminder to the assignee (or the orchestrator) at that time: \"2026-10-19 21:58\", 21:58, 2026-10-19, 30m, 2h or 3d")
	targetRelease := fs.String("target-release", "", "Plan the task for a release: v2.1.33, or next for the release whose batch is open (Operator or orchestrator)")
	parent := fs.Int64("parent", 0, "Parent task ID")
	retryOf := fs.Int64("retry-of", 0, "Finished task ID this new task retries")
	goal := fs.Int64("goal", 0, "The goal of this board the task serves")
	goalProposal := fs.Int64("goal-proposal", 0, "The number of a goal proposal still waiting for the Operator's approval: this task waits with it")
	followUp := fs.Int64("follow-up", 0, "Make this a follow-up of that task: it takes the task's goal, reviewers and assignee unless you give your own")
	force := fs.Bool("force", false, "Assign even though the agent already has more waiting tasks than the team's limit (the refusal names the less loaded agents); who forced it is recorded on the board")
	self := fs.Bool("self", false, "Make the task for yourself: it is assigned to you and needs --goal; a repeat of an open title returns that task, and at most 5 can be open (#11247)")
	later := fs.Bool("later", false, "Backlog: assign it for later, no wake and no nudge, the health check ignores it, until the assignee claims it by number (task claim N) or the orchestrator promotes it (task unpark N)")
	goalFrom := fs.Int64("goal-from", 0, "Accept this goal request another team sent: the task is made already linked to its goal (write your own title and body; the request text is not copied)")
	clihelp.ParseFlags(fs, reordered, func() string { return commandUsage(os.Args[1], os.Args[2:]) })
	goalGiven := false
	fs.Visit(func(f *flag.Flag) { goalGiven = goalGiven || f.Name == "goal" })
	*taskBody = flagText(*taskBody, "task body")

	if title == "" {
		fmt.Fprintln(os.Stderr, `Usage: coral-board task add "title" [--body "details"] [--priority P] [--assignee "Agent Name"] [--reviewers "A,B"]`)
		clierr.Exit1()
	}
	// Every value is checked here, before the first request: a bad one creates nothing (CLI sprint item d: a task was made and then its --blocked-by refused).
	extra = append(extra, fs.Args()...) // a word the option parser left over
	if len(extra) > 0 {
		fmt.Fprintf(os.Stderr, "Error: task add takes one title; %q is one word too many. Quote a title of several words, and give an option one value (--blocked-by \"2 3\"). Nothing was created.\n", extra[0])
		os.Exit(2)
	}
	if goalGiven && *goal <= 0 { // --goal 0 is a goal that does not exist, as the API says (#7239), not "no goal"
		fmt.Fprintf(os.Stderr, "--goal needs a goal ID, a whole number of 1 or more (got %d)\n", *goal)
		clierr.Exit1()
	}
	var remindAtUTC string
	if *remindAt != "" {
		at, err := parseWhen(*remindAt, time.Now())
		if err != nil {
			fmt.Fprintln(os.Stderr, "--remind-at:", err)
			clierr.Exit1()
		}
		remindAtUTC = at.UTC().Format(time.RFC3339)
	}
	var parsed []any
	for _, v := range blockedBy {
		if v == "" {
			continue
		}
		d, err := clihelp.ParseBlockedBy(v)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v. Nothing was created.\n", err)
			os.Exit(2)
		}
		parsed = append(parsed, d)
	}
	deps := mergeBlockedBy(parsed)
	var gates any
	if *completionGates != "" {
		if err := json.Unmarshal([]byte(*completionGates), &gates); err != nil {
			fmt.Fprintln(os.Stderr, "Invalid --completion-gates JSON:", err)
			clierr.Exit1()
		}
	}
	subscriberID := resolveSubscriberID()
	if *followUp > 0 {
		fu := resolveFollowUp(st, *followUp, *parent, *retryOf, *goalFrom)
		*parent = *followUp
		if !goalGiven && fu.goal > 0 {
			*goal = fu.goal
		}
		if *reviewers == "" {
			*reviewers = fu.reviewers
		}
		if *assignee == "" {
			*assignee = fu.assignee
		}
	}

	if *self {
		// A task for yourself alone (#11247): an agent opens its own work, with a goal, without an orchestrator. It can never name another assignee.
		if *assignee != "" && !strings.EqualFold(strings.TrimSpace(*assignee), subscriberID) {
			fmt.Fprintln(os.Stderr, "--self makes a task for you alone: leave out --assignee (or ask the orchestrator for a task for someone else)")
			clierr.Exit1()
		}
		if !goalGiven || *goal <= 0 {
			fmt.Fprintln(os.Stderr, "--self needs --goal N: say which goal of this board the task serves (coral-board goal list)")
			clierr.Exit1()
		}
		if *goalFrom > 0 {
			fmt.Fprintln(os.Stderr, "--self cannot be used with --goal-from")
			clierr.Exit1()
		}
		*assignee = ""
	}
	reqBody := map[string]any{
		"title":         title,
		"priority":      *priority,
		"subscriber_id": subscriberID,
	}
	if *self {
		reqBody["self"] = true
	}
	if *taskBody != "" {
		reqBody["body"] = *taskBody
	}
	if *assignee != "" {
		reqBody["assigned_to"] = *assignee
	}
	if *later {
		reqBody["later"] = true
	}
	if *force {
		reqBody["force"] = true
	}
	if *goalFrom > 0 {
		cmdTaskAddFromRequest(st, *goalFrom, title, *taskBody, *priority, *assignee, subscriberID, goalGiven || deps != nil || *workflow != "" || *outputs != "" || *reviewers != "" || *remindAt != "" || *targetRelease != "" || *parent != 0 || *retryOf != 0 || *completionGates != "" || *stage != "" || *instructions != "")
		return
	}
	if *goal > 0 {
		reqBody["goal_id"] = *goal
	}
	if remindAtUTC != "" {
		reqBody["remind_at"] = remindAtUTC
	}
	if *targetRelease != "" {
		reqBody["target_release"] = *targetRelease
	}
	if deps != nil {
		reqBody["blocked_by"] = deps
	}
	var required []string
	for _, name := range strings.Split(*outputs, ",") {
		if name = strings.TrimSpace(name); name != "" {
			required = append(required, name)
		}
	}
	workflowBody := map[string]any{"name": *workflow, "stage": *stage, "instructions": *instructions, "required_outputs": required, "parent_task_id": *parent, "retry_of": *retryOf}
	if gates != nil {
		workflowBody["completion_gates"] = gates
	}
	if *reviewers != "" {
		var names []string
		for _, r := range strings.Split(*reviewers, ",") {
			if r = strings.TrimSpace(r); r != "" {
				names = append(names, r)
			}
		}
		workflowBody["reviewers"] = names
	}
	if *notify != "" {
		var names []string
		for _, n := range strings.Split(*notify, ",") {
			if n = strings.TrimSpace(n); n != "" {
				names = append(names, n)
			}
		}
		workflowBody["notify"] = names
	}
	if *goalProposal > 0 {
		reqBody["goal_proposal_id"] = *goalProposal
	}
	reqBody["workflow"] = workflowBody

	data, status, err := apiCallRaw("POST", "/"+url.PathEscape(st.Project)+"/tasks", reqBody)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status == http.StatusAccepted { // this team's tasks need the Operator's approval (#11389): the task is a proposal, nothing was created yet
		var held map[string]any
		_ = json.Unmarshal(data, &held)
		msg, _ := held["message"].(string)
		fmt.Printf("Task proposed: %s\n", strings.TrimSpace(msg))
		return
	}
	if status != http.StatusCreated && status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error creating task: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}

	var task map[string]any
	json.Unmarshal(data, &task)
	id := task["id"]
	if existing, _ := task["existing"].(bool); *self && existing { // a repeat of an open title of yours: the existing task, nothing new
		fmt.Printf("Task #%.0f: %s is already open and yours: nothing was created.\n", id, title)
		return
	}
	fmt.Printf("Created Task #%.0f: %s\n", id, title)
	if note, _ := task["warning"].(string); note != "" { // the assignee will not read it now (#17657): said at once, as a post to it is
		fmt.Printf("  Note: %s\n", clitext.Clean(note))
	}
	if reopened, _ := task["goal_reopened"].(bool); reopened {
		fmt.Printf("  Reopened goal #%.0f: the new task adds work to it.\n", task["goal_id"])
	}
	if *followUp > 0 {
		fmt.Printf("  A follow-up of task #%d (it is listed there).\n", *followUp)
	}
	if _, linked := task["goal_id"]; !goalGiven && !(linked && task["goal_id"] != nil) {
		if line := goalHintLine(st.Project, id); line != "" {
			fmt.Println(line)
		}
	}
}

// cmdTaskAddFromRequest is task add --goal-from <request>: it accepts a goal request another team sent this board, in one step (#7361). The title and body are the caller's own words; the request's
// text is never copied into the task. A request's task has no goal of this board's and takes none of the options that set one up (a goal, dependencies, a workflow, a reminder).
func cmdTaskAddFromRequest(st *boardState, request int64, title, body, priority, assignee, subscriberID string, other bool) {
	if other {
		fmt.Fprintln(os.Stderr, "--goal-from takes only a title, --body, --priority and --assignee: the task is made for the other team's goal and has no goal, dependencies, workflow or reminder of its own here")
		clierr.Exit1()
	}
	reqBody := map[string]any{"subscriber_id": subscriberID, "title": title, "priority": priority}
	if body != "" {
		reqBody["body"] = body
	}
	if assignee != "" {
		reqBody["assigned_to"] = assignee
	}
	data, status, err := apiCallRaw("POST", "/"+url.PathEscape(st.Project)+"/goal-requests/"+strconv.FormatInt(request, 10)+"/accept", reqBody)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusCreated && status != http.StatusOK { // as task add: the answer is the created task
		fmt.Fprintf(os.Stderr, "Error accepting goal request #%d: %s\n", request, clierr.Describe(nil, status, data))
		clierr.Exit1()
	}
	var out struct {
		Task map[string]any `json:"task"`
	}
	_ = json.Unmarshal(data, &out)
	fmt.Printf("Created Task #%.0f: %s (for goal request #%d; the asking team is told it was accepted)\n", out.Task["id"], title, request)
}

// followUpInherits is what a follow-up takes from the task it follows when the caller gave none of its own.
type followUpInherits struct {
	goal      int64
	reviewers string // comma separated
	assignee  string
}

// resolveFollowUp reads the task a follow-up is made from (#7791): its goal, its reviewers (as named when it was made) and who did its work, else who has it. It refuses a task that is not on this
// board and options that name another kind of link.
func resolveFollowUp(st *boardState, id, parent, retryOf, goalFrom int64) followUpInherits {
	if parent != 0 || retryOf != 0 || goalFrom != 0 {
		fmt.Fprintln(os.Stderr, "--follow-up can't be combined with --parent, --retry-of or --goal-from: it is the task's own link to the task it follows")
		clierr.Exit1()
	}
	data, status, err := apiCallRaw("GET", fmt.Sprintf("/%s/tasks/%d", url.PathEscape(st.Project), id), nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status == http.StatusNotFound {
		fmt.Fprintf(os.Stderr, "--follow-up: task #%d is not on this board\n", id)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "--follow-up: unable to read task #%d: %s\n", id, clierr.Describe(nil, status, data))
		clierr.Exit1()
	}
	var parentTask struct {
		GoalID     *int64  `json:"goal_id"`
		AssignedTo *string `json:"assigned_to"`
		WorkedBy   string  `json:"worked_by"`
		Workflow   struct {
			Reviewers []string `json:"reviewers"`
		} `json:"workflow"`
	}
	if err := json.Unmarshal(data, &parentTask); err != nil {
		fmt.Fprintln(os.Stderr, "--follow-up: unable to read task:", err)
		clierr.Exit1()
	}
	var out followUpInherits
	if parentTask.GoalID != nil && *parentTask.GoalID > 0 {
		out.goal = *parentTask.GoalID
	}
	out.reviewers = strings.Join(parentTask.Workflow.Reviewers, ",")
	if parentTask.WorkedBy != "" {
		out.assignee = parentTask.WorkedBy
	} else if parentTask.AssignedTo != nil {
		out.assignee = *parentTask.AssignedTo
	}
	return out
}

// mergeBlockedBy joins the values of a repeated --blocked-by, in the order given, each task once. One value is sent as it was parsed. A JSON object
// (it can name a condition) takes the place of a bare number for the same task; two different objects are both sent, for the server to judge.
func mergeBlockedBy(values []any) any {
	switch len(values) {
	case 0:
		return nil
	case 1:
		return values[0]
	}
	var out []any
	add := func(item any) {
		id, isObject := blockedByTask(item)
		for i, have := range out {
			haveID, haveObject := blockedByTask(have)
			switch {
			case reflect.DeepEqual(have, item), id != 0 && id == haveID && !isObject:
				return
			case id != 0 && id == haveID && !haveObject:
				out[i] = item
				return
			}
		}
		out = append(out, item)
	}
	for _, v := range values {
		switch list := v.(type) {
		case []int64:
			for _, n := range list {
				add(float64(n)) // as JSON reads a number, so 2 and [2] are the same task
			}
		case []any:
			for _, item := range list {
				add(item)
			}
		}
	}
	if out == nil {
		return []any{}
	}
	return out
}

// blockedByTask is the task of this board a dependency names (0 when it names none, or names a board: that is only ever an exact duplicate of itself)
// and whether it is written as an object.
func blockedByTask(item any) (float64, bool) {
	if object, ok := item.(map[string]any); ok {
		if _, otherBoard := object["board_id"]; otherBoard {
			return 0, true
		}
		id, _ := object["task_id"].(float64)
		return id, true
	}
	id, _ := item.(float64)
	return id, false
}
