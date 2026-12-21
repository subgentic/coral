package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/artifactjson"
	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/taskcli"
)

func cmdTaskClaim(st *boardState, args ...string) {
	subscriberID := resolveSubscriberID()
	body := map[string]any{"subscriber_id": subscriberID}
	if len(args) > 0 {
		id, err := strconv.ParseInt(args[0], 10, 64)
		if err != nil || id <= 0 {
			fmt.Fprintln(os.Stderr, "task claim requires a positive task ID")
			clierr.Exit1()
		}
		body["task_id"] = id
	}

	data, status, err := apiCallRaw("POST", "/"+url.PathEscape(st.Project)+"/tasks/claim", body)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}

	if status == http.StatusNotFound {
		fmt.Println("No available tasks")
		taskcli.PrintBlocked(os.Stdout, data)
		return
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error claiming task: %s\n", clierr.Describe(nil, status, data))
		taskcli.PrintBlocked(os.Stderr, data)
		clierr.Exit1()
	}

	var task map[string]any
	json.Unmarshal(data, &task)
	noteSeenRound(st.Project, task)
	id, _ := task["id"].(float64)
	title, _ := task["title"].(string)
	taskBody, _ := task["body"].(string)
	priority, _ := task["priority"].(string)
	fmt.Printf("Claimed Task #%.0f (%s): %s\n", id, priority, title)
	printTaskWorkflow(task)
	if taskBody != "" {
		fmt.Printf("\n%s\n", taskBody)
	}
}

// cmdTaskCurrent prints the task in progress; with asJSON the task as JSON, or null when there is none.
func cmdTaskCurrent(st *boardState, asJSON bool, rules ...bool) {
	subscriberID := resolveSubscriberID()
	body := map[string]string{"subscriber_id": subscriberID}

	data, status, err := apiCallRaw("POST", "/"+url.PathEscape(st.Project)+"/tasks/current", body)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}

	if status == http.StatusNotFound {
		if asJSON {
			fmt.Println("null")
			return
		}
		fmt.Println("No active task")
		return
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}

	var task map[string]any
	json.Unmarshal(data, &task)
	if asJSON {
		pretty, _ := json.MarshalIndent(task, "", "  ")
		fmt.Println(string(pretty))
		return
	}
	printTaskRead(task, len(rules) > 0 && rules[0])
}

func cmdTaskComplete(st *boardState, args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board task complete <id> [--revision N] [--message \"note\" | --message-file FILE] [--output \"<name>=commit:<sha>\"]...")
		clierr.Exit1()
	}

	taskID, err := strconv.ParseInt(args[0], 10, 64)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Invalid task ID: %s\n", args[0])
		clierr.Exit1()
	}

	fs := flag.NewFlagSet("task-complete", flag.ContinueOnError)
	message := fs.String("message", "", "Completion message ('-' reads stdin)")
	messageFile := fs.String("message-file", "", "Read completion message from a UTF-8 file ('-' reads stdin)")
	outcome := fs.String("outcome", "success", "success or failed")
	artifactsFile := fs.String("artifacts", "", "Manifest of named artifacts (name, uri or content, revision, digest; a single object is a list of one). "+artifactjson.FlagHelp)
	var outputs outputFlag
	fs.Var(&outputs, "output", `A required output, repeatable: "<name>=commit:<sha or branch>", "<name>=file:<path>" (uploaded) or "<name>=text:<words>"`)
	expectedRevision := fs.Int("revision", 0, "Expected task revision after amendments")
	candidateRevision := fs.String("candidate-revision", "", "Exact source/build revision represented by completion evidence")
	skipRules := fs.String("skip-test-rules", "", skipFlagHelp)
	skipReview := fs.String("skip-review", "", `Complete a task whose result names code without a review, when the team requires one (review.required): the Operator's or an Orchestrator's call, with the reason, which is added to the note`)
	clihelp.ParseFlags(fs, args[1:], func() string { return commandUsage(os.Args[1], os.Args[2:]) })
	*message = resolveMessageFlag(*message, *messageFile, "completion message")
	if *outcome == "success" {
		if title, tbody, code := taskTextOf(st.Project, taskID); code {
			if line := refuseTestProblems("complete", closeFlakeProblems(title, tbody, *message, manifestNames(*artifactsFile)), *skipRules); line != "" {
				*message += "\n" + line
			}
		}
	}

	subscriberID := resolveSubscriberID()
	body := map[string]any{
		"subscriber_id": subscriberID,
		"outcome":       *outcome,
	}
	if *expectedRevision > 0 {
		body["expected_revision"] = *expectedRevision
	}
	if *candidateRevision != "" {
		body["candidate_revision"] = *candidateRevision
	}
	if strings.TrimSpace(*skipReview) != "" {
		body["skip_review"] = flagText(*skipReview, "skip-review reason")
	}
	// given: each output name the caller sent, with its --output value (or the manifest row's), so a refusal's command keeps what was right
	given := map[string]string{}
	var artifacts []map[string]any
	if *artifactsFile != "" {
		rows, err := readArtifactsManifest(*artifactsFile)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
		for _, r := range rows {
			n, _ := r["name"].(string)
			if uri, _ := r["uri"].(string); strings.HasPrefix(uri, "coral://artifacts/") {
				given[n] = "file:" + uri
			} else if rev, _ := r["revision"].(string); r["kind"] == "commit" && rev != "" {
				given[n] = "commit:" + rev
			} else {
				c, _ := r["content"].(string)
				given[n] = "text:" + c
			}
		}
		artifacts = rows
	}
	if len(outputs) > 0 {
		rows, err := outputRows(taskID, outputs)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
		for _, spec := range outputs {
			if n, k, v, perr := parseOutputSpec(spec); perr == nil {
				given[n] = k + ":" + v
			}
		}
		if artifacts, err = mergeOutputs(artifacts, rows); err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
	}
	if artifacts != nil {
		body["artifacts"] = artifacts
	}
	if *message != "" {
		body["message"] = *message
	}

	data, status, err := apiCallRaw("POST", fmt.Sprintf("/%s/tasks/%d/complete", url.PathEscape(st.Project), taskID), body)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		said := clierr.Describe(nil, status, data)
		fmt.Fprintf(os.Stderr, "Error completing task: %s\n", said)
		if status < 500 && outputProblem(said) {
			var extra []string
			if *expectedRevision > 0 {
				extra = append(extra, fmt.Sprintf("--revision %d", *expectedRevision))
			}
			if *message != "" {
				extra = append(extra, "--message "+shellQuote(*message))
			}
			if advice := taskOutputsAdvice(st, taskID, given, strings.Join(extra, " ")); advice != "" {
				fmt.Fprint(os.Stderr, advice)
			}
		}
		clierr.Exit1()
	}

	var task map[string]any
	json.Unmarshal(data, &task)
	title, _ := task["title"].(string)
	fmt.Printf("Finished Task #%d (%s): %s\n", taskID, *outcome, title)
	printUnverifiedArtifacts(data)
}

func cmdTaskCancel(st *boardState, args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board task cancel <id> --message \"reason\"")
		clierr.Exit1()
	}

	taskID, err := strconv.ParseInt(args[0], 10, 64)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Invalid task ID: %s\n", args[0])
		clierr.Exit1()
	}

	fs := flag.NewFlagSet("task-cancel", flag.ContinueOnError)
	message := fs.String("message", "", "Cancellation reason")
	clihelp.ParseFlags(fs, args[1:], func() string { return commandUsage(os.Args[1], os.Args[2:]) })
	*message = flagText(*message, "cancellation reason")

	subscriberID := resolveSubscriberID()
	body := map[string]any{
		"subscriber_id": subscriberID,
	}
	if *message != "" {
		body["message"] = *message
	}

	data, status, err := apiCallRaw("POST", fmt.Sprintf("/%s/tasks/%d/cancel", url.PathEscape(st.Project), taskID), body)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error cancelling task: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}

	var task map[string]any
	json.Unmarshal(data, &task)
	title, _ := task["title"].(string)
	fmt.Printf("Cancelled Task #%d: %s\n", taskID, title)
}

// parseReassignAssignee reads the --to flag. A bare name is rejected rather
// than ignored: Go's flag package stops at the first positional argument, so
// "reassign 5 Orchestrator" used to leave --to empty and silently unassign the
// task, returning it to the pool every worker can claim from.
func parseReassignAssignee(args []string) (string, error) {
	assignee, _, err := parseReassign(args)
	return assignee, err
}

// parseReassign is parseReassignAssignee with --force: assign even though the agent has more waiting tasks than the team's limit (#14862).
func parseReassign(args []string) (string, bool, error) {
	fs := flag.NewFlagSet("task-reassign", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	assignee := fs.String("to", "", "New assignee (empty = unassigned)")
	force := fs.Bool("force", false, "Assign past the team's limit of waiting tasks")
	if err := fs.Parse(args); err != nil {
		return "", false, fmt.Errorf("invalid reassign options: %v (usage: task reassign <id> [--to \"Agent Name\"] [--force])", err)
	}
	if fs.NArg() > 0 {
		return "", false, fmt.Errorf("unexpected argument %q: use --to %q to assign; omit --to only to unassign", fs.Arg(0), fs.Arg(0))
	}
	return *assignee, *force, nil
}

// takePoolFlag removes --pool NAME (or --pool=NAME) from args and returns its value ("" when absent).
func takePoolFlag(args []string) (pool string, rest []string, err error) {
	for i := 0; i < len(args); i++ {
		switch a := args[i]; {
		case a == "--pool":
			if i+1 >= len(args) || strings.HasPrefix(args[i+1], "--") {
				return "", nil, fmt.Errorf("--pool needs the name of a pool (coral-board pool list)")
			}
			pool = args[i+1]
			i++
		case strings.HasPrefix(a, "--pool="):
			pool = strings.TrimPrefix(a, "--pool=")
		default:
			rest = append(rest, a)
		}
	}
	return pool, rest, nil
}

func cmdTaskReassign(st *boardState, args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, `Usage: coral-board task reassign <id> [--to "Agent Name"]`)
		clierr.Exit1()
	}

	taskID, err := strconv.ParseInt(args[0], 10, 64)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Invalid task ID: %s\n", args[0])
		clierr.Exit1()
	}

	pool, restArgs, err := takePoolFlag(args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	later := clihelp.HasFlag(restArgs, "--later")
	newAssignee, force, err := parseReassign(clihelp.WithoutFlag(restArgs, "--later"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	if pool != "" && (newAssignee != "" || later) {
		fmt.Fprintln(os.Stderr, "a task goes to a pool or to an assignee, not both: use --pool NAME alone (the pool routes it to a free member)")
		os.Exit(2)
	}
	assignee := &newAssignee

	subscriberID := resolveSubscriberID()
	body := map[string]any{
		"subscriber_id": subscriberID,
		"assignee":      *assignee,
	}
	if force {
		body["force"] = true
	}
	if later {
		body["later"] = true
	}
	if pool != "" {
		body["pool"] = pool
	}

	data, status, err := apiCallRaw("POST", fmt.Sprintf("/%s/tasks/%d/reassign", url.PathEscape(st.Project), taskID), body)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error reassigning task: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}

	var task map[string]any
	json.Unmarshal(data, &task)
	title, _ := task["title"].(string)
	if pool != "" {
		fmt.Printf("Reassigned Task #%d to pool %s (a free member takes it): %s\n", taskID, clitext.CleanName(pool), title)
	} else if *assignee != "" {
		fmt.Printf("Reassigned Task #%d to %s: %s\n", taskID, *assignee, title)
	} else {
		fmt.Printf("Reassigned Task #%d (now unassigned): %s\n", taskID, title)
	}
	if woke, _ := task["woke"].(string); woke != "" {
		fmt.Printf("  Woke %s for Task #%d.\n", clitext.Clean(woke), taskID)
	}
	if note, _ := task["warning"].(string); note != "" { // the assignee will not read it now (#17657)
		fmt.Printf("  Note: %s\n", clitext.Clean(note))
	}
}

func cmdTaskAmend(st *boardState, args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, `Usage: coral-board task amend <id> --revision N --reason "..." [--body "..." | --body-file FILE]`)
		clierr.Exit1()
	}
	taskID, err := strconv.ParseInt(args[0], 10, 64)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Invalid task ID: %s\n", args[0])
		clierr.Exit1()
	}
	fs := flag.NewFlagSet("task-amend", flag.ContinueOnError)
	revision := fs.Int("revision", 0, "Expected current task revision")
	reason := fs.String("reason", "", "Why this amendment is authoritative")
	bodyText := fs.String("body", "", "Replacement task body")
	bodyFile := fs.String("body-file", "", "Read the replacement task body from this file (- reads standard input)")
	instructions := fs.String("workflow-instructions", "", "Replacement task-specific instructions")
	completionGates := fs.String("completion-gates", "", "Replacement completion gates JSON (experimental and disabled by default)")
	afterReview := fs.String("after-review", "", "What an approval does: continue (back to the owner, in progress) or done (completes it, the default)")
	clihelp.ParseFlags(fs, args[1:], func() string { return commandUsage(os.Args[1], os.Args[2:]) })
	*bodyText = flagText(*bodyText, "task body")
	if *bodyFile != "" {
		if *bodyText != "" {
			fmt.Fprintln(os.Stderr, "give --body or --body-file, not both")
			clierr.Exit1()
		}
		*bodyText = bodyFromFile(*bodyFile)
	}
	if *revision <= 0 || strings.TrimSpace(*reason) == "" {
		fmt.Fprintln(os.Stderr, "--revision and --reason are required")
		clierr.Exit1()
	}
	changes := map[string]any{}
	if *bodyText != "" {
		changes["body"] = *bodyText
	}
	if *instructions != "" {
		changes["workflow_instructions"] = *instructions
	}
	if *completionGates != "" {
		var gates any
		if err := json.Unmarshal([]byte(*completionGates), &gates); err != nil {
			fmt.Fprintln(os.Stderr, "Invalid --completion-gates JSON:", err)
			clierr.Exit1()
		}
		changes["completion_gates"] = gates
	}
	if *afterReview != "" {
		if _, err := afterReviewFlag(*afterReview); err != nil {
			fmt.Fprintln(os.Stderr, "--after-review is continue or done")
			clierr.Exit1()
		}
		changes["after_review"] = strings.ToLower(strings.TrimSpace(*afterReview))
	}
	if len(changes) == 0 {
		fmt.Fprintln(os.Stderr, "at least --body (or --body-file), --workflow-instructions or --after-review is required")
		clierr.Exit1()
	}
	data, status, err := apiCallRaw("PATCH", fmt.Sprintf("/%s/tasks/%d/amend", url.PathEscape(st.Project), taskID), map[string]any{"subscriber_id": resolveSubscriberID(), "base_revision": *revision, "reason": *reason, "changes": changes})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error amending task: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}
	var task map[string]any
	_ = json.Unmarshal(data, &task)
	fmt.Printf("Amended Task #%d to revision %.0f: %s\n", taskID, task["revision"], task["title"])
}

// afterReviewFlag reads --after-review: "continue", or "" for done (the default, completing on approval) (#25916).
func afterReviewFlag(v string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "", "done":
		return "", nil
	case "continue":
		return "continue", nil
	}
	return "", fmt.Errorf("--after-review is continue or done")
}

// cmdTaskRelease puts "not now" work back in the queue instead of parking it (#11660): unassigned, or with --keep still the caller's to claim again.
func cmdTaskRelease(st *boardState, args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board task release <id> [--keep]")
		clierr.Exit1()
	}
	taskID, err := strconv.ParseInt(args[0], 10, 64)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Invalid task ID: %s\n", args[0])
		clierr.Exit1()
	}
	fs := flag.NewFlagSet("task-release", flag.ContinueOnError)
	keep := fs.Bool("keep", false, "Keep the task assigned to its owner (default: unassigned, anyone may claim it)")
	clihelp.ParseFlags(fs, args[1:], func() string { return commandUsage(os.Args[1], os.Args[2:]) })
	body := map[string]any{"subscriber_id": resolveSubscriberID(), "keep_assigned": *keep}
	data, status, err := apiCallRaw("POST", fmt.Sprintf("/%s/tasks/%d/release", url.PathEscape(st.Project), taskID), body)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error releasing task: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}
	if *keep {
		fmt.Printf("Released Task #%d to pending; it stays assigned\n", taskID)
	} else {
		fmt.Printf("Released Task #%d to the queue, unassigned\n", taskID)
	}
}

// taskOutputsAdvice reads the task and says how to complete it with its required outputs, or "" when it asks for none (or cannot be read).
func taskOutputsAdvice(st *boardState, taskID int64, given map[string]string, extra string) string {
	data, status, err := apiCallRaw("GET", fmt.Sprintf("/%s/tasks/%d", url.PathEscape(st.Project), taskID), nil)
	if err != nil || status != http.StatusOK {
		return ""
	}
	var task map[string]any
	if json.Unmarshal(data, &task) != nil {
		return ""
	}
	required := requiredOutputs(task)
	if len(required) == 0 {
		return ""
	}
	return outputsAdvice(taskID, required, given, extra)
}

// maxBodyFileBytes caps a --body-file: a task body is text for an agent to read, not a data file.
const maxBodyFileBytes = 1 << 20

// bodyFromFile is --body-file's text: the file's contents (- is standard input). An unreadable, empty or oversized file is said in plain words and stops the command; nothing is sent.
func bodyFromFile(path string) string {
	if path == "-" {
		return stdinTextOrExit("task body")
	}
	f, err := os.Open(path)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Cannot read --body-file %s: %v\n", path, err)
		clierr.Exit1()
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxBodyFileBytes+1))
	if err != nil {
		fmt.Fprintf(os.Stderr, "Cannot read --body-file %s: %v\n", path, err)
		clierr.Exit1()
	}
	if len(b) > maxBodyFileBytes {
		fmt.Fprintf(os.Stderr, "--body-file %s is over %d bytes: a task body is text to read, not a data file\n", path, maxBodyFileBytes)
		clierr.Exit1()
	}
	if strings.TrimSpace(string(b)) == "" {
		fmt.Fprintf(os.Stderr, "--body-file %s is empty\n", path)
		clierr.Exit1()
	}
	return string(b)
}
