package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihttp"
	"github.com/subgentic/coral/internal/clitext"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

func cmdJoin() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board join <project> --as <role>")
		clierr.Exit1()
	}
	project := os.Args[2]
	jobTitle := "Agent"
	for i, arg := range os.Args {
		if arg == "--as" && i+1 < len(os.Args) {
			jobTitle = os.Args[i+1]
		}
	}

	subscriberID := resolveSubscriberID()
	sessionName := resolveSessionName()
	if sessionName == "" {
		fmt.Fprintln(os.Stderr, "coral-board: not in a Coral agent session (CORAL_SESSION_NAME is not set and Coral doesn't know this process), so there is nothing to join the board with")
		clierr.Exit1()
	}
	result, status, err := apiCall("POST", "/"+url.PathEscape(project)+"/subscribe", map[string]string{
		"subscriber_id": subscriberID,
		"session_name":  sessionName,
		"job_title":     jobTitle,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	// Any non-2xx exits non-zero and names the status (a 401 from a key-protected Coral, a 500),
	// never a silent success; a refusal that has extra guidance (an ambiguous board name, a
	// client error) prints that too (#3589).
	if e := serverError(status, result); e != nil {
		fmt.Fprintln(os.Stderr, e)
		if msg := joinProblem(project, result); msg != "" {
			fmt.Fprint(os.Stderr, msg)
		}
		clierr.Exit1()
	}
	// The server answers with the board's id (#3536): a name that is a board's label joins
	// that board, and the state file keeps its id, so a later rename or another board taking
	// the same name never moves this agent.
	boardID := project
	if id, _ := result["project"].(string); id != "" {
		boardID = id
	}
	page, _ := openGoalsPage(boardID, 9)
	st := &boardState{Project: boardID, JobTitle: jobTitle, ServerURL: serverURL, GoalsSeq: page.Seq, GoalsDigest: page.GoalsDigest}
	if len(page.Goals) > 0 {
		st.GoalsPrintedAt = boardNow().UTC().Format(time.RFC3339)
	}
	saveState(st)
	if boardID != project {
		fmt.Printf("Joined '%s' (board %s) as '%s' (subscriber: %s)\n", project, boardID, jobTitle, subscriberID)
	} else {
		fmt.Printf("Joined '%s' as '%s' (subscriber: %s)\n", project, jobTitle, subscriberID)
	}
	printGoalBriefing(page.Goals)
}

// joinProblem is what join prints when the server refused it ("" when it didn't): a name
// several boards share lists them by id (#3536), and a new name that breaks the naming
// rule says why (#3534).
// joinProblem is the extra guidance join prints for a refusal that has it (an ambiguous board
// name, or a client error with a message); "" when the result carries no error code. It is shown
// in addition to the status line (#3589).
func joinProblem(project string, result map[string]any) string {
	code, _ := result["error"].(string)
	if code == "" {
		return ""
	}
	var b strings.Builder
	switch code {
	case "ambiguous_board":
		fmt.Fprintf(&b, "More than one board is named '%s'. Join one by its id:\n", project)
		cands, _ := result["candidates"].([]any)
		for _, c := range cands {
			m, _ := c.(map[string]any)
			members, _ := m["members"].(float64)
			fmt.Fprintf(&b, "  coral-board join %v   (%v, created %v, %d members)\n", m["board_id"], m["board_label"], m["created_at"], int(members))
		}
	default:
		msg, _ := result["message"].(string)
		if msg == "" {
			msg = code
		}
		fmt.Fprintf(&b, "Error: %s\n", msg)
	}
	return b.String()
}

func cmdPost() {
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board. Run: coral-board join <project> --as <role>")
		clierr.Exit1()
	}
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, commandUsage("post", nil))
		clierr.Exit1()
	}

	// Parse --to flag and collect remaining args as the message
	var toNames, filePath, taskArg, assignArg, goalArg, titleArg, priorityArg, replyArg, guideArg string
	var buttons []string // --button 'Label=action[:arg]', repeatable: the server checks each one (#11643)
	ask, broadcast, yesNo, again := false, false, false, false
	var sameAsArg string   // --same-as N: this question is the same as open question N (#17738)
	var withdrawArg string // --withdraw N: take back my own unanswered question N (the same as ask withdraw N, #16135)
	var bodyArg string     // --body T or --body -: text under the post's own words, such as a plan under a question (CLI sprint item c)
	hasBody := false
	var msgParts []string
	literal := false
	for i := 2; i < len(os.Args); i++ {
		if os.Args[i] == "--" { // everything after is message text
			msgParts = append(msgParts, os.Args[i+1:]...)
			literal = true
			break
		}
		opt := foldOpt(os.Args[i], postFlags) // --TO is --to
		if opt == "--to" && i+1 < len(os.Args) {
			if toNames != "" {
				toNames += "," // --to given again adds its names: it does not drop the earlier ones (#21703)
			}
			toNames += os.Args[i+1]
			i++ // skip the value
		} else if opt == "--file" && i+1 < len(os.Args) {
			filePath = os.Args[i+1]
			i++
		} else if opt == "--task" && i+1 < len(os.Args) {
			taskArg = os.Args[i+1]
			i++
		} else if opt == "--yes-no" {
			yesNo = true
		} else if opt == "--ask" {
			ask = true
		} else if opt == "--again" {
			again = true // post the question even if my identical one is still open (#16135)
		} else if opt == "--same-as" && i+1 < len(os.Args) {
			sameAsArg = os.Args[i+1]
			i++
		} else if opt == "--withdraw" && i+1 < len(os.Args) {
			withdrawArg = os.Args[i+1]
			i++
		} else if opt == "--intro" {
			broadcast = true // a first-join introduction: it names nobody, and the refusal below (and the "reached no one" note) is not for it (task #23705)
		} else if os.Args[i] == "--broadcast" {
			broadcast = true // a status post meant for no one: the operator's own opt-out of the refusal below, for their scripts. Not in the help, the docs or the error, and not offered as a "did you mean" (#11441)
		} else if opt == "--reply-to" && i+1 < len(os.Args) {
			replyArg = os.Args[i+1]
			i++
		} else if opt == "--guide" && i+1 < len(os.Args) {
			guideArg = os.Args[i+1]
			i++
		} else if opt == "--body" && i+1 < len(os.Args) {
			if hasBody {
				fmt.Fprintln(os.Stderr, "Error: --body is given once")
				os.Exit(2)
			}
			bodyArg, hasBody = os.Args[i+1], true
			i++
		} else if opt == "--button" && i+1 < len(os.Args) {
			buttons = append(buttons, os.Args[i+1])
			i++
		} else if (opt == "--assign" || opt == "--goal" || opt == "--title" || opt == "--priority") && i+1 < len(os.Args) {
			switch opt {
			case "--assign":
				assignArg = os.Args[i+1]
			case "--goal":
				goalArg = os.Args[i+1]
			case "--title":
				titleArg = os.Args[i+1]
			case "--priority":
				priorityArg = os.Args[i+1]
			}
			i++
		} else if isPostValueOption(opt) {
			fmt.Fprintf(os.Stderr, "Error: %s needs a value\n", os.Args[i])
			os.Exit(2)
		} else {
			msgParts = append(msgParts, os.Args[i])
		}
	}
	if withdrawArg != "" {
		id, perr := strconv.ParseInt(strings.TrimPrefix(withdrawArg, "#"), 10, 64)
		if perr != nil || id <= 0 || ask || len(msgParts) > 0 || filePath != "" {
			fmt.Fprintln(os.Stderr, "Error: --withdraw takes the number of your own open question and nothing else: post --withdraw N")
			os.Exit(2)
		}
		goalCall("POST", fmt.Sprintf("/%s/asks/%d/close", url.PathEscape(st.Project), id), map[string]any{"subscriber_id": resolveSubscriberID(), "withdraw": true, "note": ""}, "withdrawing the question", 200)
		fmt.Printf("Withdrew the question in message #%d.\n", id)
		return
	}
	// "post --ask "@Operator <question>" - <<'EOF'": a lone - after the text reads the body from stdin, as --body - does.
	if !literal && len(msgParts) > 1 && msgParts[len(msgParts)-1] == "-" {
		if hasBody {
			fmt.Fprintln(os.Stderr, "Error: give the body once: --body or a - after the text, not both")
			os.Exit(2)
		}
		bodyArg, hasBody = "-", true
		msgParts = msgParts[:len(msgParts)-1]
	}
	if hasBody && (filePath != "" || len(msgParts) == 0 || (!literal && len(msgParts) == 1 && msgParts[0] == "-")) {
		fmt.Fprintln(os.Stderr, "Error: --body goes under the post's own words: post --ask \"@Operator <question>\" --body - <<'EOF' (not with --file or a whole post from -)")
		os.Exit(2)
	}
	var message string
	if filePath != "" {
		if len(msgParts) > 0 {
			fmt.Fprintln(os.Stderr, "Error: --file can't be combined with message text")
			os.Exit(2)
		}
		text, err := readFileText(filePath, "message")
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error: %v\n", err)
			os.Exit(2)
		}
		message = text
	} else if !literal && len(msgParts) == 1 && msgParts[0] == "-" {
		message = stdinTextOrExit("message")
	} else {
		message = strings.Join(msgParts, " ")
		if err := checkShellSyntax(os.Stderr, "post", message); err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
	}
	if why := clitext.WordlessMessage(message); why != "" { // nothing was sent: a bare "-" is what `@Operator - <<EOF` posts (#16186)
		fmt.Fprintln(os.Stderr, "Error: "+why)
		os.Exit(2)
	}
	if hasBody { // the body goes under the words, after a blank line: Needs you shows a question's whole text, its first lines in the row and the rest with Show all
		if bodyArg != "-" { // text given as an argument: an unexpanded $(...) or backtick there is what double quotes let the shell run
			if err := checkShellSyntax(os.Stderr, "post", bodyArg); err != nil {
				fmt.Fprintln(os.Stderr, err)
				clierr.Exit1()
			}
		}
		body := strings.TrimSpace(flagText(bodyArg, "body"))
		if body == "" {
			fmt.Fprintln(os.Stderr, "Error: the --body is empty: nothing was posted")
			os.Exit(2)
		}
		message = strings.TrimSpace(message) + "\n\n" + body
	}
	if err := refuseSignInLink("post", message); err != nil { // from the arguments, --file or stdin alike
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}

	// On a question --goal and --task say what it is about (#12164): checked here for a whole number, by the server for this team. Anywhere else --goal is for --assign and --task answers a task.
	var askGoal, askTask int64
	if ask && assignArg == "" && guideArg == "" {
		for _, v := range []struct {
			name, val string
			into      *int64
		}{{"--goal", goalArg, &askGoal}, {"--task", taskArg, &askTask}} {
			if v.val == "" {
				continue
			}
			n, convErr := strconv.ParseInt(v.val, 10, 64)
			if convErr != nil || n <= 0 {
				fmt.Fprintf(os.Stderr, "Error: %s needs a number (got %q): post --ask [--goal N] [--task N] \"@Operator ...\"\n", v.name, v.val)
				os.Exit(2)
			}
			*v.into = n
		}
		goalArg, taskArg = "", "" // they are the question's subject now, not an assignment's goal nor an answer on a task
	}
	if assignArg == "" && (goalArg != "" || titleArg != "" || priorityArg != "") {
		fmt.Fprintln(os.Stderr, "Error: --goal, --title and --priority are for --assign: post --assign \"Name\" [--goal N] [--title T] [--priority P] \"text\" (on a question, --goal N says what it is about: post --ask --goal N \"@Operator ...\")")
		os.Exit(2)
	}
	if guideArg != "" && !ask {
		fmt.Fprintln(os.Stderr, "Error: --guide is for a question to a guide: post --ask --guide <label> \"text\"")
		os.Exit(2)
	}
	if yesNo {
		if !ask || guideArg != "" || len(buttons) != 0 {
			fmt.Fprintln(os.Stderr, "Error: --yes-no requires --ask to @Operator and cannot be combined with --guide or --button")
			os.Exit(2)
		}
		buttons = []string{"Yes=reply", "No=reply"}
	}
	if len(buttons) > 0 && (!ask || guideArg != "") {
		fmt.Fprintln(os.Stderr, "Error: --button goes on a question to the Operator: post --ask --button 'Label=action' \"@Operator <question>\"")
		os.Exit(2)
	}
	if len(buttons) > 3 {
		fmt.Fprintf(os.Stderr, "Error: a question has at most 3 buttons (this one has %d)\n", len(buttons))
		os.Exit(2)
	}
	if guideArg != "" && (assignArg != "" || toNames != "") {
		fmt.Fprintln(os.Stderr, "Error: a question to a guide (--guide) is for that guide alone: it can't also be --assign or --to")
		os.Exit(2)
	}
	if ask && assignArg != "" {
		fmt.Fprintln(os.Stderr, "Error: --ask is a question (no work to produce); --assign makes work a task: use one of them")
		os.Exit(2)
	}
	var assigned *postAssignment
	if assignArg != "" {
		if taskArg != "" {
			fmt.Fprintln(os.Stderr, "Error: --assign makes a task of the post; it can't also be an answer on one (--task)")
			os.Exit(2)
		}
		assigned = prepareAssignment(st, message, assignArg, toNames, goalArg, titleArg, priorityArg) // refuses, creating nothing
		message = assigned.message
	}

	// Prepend @mentions if --to was provided
	if toNames != "" {
		var names, mentions []string
		for _, name := range strings.Split(toNames, ",") {
			if name = strings.TrimSpace(name); name != "" {
				names = append(names, name)
			}
		}
		for _, name := range clitext.MissingMentions(message, names) { // a name the post already starts with is not added again (task #24225)
			mentions = append(mentions, "@"+name)
		}
		if len(mentions) > 0 {
			message = strings.Join(mentions, " ") + " " + message
		}
	}

	subscriberID := resolveSubscriberID()

	// A post that notifies nobody is a handoff that stalls (#11441): it needs an @Name (or --to, which adds one), an answer on a task (--task tells its assignee and creator, #11431) or to a message
	// (--reply-to tells the original poster), a task it makes (--assign names who has it), or the operator's own --broadcast (undocumented to agents).
	if !broadcast && guideArg == "" && !postNotifiesSomeone(message, taskArg, replyArg, assigned != nil) { // --guide puts the question to a guide: that is who it notifies
		fmt.Fprintln(os.Stderr, postNotifiesNobody(st, message, subscriberID))
		clierr.Exit1()
	}

	body := map[string]any{"subscriber_id": subscriberID, "content": message}
	if askGoal > 0 {
		body["ask_goal"] = askGoal
	}
	if askTask > 0 {
		body["ask_task"] = askTask
	}
	if ask {
		body["ask"] = true // a question to the members it @mentions, open until each has answered (#7794)
	}
	if sameAsArg != "" { // the same question as an earlier open one (#17738): one row for the Operator, one answer closes both
		n, convErr := strconv.ParseInt(strings.TrimPrefix(sameAsArg, "#"), 10, 64)
		if convErr != nil || n <= 0 || !ask {
			fmt.Fprintln(os.Stderr, "Error: --same-as takes the message number of an earlier open question and goes with --ask: post --ask --same-as N \"@Operator ...\"")
			os.Exit(2)
		}
		body["same_as"] = n
	}
	if again {
		if !ask {
			fmt.Fprintln(os.Stderr, "Error: --again is for a question: post --ask --again \"@Operator ...\"")
			os.Exit(2)
		}
		body["again"] = true
	}
	if len(buttons) > 0 {
		body["buttons"] = buttons // the server checks each against a closed list and this team; the Operator's click runs one (#11643)
	}
	if guideArg != "" {
		body["guide"] = guideArg // a question to a guide of this team, by the label the Operator's roster has for them (#11457)
	}
	if replyArg != "" { // --reply-to N: an answer to message N, which closes a question asked of the sender
		n, convErr := strconv.ParseInt(replyArg, 10, 64)
		if convErr != nil || n <= 0 {
			fmt.Fprintf(os.Stderr, "Error: --reply-to needs a message number (got %q)\n", replyArg)
			os.Exit(2)
		}
		body["reply_to"] = n
	}
	if assigned != nil { // --assign: the task is made now, and the post carries its link (#7791)
		// The server checks the post first (its mentions): a refused post must leave no task behind (#9047).
		dry := map[string]any{"subscriber_id": subscriberID, "content": message, "dry_run": true}
		dryResult, dryStatus, dryErr := apiCall("POST", "/"+url.PathEscape(st.Project)+"/messages", dry)
		if dryErr != nil {
			fmt.Fprintln(os.Stderr, dryErr)
			clierr.Exit1()
		}
		if e := serverError(dryStatus, dryResult); e != nil {
			fmt.Fprintln(os.Stderr, e)
			clierr.Exit1()
		}
		n := assigned.create(st, subscriberID)
		body["task_id"] = n
		body["content"] = strings.TrimSpace(message) + fmt.Sprintf("\n\n-> Task #%d, assigned to %s.", n, assignArg)
	} else if taskArg != "" { // --task N: an answer on task N, listed with the person's replies on its page (#7703)
		n, convErr := strconv.ParseInt(taskArg, 10, 64)
		if convErr != nil || n <= 0 {
			fmt.Fprintf(os.Stderr, "Error: --task needs a task number (got %q)\n", taskArg)
			os.Exit(2)
		}
		body["task_id"] = n
	}
	result, status, err := apiCall("POST", "/"+url.PathEscape(st.Project)+"/messages", body)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if e := serverError(status, result); e != nil {
		fmt.Fprintln(os.Stderr, e)
		clierr.Exit1()
	}
	if id, ok := result["id"]; ok {
		if dup, _ := result["duplicate"].(bool); dup { // the same question of mine is still open (#16135): nothing was posted
			fmt.Printf("Already asked as #%.0f; it is still open in Needs you. (post --again posts it anyway; post --withdraw %.0f takes it back)\n", id, id)
			return
		}
		if list, ok := result["notified"].([]any); ok && len(list) == 0 && !broadcast && taskArg == "" && replyArg == "" && assigned == nil {
			fmt.Fprintln(os.Stderr, postReachedNoOne(message)) // posted, but nobody was told (#11441): a name that is no member of the team
		}
		if rest, ok := result["asleep"].([]any); ok { // a recipient that will not read it now (#13189): said at once, not found out later
			for _, r := range rest {
				if m, ok := r.(map[string]any); ok {
					if note, _ := m["note"].(string); note != "" {
						fmt.Printf("  Note: %s\n", clitext.Clean(note))
					}
				}
			}
		}
		if note, _ := result["not_in_needs_you"].(string); note != "" { // a post that waits on the Operator without --ask (#15304)
			fmt.Printf("  Note: %s\n", clitext.Clean(note))
		}
		if note, _ := result["already_in_review"].(string); note != "" { // the file this ask links is already a review item (#25244): the post stands
			fmt.Printf("  Warning: %s\n", clitext.Clean(strings.ReplaceAll(note, "<id>", fmt.Sprintf("%.0f", id))))
		}
		if a, ok := result["ask"].(map[string]any); ok {
			fmt.Printf("  A question to %s: open until each has answered (they answer with  coral-board post --reply-to %.0f \"...\"  or a post that @mentions you).\n", joinAnyStrings(a["to"]), id)
		}
		if ask {
			fmt.Println("  For a yes/no question to the Operator, use post --ask --yes-no: Approve sends Yes and Deny sends No. Other choices need explicit --button labels or a written reply.")
		}
		fmt.Printf("Message #%.0f posted to '%s'\n", id, st.Project) // last, so a '| tail -1' still shows the post went through (#16135)
	} else {
		fmt.Fprintln(os.Stderr, "Error: Coral accepted the request but returned no message id")
		clierr.Exit1()
	}
}

// readArgs is a read command line: one message by id, the newest N, or the unread (all of them with --all), as
// text or one JSON object per line.
type readArgs struct {
	messageID       int
	useLast         bool
	lastN           int
	readAll, asJSON bool
}

// parseReadArgs reads read's flags anywhere on the command line: --id N, --last N, --all (-a), --json. A later flag
// overrides an earlier one, and a value that is not a number leaves what it had (0), as fmt.Sscanf does.
func parseReadArgs(args []string) readArgs {
	var r readArgs
	for i := range args {
		if v, ok := optionValue(args, i, "--id"); ok {
			fmt.Sscanf(v, "%d", &r.messageID)
		}
	}
	for i := range args {
		if v, ok := optionValue(args, i, "--last"); ok {
			r.useLast = true
			fmt.Sscanf(v, "%d", &r.lastN)
		}
	}
	for _, arg := range args {
		if arg == "--all" || arg == "-a" {
			r.readAll = true
		}
		if arg == "--json" {
			r.asJSON = true
		}
	}
	return r
}

// optionValue is the value of the option args[i] names (--last N or --last=N), if args[i] is that option.
func optionValue(args []string, i int, name string) (string, bool) {
	if args[i] == name && i+1 < len(args) {
		return args[i+1], true
	}
	if v, ok := strings.CutPrefix(args[i], name+"="); ok {
		return v, true
	}
	return "", false
}

// readPath is the request for r on project: the message by id, the newest N, or the subscriber's unread (50; all of
// them, read or not, with --all).
func readPath(r readArgs, project, subscriberID string) string {
	switch {
	case r.messageID > 0:
		return fmt.Sprintf("/%s/messages/all?id=%d", url.PathEscape(project), r.messageID)
	case r.useLast:
		return fmt.Sprintf("/%s/messages/all?limit=%d", url.PathEscape(project), r.lastN)
	case r.readAll:
		return fmt.Sprintf("/%s/messages?subscriber_id=%s&limit=50&all=true", url.PathEscape(project), url.QueryEscape(subscriberID))
	}
	return fmt.Sprintf("/%s/messages?subscriber_id=%s&limit=50", url.PathEscape(project), url.QueryEscape(subscriberID))
}

func cmdRead() {
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board.")
		clierr.Exit1()
	}
	r := parseReadArgs(os.Args)
	subscriberID := resolveSubscriberID()
	data, err := getBoard(readPath(r, st.Project, subscriberID))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		var cut *clihttp.ReplyError
		if errors.As(err, &cut) && !r.useLast && r.messageID == 0 && !r.readAll { // the server moves the read position before it answers
			fmt.Fprintln(os.Stderr, "Some messages may be marked read that you have not seen: run 'coral-board read --last 50'.")
		}
		clierr.Exit1()
	}
	var messages []map[string]any
	json.Unmarshal(data, &messages)

	if len(messages) == 0 {
		if r.messageID > 0 {
			fmt.Fprintf(os.Stderr, "Message #%d not found.\n", r.messageID)
			clierr.Exit1()
		}
		if boardPaused {
			fmt.Printf("This board is paused: no messages are delivered until it is resumed (the Operator resumes it from the dashboard). Nothing was marked read.\n")
			return
		}
		fmt.Println("No new messages.")
		if !r.asJSON {
			goalsNoticeOnRead(st)
		}
		return
	}
	// --json: one message object per line, exactly as the server returned it (scripts read
	// subscriber_id from it, which the text form doesn't show; #3487).
	if r.asJSON {
		for _, m := range messages {
			line, _ := json.Marshal(m)
			fmt.Println(string(line))
		}
		return
	}
	printMessages(messages)
	if r.useLast && r.messageID == 0 {
		markSkippedRead(st.Project, subscriberID, messages)
	}
	if r.messageID == 0 {
		goalsNoticeOnRead(st)
	}
}

const (
	defaultGoalsRemindMin    = 30
	goalsChangeBurstCooldown = 2 * time.Minute
)

// boardNow is injectable for tests of time-paced read reminders (#28338).
var boardNow = time.Now

// goalsNoticeOnRead tells an agent about the board's open goals on read (#7296, #28338):
//   - On first read (no GoalsPrintedAt yet): prints once and records GoalsDigest + GoalsPrintedAt.
//   - When open goals change (added, closed, reopened, edited — tracked via GoalsDigest, falling
//     back to Seq for older servers): prints immediately, with a 2-minute burst cooldown if multiple
//     goal changes arrive back-to-back (keeping the last printed digest so a read after the cooldown
//     catches up).
//   - When open goals are unchanged (including when board_goal_meta.seq moves due to routine task
//     transitions): re-prints at most once per team goals_remind_min (default 30 min; never if 0).
func goalsNoticeOnRead(st *boardState) {
	goalsNoticeOnReadTo(st, os.Stdout)
}

func goalsNoticeOnReadTo(st *boardState, w io.Writer) {
	page, ok := openGoalsPage(st.Project, 9)
	if !ok {
		return
	}
	if len(page.Goals) == 0 {
		if st.GoalsDigest != "" || st.GoalsSeq != page.Seq {
			st.GoalsDigest = ""
			st.GoalsSeq = page.Seq
			saveState(st)
		}
		return
	}

	now := boardNow().UTC()
	remindMin := defaultGoalsRemindMin
	if page.GoalsRemindMin != nil && *page.GoalsRemindMin >= 0 {
		remindMin = *page.GoalsRemindMin
	}

	lastPrinted, hasPrinted := parseRFC3339(st.GoalsPrintedAt)
	if !hasPrinted {
		printGoalBriefingTo(w, page.Goals)
		st.GoalsSeq = page.Seq
		st.GoalsDigest = page.GoalsDigest
		st.GoalsPrintedAt = now.Format(time.RFC3339)
		saveState(st)
		return
	}

	var goalsChanged bool
	if page.GoalsDigest != "" {
		goalsChanged = page.GoalsDigest != st.GoalsDigest
	} else {
		goalsChanged = page.Seq != st.GoalsSeq
	}

	if goalsChanged {
		if lastChange, ok := parseRFC3339(st.GoalsChangePrintedAt); ok {
			if since := now.Sub(lastChange); since >= 0 && since < goalsChangeBurstCooldown {
				return
			}
		}
		printGoalBriefingTo(w, page.Goals)
		st.GoalsSeq = page.Seq
		st.GoalsDigest = page.GoalsDigest
		ts := now.Format(time.RFC3339)
		st.GoalsPrintedAt = ts
		st.GoalsChangePrintedAt = ts
		saveState(st)
		return
	}

	if remindMin == 0 {
		return
	}
	if since := now.Sub(lastPrinted); since >= 0 && since < time.Duration(remindMin)*time.Minute {
		return
	}
	printGoalBriefingTo(w, page.Goals)
	st.GoalsSeq = page.Seq
	st.GoalsDigest = page.GoalsDigest
	st.GoalsPrintedAt = now.Format(time.RFC3339)
	saveState(st)
}

func parseRFC3339(s string) (time.Time, bool) {
	if s == "" {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

// printMessages prints each message as "[YYYY-MM-DDTHH:MM] role: content" (the poster's title, else its id).
func printMessages(messages []map[string]any) {
	for _, m := range messages {
		ts, _ := m["created_at"].(string)
		if len(ts) > 16 {
			ts = ts[:16]
		}
		role, _ := m["job_title"].(string)
		if role == "" {
			role, _ = m["subscriber_id"].(string)
		}
		content, _ := m["content"].(string)
		fmt.Printf("[%s] %s: %s\n", ts, role, content)
		printOperatorDecision(m)
		printAskLines(m)
		if line, _ := m["reply_with"].(string); line != "" { // a message from another board: how to answer it, as the server built it (#9054)
			fmt.Printf("  (%s)\n", clitext.Clean(line))
		}
		if n, ok := m["task_id"].(float64); ok && n > 0 { // a person's reply on a task (#7703): say how the answer reaches the person
			fmt.Printf("  (a reply on task #%.0f: answer it on the task with  coral-board post --task %.0f \"...\")\n", n, n)
		}
	}
}

// markSkippedRead: --last shows the newest messages rather than reading in order; it marks the board read up to them
// so the unread count (and the nudges about it) covers only what arrives next, and says what was passed over.
func markSkippedRead(project, subscriberID string, messages []map[string]any) {
	var fromID, throughID float64
	for _, m := range messages {
		id, _ := m["id"].(float64)
		if fromID == 0 || id < fromID {
			fromID = id
		}
		if id > throughID {
			throughID = id
		}
	}
	result, _, err := apiCall("POST", "/"+url.PathEscape(project)+"/messages/mark-read", map[string]any{
		"subscriber_id": subscriberID,
		"through_id":    int64(throughID),
		"from_id":       int64(fromID),
	})
	if err != nil {
		return
	}
	if n, _ := result["skipped"].(float64); n > 0 {
		first, _ := result["first_skipped_id"].(float64)
		last, _ := result["last_skipped_id"].(float64)
		plural := "s"
		if n == 1 {
			plural = ""
		}
		fmt.Printf("\n(%.0f earlier unread message%s, #%.0f–#%.0f, skipped and marked read. Read one with: coral-board read --id <id>)\n", n, plural, first, last)
	}
}

func cmdPeek() {
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board.")
		clierr.Exit1()
	}

	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board peek \"<agent-name>\" [--lines N]")
		clierr.Exit1()
	}

	target := os.Args[2]
	lines := 30
	for i, arg := range os.Args {
		if arg == "--lines" && i+1 < len(os.Args) {
			fmt.Sscanf(os.Args[i+1], "%d", &lines)
		}
	}

	subscriberID := resolveSubscriberID()
	path := fmt.Sprintf("/%s/peek?target=%s&subscriber_id=%s&lines=%d",
		url.PathEscape(st.Project), url.QueryEscape(target), url.QueryEscape(subscriberID), lines)

	wait := clierr.Timeout(10 * time.Second)
	resp, err := (&http.Client{Timeout: wait}).Get(serverURL + "/api/board" + path)
	if err != nil {
		fmt.Fprintln(os.Stderr, clierr.CannotReach(redactedServerURL(), err, wait))
		clierr.Exit1()
	}
	defer resp.Body.Close()

	data, err := clihttp.ReadJSON(resp, rawOutput, clihttp.MaxReply)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}

	if resp.StatusCode == http.StatusForbidden {
		var errResp map[string]string
		json.Unmarshal(data, &errResp)
		fmt.Fprintf(os.Stderr, "Permission denied: %s\n", errResp["error"])
		clierr.Exit1()
	}
	if resp.StatusCode != http.StatusOK {
		var errResp map[string]string
		json.Unmarshal(data, &errResp)
		fmt.Fprintf(os.Stderr, "Error: %s\n", errResp["error"])
		clierr.Exit1()
	}

	var result map[string]any
	json.Unmarshal(data, &result)
	output, _ := result["output"].(string)
	if output == "" {
		fmt.Println("(no output captured)")
	} else {
		fmt.Print(output)
	}
}

func cmdCheck() {
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board.")
		clierr.Exit1()
	}
	subscriberID := resolveSubscriberID()
	result, status, err := apiCall("GET", fmt.Sprintf("/%s/messages/check?subscriber_id=%s", url.PathEscape(st.Project), url.QueryEscape(subscriberID)), nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if e := serverError(status, result); e != nil {
		fmt.Fprintln(os.Stderr, e)
		clierr.Exit1()
	}
	unread, _ := result["unread"].(float64)

	quiet := false
	for _, arg := range os.Args {
		if arg == "--quiet" {
			quiet = true
		}
	}
	if quiet {
		fmt.Printf("%.0f\n", unread)
	} else {
		fmt.Printf("%.0f unread message(s) on '%s'\n", unread, st.Project)
		if paused, _ := result["paused"].(bool); paused {
			fmt.Println("This board is paused: read delivers none of them until it is resumed (the Operator resumes it from the dashboard).")
		}
	}
}

func cmdProjects() {
	data, err := getBoard("/projects")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	var projects []map[string]any
	json.Unmarshal(data, &projects)

	st := loadState()
	for _, p := range projects {
		name, _ := p["project"].(string)
		marker := "  "
		if st != nil && st.Project == name {
			marker = "* "
		}
		subs, _ := p["subscriber_count"].(float64)
		msgs, _ := p["message_count"].(float64)
		fmt.Printf("%s%s (%0.f subscribers, %0.f messages)\n", marker, name, subs, msgs)
	}
}

func cmdSubscribers() {
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board.")
		clierr.Exit1()
	}

	data, err := getBoard("/" + url.PathEscape(st.Project) + "/subscribers")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	var subs []map[string]any
	json.Unmarshal(data, &subs)

	subscriberID := resolveSubscriberID()
	for _, s := range subs {
		role, _ := s["job_title"].(string)
		sid, _ := s["subscriber_id"].(string)
		marker := ""
		if sid == subscriberID {
			marker = " (you)"
		}
		fmt.Printf("  %s (%s)%s\n", role, sid, marker)
	}
}

func cmdLeave() {
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board.")
		clierr.Exit1()
	}
	subscriberID := resolveSubscriberID()
	result, status, err := apiCall("DELETE", "/"+url.PathEscape(st.Project)+"/subscribe", map[string]string{
		"subscriber_id": subscriberID,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if e := serverError(status, result); e != nil {
		fmt.Fprintln(os.Stderr, e)
		clierr.Exit1()
	}
	deleteState()
	fmt.Printf("Left '%s'\n", st.Project)
}

func cmdDelete() {
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board.")
		clierr.Exit1()
	}
	result, status, err := apiCall("DELETE", "/"+url.PathEscape(st.Project), nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if e := serverError(status, result); e != nil {
		fmt.Fprintln(os.Stderr, e)
		clierr.Exit1()
	}
	deleteState()
	fmt.Printf("Deleted board '%s'\n", st.Project)
}

// joinAnyStrings is a JSON array of names as "A, B", each without terminal controls.
func joinAnyStrings(v any) string {
	list, _ := v.([]any)
	var names []string
	for _, x := range list {
		if s, ok := x.(string); ok && s != "" {
			names = append(names, clitext.CleanName(s))
		}
	}
	return strings.Join(names, ", ")
}

// printAskLines says under a message that it is a question (post --ask, #7794) or an answer to one. The message's id is only shown here: it is what answers it (--reply-to).
func printAskLines(m map[string]any) {
	id, _ := m["id"].(float64)
	if ask, ok := m["ask"].(map[string]any); ok {
		open := joinAnyStrings(ask["open"])
		me := resolveSubscriberID()
		owing := false
		if list, ok := ask["open"].([]any); ok {
			for _, x := range list {
				if s, _ := x.(string); s != "" && strings.EqualFold(s, me) {
					owing = true
				}
			}
		}
		switch {
		case owing:
			fmt.Printf("  (a question for you, message #%.0f, with no answer from you yet: answer it with  coral-board post --reply-to %.0f \"...\")\n", id, id)
		case open == "":
			fmt.Printf("  (a question, message #%.0f: answered)\n", id)
		default:
			fmt.Printf("  (a question, message #%.0f: waiting on %s)\n", id, open)
		}
	}
	if to, ok := m["reply_to"].(float64); ok && to > 0 {
		fmt.Printf("  (a reply to message #%.0f)\n", to)
	}
}

// postMention is an @Name in a post: an @ that starts a word (not the middle of an address) and is followed by a name's first character.
var postMention = regexp.MustCompile(`(?:^|[^A-Za-z0-9_@.])@[A-Za-z0-9]`)

// postNotifiesSomeone says whether the post reaches anyone: it @mentions a name, or it is an answer on a task or to a message, or it makes a task for someone.
func postNotifiesSomeone(message, taskArg, replyArg string, assigns bool) bool {
	return assigns || strings.TrimSpace(taskArg) != "" || strings.TrimSpace(replyArg) != "" || postMention.MatchString(message)
}

// taskRef is a task number the post names (#12).
var taskRef = regexp.MustCompile(`(?:^|[^A-Za-z0-9&])#(\d{1,9})\b`)

// postNotifiesNobody is the refusal, with a suggestion when the text names a task: the people it belongs to (its assignee, else its creator, never the poster) are the ones a result of it is for.
func postNotifiesNobody(st *boardState, message, poster string) string {
	msg := "Error: this post notifies nobody: add @Name, --to, or --task"
	seen := map[string]bool{strings.ToLower(poster): true}
	var names []string
	for _, m := range taskRef.FindAllStringSubmatch(message, 3) {
		task, status, err := apiCall("GET", "/"+url.PathEscape(st.Project)+"/tasks/"+m[1], nil)
		if err != nil || status != 200 {
			continue
		}
		if inner, ok := task["task"].(map[string]any); ok {
			task = inner
		}
		for _, k := range []string{"assigned_to", "created_by"} {
			name, _ := task[k].(string)
			if name = strings.TrimSpace(name); name != "" && !seen[strings.ToLower(name)] && clitext.Clean(name) == name {
				seen[strings.ToLower(name)] = true
				names = append(names, "@"+name)
				break // the assignee, else the creator
			}
		}
	}
	if len(names) > 0 {
		msg += ". The text names a task: did you mean " + strings.Join(names, " ") + "?"
	}
	return msg
}

// postReachedNoOne is the warning for a post the server stored that notifies nobody: its @words name no member of the team.
func postReachedNoOne(message string) string {
	var names []string
	for _, m := range postMentionWord.FindAllString(message, 3) {
		names = append(names, strings.TrimLeft(m, " \t\n([,;:\"'"))
	}
	which := ""
	if len(names) > 0 {
		which = " (" + strings.Join(names, ", ") + " is no member of this team)"
	}
	return "Warning: this post reached no one" + which + ": add @Name for a member, or the handoff stalls."
}

// postMentionWord is an @word as the text writes it.
var postMentionWord = regexp.MustCompile(`(?:^|[^A-Za-z0-9_@.])@[A-Za-z0-9][A-Za-z0-9_-]*`)
