package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
	"github.com/subgentic/coral/internal/clitext"
)

func cmdTask() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, `Usage: coral-board task <subcommand> [args]

Subcommands:
  add "title" [--body "details"] [--priority P] [--goal ID] [--target-release vX.Y.Z|next]
  list [--json] [--all] [--goal ID] [--release vX.Y.Z]
  target-release <id> <vX.Y.Z|next|none>   (Operator or orchestrator: plan a task for a release)
  claim
  submit-review <id> [--reason "review pending"] [--no-tests "why"] [--revision N] [--candidate-revision REVISION] [--head SHA | --branch NAME] [--message "note"|- | --message-file FILE] [--outcome success|failed] [--artifacts manifest.json] [--areas ui,go] [--reviewers 1|2]
  release-review <id> --reason "slot released pending review" (orchestrator only)
  review <id> --to "Security Reviewer,QA Engineer"   (orchestrator: delegate a task in review)
  approve <id> [--round N] [--note "..."] / reject <id> [--round N] --note "why"   (a delegated reviewer)
  attach <id> --artifacts manifest.json / send-back <id> --note "why" / mark-landed <id> --digest D [--commit SHA[:subject]]   (the merge queue)
  complete <id> [--message "note"|- | --message-file FILE]`)
		clierr.Exit1()
	}

	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board. Run: coral-board join <project> --as <role>")
		clierr.Exit1()
	}

	sub := os.Args[2]
	taskArgs := os.Args[3:]

	switch sub {
	case "edit":
		cmdTaskEdit(st, taskArgs)
	case "history":
		cmdTaskHistory(st, taskArgs)
	case "add":
		cmdTaskAdd(st, taskArgs)
	case "list":
		asJSON, goal := taskListArgs(taskArgs)
		if rel := taskListRelease(taskArgs); rel != "" {
			printTaskList(fetchReleaseTasks(st, rel), asJSON)
			break
		}
		if goal == 0 && !clihelp.HasFlag(taskArgs, "--all") {
			cmdTaskListRecent(st, asJSON)
			break
		}
		cmdTaskListGoal(st, asJSON, goal)
	case "goal":
		cmdTaskGoal(st, taskArgs)
	case "target-release":
		cmdTaskTargetRelease(st, taskArgs)
	case "waive":
		cmdTaskWaive(st, taskArgs)
	case "claim":
		cmdTaskClaim(st, taskArgs...)
	case "current":
		cmdTaskCurrent(st, clihelp.HasFlag(taskArgs, "--json"), clihelp.HasFlag(taskArgs, "--rules"))
	case "detail", "view": // view: a word agents reach for (CLI sprint item f); task show is a person's view of the task (#285)
		wantJSON := clihelp.HasFlag(taskArgs, "--json")
		withRules := clihelp.HasFlag(taskArgs, "--rules")
		taskArgs = clihelp.WithoutFlag(clihelp.WithoutFlag(taskArgs, "--json"), "--rules")
		if len(taskArgs) == 0 {
			cmdTaskCurrent(st, wantJSON, withRules)
			return
		}
		id, err := strconv.ParseInt(taskArgs[0], 10, 64)
		if err != nil || id <= 0 {
			fmt.Fprintln(os.Stderr, "task detail requires a positive task ID")
			clierr.Exit1()
		}
		path := fmt.Sprintf("/%s/tasks/%d", url.PathEscape(st.Project), id)
		if len(taskArgs) > 1 {
			if len(taskArgs) != 3 || taskArgs[1] != "--version" {
				fmt.Fprintln(os.Stderr, "Usage: task detail N [--version K]")
				exitFn(2)
				return
			}
			v, err := strconv.Atoi(taskArgs[2])
			if err != nil || v < 1 {
				fmt.Fprintln(os.Stderr, "version must be positive")
				exitFn(2)
				return
			}
			path += fmt.Sprintf("?version=%d", v)
		}
		data, status, err := apiCallRaw("GET", path, nil)
		if err != nil || status != http.StatusOK {
			fmt.Fprintln(os.Stderr, "Unable to read task: "+clierr.Describe(err, status, data))
			clierr.Exit1()
		}
		var task map[string]any
		if err := json.Unmarshal(data, &task); err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
		if _, ok := task["id"]; !ok {
			task["id"] = float64(id)
		} // a historical snapshot still records the version this caller read
		noteSeenRound(st.Project, task)
		if !wantJSON {
			printTaskRead(task, withRules)
			return
		}
		pretty, _ := json.MarshalIndent(task, "", "  ")
		fmt.Println(string(pretty))
	case "show":
		cmdTaskShow(st, taskArgs)
	case "unlanded":
		cmdTaskUnlanded(st, taskArgs)
	case "submit-review", "release-review":
		cmdTaskReview(st, taskArgs, sub)
	case "review", "approve", "reject":
		cmdTaskReviewFlow(st, taskArgs, sub)
	case "attach", "send-back", "mark-landed":
		cmdTaskQueueVerb(st, taskArgs, sub)
	case "complete":
		cmdTaskComplete(st, taskArgs)
	case "cancel":
		cmdTaskCancel(st, taskArgs)
	case "reassign":
		cmdTaskReassign(st, taskArgs)
	case "unblock":
		cmdTaskUnblock(st, taskArgs)
	case "amend":
		cmdTaskAmend(st, taskArgs)
	case "release":
		cmdTaskRelease(st, taskArgs)
	case "wait-on":
		cmdTaskWaitOn(st, taskArgs)
	case "park", "unpark":
		cmdTaskPark(st, taskArgs, sub == "unpark")
	case "--help", "-h", "help":
		fmt.Println(taskUsageText)
		os.Exit(0)
	default:
		fmt.Fprintf(os.Stderr, "Unknown task subcommand: %s\n", sub)
		os.Exit(2) // usage
	}
}

const taskUsageText = `Usage: coral-board task <subcommand> [args]

Subcommands:
  add "title" [--body "details"] [--priority P] [--assignee "Agent Name"] [--force] [--remind-at TIME] [--start-after TIME] [--handoff-by TIME] [--goal ID] [--follow-up ID] [--target-release vX.Y.Z|next]
  add "title" --pool NAME         Give the task to a pool (coral-board pool list): a free member of it takes it, longest idle first; with none free it waits quietly. Not together with --assignee. Without --assignee it waits in the Team pool
  add "title" --assignee "Agent Name" --later   Backlog: assigned for later. No wake, no nudge, the health check ignores it; the assignee claims it by number (task claim N), or the orchestrator promotes it (task unpark N). Unassigning (reassign with no --to) wakes nobody
  add "title" --self --goal ID     A task for yourself, any agent may: assigned to you, needs a goal; a repeat of an open title returns that task, at most 5 open
                                   --goal ID: required on boards with require-a-goal on. --target-release vX.Y.Z|next: plan for a release (Operator or orchestrator)
                                   --follow-up ID: follow-up work from task ID (including a completed task): takes its goal, reviewers and assignee unless you give your own,
                                   and ID lists it (task show ID, task detail ID, the goal page's "N follow-ups open")
  list [--json] [--all] [--goal ID] [--release vX.Y.Z]  The open tasks and the 20 newest done ones; --all every task, --goal one goal's, --release the tasks planned for or shipped in a release; --json prints them as a JSON array
  target-release <task-id> <vX.Y.Z|next|none>  Plan a task for a release (Operator or orchestrator); next = the release whose batch is open, resolved when the task is approved; shipped-in is read from git, never typed
  goal <task-id> <goal-id|none>    Put a task on a goal of this board, move it, or take it off (coral-board goal ... manages the goals)
  claim [id]                       Claim a specific task or the next available one
  current [--rules] [--json]         Show your current task; --rules includes team instructions
  edit <id> --title TEXT [--priority P]  Edit text as a new version (Operator or active orchestrator only)
  edit <id> --restore-version K     Restore old text as a new version; --base-version K refuses a concurrent edit
  history <id>                     Immutable text versions, editors, times and field diffs
  detail <id> [--version K] [--rules] [--json]   Read task inputs/results; --rules includes team instructions
  view <id> [--version K] [--rules] [--json]     The same as task detail
  show <id> [--json]               A task for a person: title, status, assignee, body, outcome, result message and its
                                   artifacts' coral:// links (--json: those fields as one JSON object)
  unlanded [--ref main] [--since 7d] [--repo DIR] [--json]
                                   Tasks approved in the window whose head commit (the 'Head <sha>' in the submit text) is not on the ref, or that name none; read-only, git runs in this folder
  submit-review <id> [--reason "review pending"] [--no-tests "why"] [--revision N] [--message "note"|- | --message-file FILE] [--outcome success|failed] [--artifacts manifest.json] [--areas ui,go] [--reviewers 1|2]
                                   Hands the task to the team's orchestrator (frees your slot); with no orchestrator, completes it. Put your SHA, summary and test evidence in --message / --message-file instead of posting a duplicate board post
  review <id> --to "Security Reviewer,QA Engineer" [--replace]  The orchestrator delegates a task in review: one review task each; a name given later is added to the open round (--replace: the names are the whole round)
  approve <id> [--task-version K] [--round N] [--revision N] [--note "..."]  A reviewer approves, any time the task is in review; the last approval completes it
  reject <id> [--round N] --note "why"     A reviewer rejects: back to its author; the reviewers stay on it and review the resubmission
  attach <id> --artifacts manifest.json    Add patch rows to a task in review (a next revision, a reviewer's fix); a reviewer who had approved reviews the new bytes again
  send-back <id> --note "why"              The orchestrator returns an approved, completed task to its author (a fix after approval, a patch that would not apply)
  mark-landed <id> --digest D [--digest D2] [--commit SHA[:subject]]  The orchestrator (or the Operator) records that the approved patches with these digests landed, and the commits that landed them; a digest its round did not approve is refused
  release-review <id> --reason "slot released pending review" (orchestrator only; for a candidate submitted before v1.4.56)
  complete <id> [--revision N] [--message "note"|- | --message-file FILE] [--outcome success|failed] [--candidate-revision REVISION] [--output "<name>=commit:<sha or branch>|file:<path>|text:<words>"]... [--artifacts manifest.json]
  cancel <id> --message "reason"
  reassign <id> --pool NAME        Move it to a pool: a free member of it takes it (not together with --to)
  reassign <id> --to "Agent Name" --later   Move it to that agent's backlog (as add --later)
  reassign <id> [--to "Agent Name"] [--force]   An agent that already has the team's limit of waiting tasks (3 by default) is refused, with the less loaded agents named; --force assigns anyway and is recorded
                                   A review task moves to another reviewer the same way: the round follows, the old reviewer is told, the others' verdicts stay
  unblock <id> (--blocker ID | --all) Remove one or all prerequisites (orchestrator only)
  release <id> [--keep]            Put work that is not for now back in the queue (unassigned; --keep leaves it yours): use it, not park
  park <id> --reason "why" [--until DATE] [--ask MESSAGE_ID] [--force]  Set a task aside for a wait OUTSIDE the team (the Operator, another team):
                                   no reminders, nudges or check items for it until it is unparked or DATE passes
                                   (orchestrator or Operator only). At most the team's limit (3 by default) parked per agent, --force parks past it; a reviewer wait is submit-review;
                                   a wait on the Operator needs the Inbox question: post it with --ask "@Operator ..." and pass its id
  unpark <id>                      Bring a parked task back
  wait-on <id> (--member NAME | --condition TEXT) --reason TEXT | --clear   Say your task waits on a member or a condition (the owner): no no-activity nudges for it, and that member's health line says
                                   how long you have waited; it clears when they post on it (post --task N) or with --clear. A wait on another task is --blocked-by
  amend <id> --revision N --reason "..." [--body "..." | --body-file FILE --workflow-instructions "..." --after-review continue|done --completion-gates JSON (experimental, disabled by default; "[]" clears)]

Workflow options for add:
  --workflow "name" --stage "Build" --outputs "build,test_report"  (can be repeated; duplicates dropped, bad values refused before sending)
  --blocked-by 2,3   (can be repeated; duplicates dropped; or "2 3", "#2 #3", or JSON: '[{"task_id":1,"condition":"success","required_artifacts":["build"]}]')
  --reviewers "Security Reviewer,QA Engineer"  (can be repeated; duplicates dropped, bad values refused before sending)
  --workflow-instructions "project-specific guidance" --parent <id> --retry-of <id>
  --notify "DevOps,QA Engineer"   (can be repeated; they are told when it completes or is approved, with the head SHA)
  --after-review continue   (when every reviewer approves, the task goes back to its owner in progress, approval recorded, for steps
                            planned after review such as a push; the owner then completes it. Once only. done, the default, completes it)
  --completion-gates '[{"type":"report","artifact":"report"}]'  (EXPERIMENTAL, disabled by default: the server rejects new gate declarations unless it enables the feature; existing gates are inactive)
Conditions: success (default), failure, termination. Completed results are immutable.`

func cmdTaskList(st *boardState, asJSON bool) { cmdTaskListGoal(st, asJSON, 0) }

// taskListArgs reads task list's options: --json and --goal ID (a whole number, 1 or more).
func taskListArgs(args []string) (asJSON bool, goal int64) {
	asJSON = clihelp.HasFlag(args, "--json")
	for i, a := range args {
		name, value, inline := strings.Cut(a, "=")
		if name != "--goal" {
			continue
		}
		if !inline && i+1 < len(args) {
			value = args[i+1]
		}
		n, err := strconv.ParseInt(value, 10, 64)
		if err != nil || n <= 0 {
			fmt.Fprintf(os.Stderr, "--goal needs a goal ID, a whole number (got %q)\n", value)
			clierr.Exit1()
		}
		goal = n
	}
	return asJSON, goal
}

// taskListDoneShown is how many of the newest done tasks the default task list shows after the open ones (#25053).
const taskListDoneShown = 20

// cmdTaskListRecent is the default task list (#25053): every open task and the taskListDoneShown newest done ones, then a line saying
// how many older done tasks it left out. It reads the server's default list (the open tasks in priority order, then the done tasks
// newest first) and stops at the first page of done tasks, so a board with 25,000 done tasks answers in one page, not 125 (QA timed
// ~9 s, task #25044). --all lists every task, as task list did before.
func cmdTaskListRecent(st *boardState, asJSON bool) {
	tasks, totalDone := fetchRecentTasks(st)
	shownDone := 0
	for _, t := range tasks {
		if taskIsDone(t) {
			shownDone++
		}
	}
	printTaskList(tasks, asJSON)
	if !asJSON && totalDone > shownDone {
		fmt.Println()
		fmt.Printf("%s older completed tasks not shown: coral-board task list --all lists every task\n", groupThousands(totalDone-shownDone))
	}
}

// taskIsDone says whether a listed task is finished (completed or skipped): the default list's done part.
func taskIsDone(t map[string]any) bool {
	s, _ := t["status"].(string)
	return s == "completed" || s == "skipped"
}

// groupThousands writes n with commas between thousands (24,980).
func groupThousands(n int) string {
	s := strconv.Itoa(n)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

// fetchRecentTasks reads the default list a page at a time while it still pages open tasks, and stops at the page that holds the
// first done tasks (the newest taskListDoneShown of them); it returns them in the server's order and the board's count of done tasks.
func fetchRecentTasks(st *boardState) ([]map[string]any, int) {
	var tasks []map[string]any
	totalDone := 0
	cursor := ""
	for {
		path := "/" + url.PathEscape(st.Project) + "/tasks?limit=" + strconv.Itoa(taskListDoneShown)
		if cursor != "" {
			path += "&cursor=" + url.QueryEscape(cursor)
		}
		data, statusCode, err := apiCallRaw("GET", path, nil)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
		if statusCode != http.StatusOK {
			fmt.Fprintf(os.Stderr, "Error listing tasks: %s\n", clierr.Describe(nil, statusCode, data))
			clierr.Exit1()
		}
		var page struct {
			Tasks          []map[string]any `json:"tasks"`
			NextCursor     string           `json:"next_cursor"`
			TotalCompleted int              `json:"total_completed"`
		}
		json.Unmarshal(data, &page)
		totalDone = page.TotalCompleted
		reachedDone := false
		for _, t := range page.Tasks {
			if taskIsDone(t) {
				reachedDone = true
			}
		}
		tasks = append(tasks, page.Tasks...)
		if reachedDone || page.NextCursor == "" || page.NextCursor == cursor {
			break
		}
		cursor = page.NextCursor
	}
	return tasks, totalDone
}

// cmdTaskListGoal lists the board's tasks, or one goal's when goal is not 0.
func cmdTaskListGoal(st *boardState, asJSON bool, goal int64) {
	printTaskList(fetchTasks(st, goal), asJSON)
}

// printTaskList prints tasks as task list's table, or as JSON.
func printTaskList(tasks []map[string]any, asJSON bool) {
	if asJSON {
		if tasks == nil {
			tasks = []map[string]any{} // an empty board is [], never null
		}
		out, _ := json.MarshalIndent(tasks, "", "  ")
		fmt.Println(string(out))
		return
	}
	if len(tasks) == 0 {
		fmt.Println("No tasks found.")
		return
	}

	fmt.Printf("%-4s %-12s %-9s %-15s %s\n", "ID", "Status", "Priority", "Assignee", "Title")
	backlog := false
	for _, task := range tasks {
		id, _ := task["id"].(float64)
		tStatus, _ := task["status"].(string)
		if taskReviewRequested(task) && tStatus == "in_progress" {
			tStatus = "review_requested"
		}
		if taskInBacklog(task) {
			tStatus = "backlog" // parked for later (#22048): a bare claim skips it
			backlog = true
		} else if !taskIsDone(task) && taskIsParked(task) {
			tStatus = "parked" // set aside (task #29400): the task keeps its status and its owner underneath, and an unpark gives them back; "in_progress" here would read as the active task
		}
		tPriority, _ := task["priority"].(string)
		tAssignee := "—"
		if a, ok := task["assigned_to"].(string); ok && a != "" {
			tAssignee = a
		}
		if p, ok := task["pool"].(string); ok && p != "" && tAssignee == "—" { // waiting for a free member of a pool (goal #474)
			tAssignee = "pool: " + clitext.CleanName(p)
		}
		tTitle, _ := task["title"].(string)
		if tStatus == "parked" {
			if until, _ := task["parked_until"].(string); until != "" {
				tTitle += " (parked until " + until + ")"
			}
		}
		if nb, _ := task["not_before"].(string); nb != "" && !taskIsDone(task) { // a task for later (task add --start-after, task #29401)
			if at, err := time.Parse(time.RFC3339, nb); err == nil && at.After(time.Now()) {
				tTitle += " (starts " + at.Local().Format("2006-01-02 15:04") + ")"
			}
		}
		if words := taskReleaseWords(task); words != "" {
			tTitle += " (" + words + ")"
		}
		if w, ok := task["waiting_on"].(map[string]any); ok { // the owner waits on someone (#21697)
			target, _ := w["member"].(string)
			if target == "" {
				target, _ = w["condition"].(string)
			}
			tTitle += " (waiting on " + clitext.CleanName(target) + ")"
		}

		fmt.Printf("#%-3.0f %-12s %-9s %-15s %s\n", id, tStatus, tPriority, tAssignee, tTitle)
	}
	printListOutputs(tasks)
	if backlog {
		fmt.Println()
		fmt.Println(backlogHint)
	}
}

// printListOutputs names, under the table, the required outputs of each open task that asks for any (#25351), each by its exact name (task complete matches names exactly), with the way to the ready command.
func printListOutputs(tasks []map[string]any) {
	first := true
	for _, task := range tasks {
		required := requiredOutputs(task)
		if len(required) == 0 || taskClosedStatus(task["status"]) {
			continue
		}
		if first {
			fmt.Println("\nRequired outputs, by exact name (coral-board task detail N prints the command that completes it):")
			first = false
		}
		id, _ := task["id"].(float64)
		clean := make([]string, len(required))
		for i, r := range required {
			clean[i] = clitext.Clean(r)
		}
		fmt.Printf("  #%.0f: %s\n", id, strings.Join(clean, "; "))
	}
}

// fetchTasks reads every task of the board, or of one goal when goal is not 0, a page at a time (#3269, #7184), in the order the full list always had: priority, then id. A server from before pagination ignores the parameters and answers with every task and no next_cursor, which ends the loop.
func fetchTasks(st *boardState, goal int64) []map[string]any {
	var tasks []map[string]any
	cursor := ""
	for {
		path := "/" + url.PathEscape(st.Project) + "/tasks?status=all&limit=200"
		if goal > 0 {
			path += "&goal=" + strconv.FormatInt(goal, 10)
		}
		if cursor != "" {
			path += "&cursor=" + url.QueryEscape(cursor)
		}
		data, statusCode, err := apiCallRaw("GET", path, nil)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
		if statusCode != http.StatusOK {
			fmt.Fprintf(os.Stderr, "Error listing tasks: %s\n", clierr.Describe(nil, statusCode, data))
			clierr.Exit1()
		}
		var page struct {
			Tasks      []map[string]any `json:"tasks"`
			NextCursor string           `json:"next_cursor"`
		}
		json.Unmarshal(data, &page)
		tasks = append(tasks, page.Tasks...)
		if page.NextCursor == "" || page.NextCursor == cursor {
			break
		}
		cursor = page.NextCursor
	}
	rank := map[string]int{"critical": 0, "high": 1, "medium": 2, "low": 3}
	sort.SliceStable(tasks, func(i, j int) bool {
		pi, pj := rank[fmt.Sprint(tasks[i]["priority"])], rank[fmt.Sprint(tasks[j]["priority"])]
		if pi != pj {
			return pi < pj
		}
		ii, _ := tasks[i]["id"].(float64)
		ij, _ := tasks[j]["id"].(float64)
		return ii < ij
	})
	return tasks
}

// printUnverifiedArtifacts says which coral://artifacts links in the result the server kept as plain
// links because this team never uploaded those files (#4379).
func printUnverifiedArtifacts(data []byte) {
	var r struct {
		N        int      `json:"artifacts_unverified"`
		Names    []string `json:"artifacts_unverified_names"`
		Warnings []string `json:"warnings"`
	}
	if json.Unmarshal(data, &r) != nil {
		return
	}
	for _, w := range r.Warnings { // a "for review" tag the result asked for and did not get, and why (#11581)
		fmt.Printf("Warning: %s\n", w)
	}
	if r.N == 0 {
		return
	}
	fmt.Printf("Note: %d artifact link(s) are not uploads of this team and were kept as plain links: %s. Upload the file with 'coral-agent artifact upload <file>' and use the link it prints.\n", r.N, strings.Join(r.Names, ", "))
}

func printTaskWorkflow(task map[string]any) {
	if workflow, ok := task["workflow"]; ok {
		data, err := json.MarshalIndent(workflow, "", "  ")
		if err == nil {
			fmt.Printf("\nWorkflow instructions, inputs and outputs:\n%s\n", data)
		}
	}
}

// taskIsParked reports a task that is parked now: the server says so (parked), else a reason with no end or one still to come.
func taskIsParked(task map[string]any) bool {
	if p, ok := task["parked"].(bool); ok && p {
		return true
	}
	reason, _ := task["parked_reason"].(string)
	if reason == "" {
		return false
	}
	until, _ := task["parked_until"].(string)
	if until == "" {
		return true
	}
	t, err := time.Parse(time.RFC3339, until)
	return err != nil || t.After(time.Now())
}

// taskInBacklog reports a task parked as backlog (#22048): parked_reason "backlog" and no end. A bare 'task claim' skips it; its assignee claims it by number.
func taskInBacklog(task map[string]any) bool {
	reason, _ := task["parked_reason"].(string)
	until, _ := task["parked_until"].(string)
	return reason == "backlog" && until == ""
}

const backlogHint = "Backlog tasks are yours when assigned to you, but a bare claim skips them: claim one by number with 'task claim N'."

// printTaskRead keeps the assigned work first and preserves workflow evidence.
// Instructions are opt-in; effective_instructions is the canonical resolved copy.
func printTaskRead(task map[string]any, rules bool) {
	fmt.Printf("Task #%v (revision %v, %v) [%v]: %v\n", task["id"], task["revision"], task["priority"], task["status"], task["title"])
	if body, _ := task["body"].(string); body != "" {
		fmt.Printf("\n%s\n", body)
	}
	// Preserve all result and identity metadata, including future server fields.
	shown := map[string]bool{"id": true, "revision": true, "priority": true, "status": true, "title": true, "body": true, "workflow": true, "playbook_rules": true}
	printPlaybookRules(task)
	var keys []string
	for key := range task {
		if !shown[key] {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	for _, key := range keys {
		value, _ := json.Marshal(task[key])
		fmt.Printf("%s: %s\n", key, value)
	}
	workflow, _ := task["workflow"].(map[string]any)
	evidence := make(map[string]any)
	for key, value := range workflow {
		if key != "instructions" && key != "effective_instructions" && key != "team_mode" {
			evidence[key] = value
		}
	}
	if len(evidence) > 0 {
		data, _ := json.MarshalIndent(evidence, "", "  ")
		fmt.Printf("\nWorkflow inputs and outputs:\n%s\n", data)
	}
	// An open task that asks for required outputs says how to complete it, names filled in (task #25025): the same words a refused completion prints.
	if required := requiredOutputs(task); len(required) > 0 && !taskClosedStatus(task["status"]) {
		id, _ := task["id"].(float64)
		fmt.Printf("\n%s", outputsAdvice(int64(id), required, nil, "--message "+shellQuote("what was done")))
	}
	if rules {
		instructions, _ := workflow["effective_instructions"].(string)
		if instructions == "" {
			instructions, _ = workflow["instructions"].(string)
		}
		if instructions == "" {
			if mode, ok := workflow["team_mode"].(map[string]any); ok {
				instructions, _ = mode["instructions"].(string)
			}
		}
		if instructions != "" {
			fmt.Printf("\nRules:\n%s\n", instructions)
		}
	}
}

// printPlaybookRules is the rules the task's playbook holds it to (#24790): each with its level and how the task stands, and the one next step for the first rule that is missing. A task outside a playbook's goal has none.
func printPlaybookRules(task map[string]any) {
	rules, _ := task["playbook_rules"].([]any)
	if len(rules) == 0 {
		return
	}
	fmt.Println("\nPlaybook rules for this task:")
	next := ""
	for _, r := range rules {
		m, _ := r.(map[string]any)
		line := fmt.Sprintf("  %v (%v): %v", m["rule"], m["level"], m["state"])
		if miss, _ := m["missing"].(string); miss != "" {
			line += ": " + miss
		}
		fmt.Println(line)
		if n, _ := m["next"].(string); n != "" && next == "" {
			next = n
		}
	}
	if next != "" {
		fmt.Println("  Next: " + next)
	}
}

// taskClosedStatus is a task status with nothing left to complete.
func taskClosedStatus(v any) bool {
	switch v {
	case "completed", "cancelled", "failed", "skipped":
		return true
	}
	return false
}
