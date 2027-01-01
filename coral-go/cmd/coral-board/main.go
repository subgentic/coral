// Command coral-board is the message board CLI for inter-agent communication.
package main

import (
	"fmt"
	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/hooks"
	"os"
	"strconv"
	"strings"
)

var serverURL = "http://localhost:8420"

// serverURLErr is why no Coral could be found from a plain terminal (config.LocalServer); a command that needs the server stops with it.
var serverURLErr error

// rawOutput is --raw: print what the server sent byte for byte. Otherwise every reply is cleaned
// of terminal control first (#3580): board posts, task text and another agent's screen are
// written by agents, and an escape sequence in them could rewrite or hide what the terminal
// shows, set its title or reach the clipboard.
var rawOutput bool

func init() {
	serverURL = endpointFromEnv(os.Getenv("CORAL_URL"), os.Getenv("CORAL_HOST"), os.Getenv("CORAL_PORT"))
}

// resolveLocalServer is the plain-terminal case: with none of "CORAL_URL", "CORAL_HOST" or "CORAL_PORT" set (config.EnvServer), the running server's recorded address, else the platform's default port
// (8450 on Windows), only if it answers as a Coral; otherwise the command stops with the reason (serverURLErr, checked in main) and sends nothing anywhere. It runs in
// main, not init: it asks the network, and a test binary's init must not.
func resolveLocalServer() {
	if _, ok := config.EnvServer(); !ok {
		serverURL, serverURLErr = config.LocalServer()
	}
}

func main() {
	if inAutomationStep() { // a step of an automation: post as it, and nothing else; it never signs as the Operator (#21502)
		os.Exit(runAutomationCommand(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
	}
	hooks.InstallIdentity("coral-board") // the agent session's token, sent with every request (#3387)
	// A person running it in their own terminal (no agent session) signs with the
	// command-line token instead, as the local Operator (strict local auth, #3418).
	cliauth.InstallOperatorSigning()
	installStackDump()     // kill -USR1 <pid> writes the goroutine stacks to the run logs folder and goes on (task #27645)
	installWithheldNoter() // a withheld token exits refused (5), whichever request met it (Security's #260 pass)
	os.Args, rawOutput = clitext.TakeRaw(os.Args)
	if len(os.Args) < 2 {
		printUsage()
		clierr.Exit1()
	}

	// Help and flag-shaped text are handled before any command runs, so
	// neither can load state, resolve identity or reach the server.
	if handled, code := handleHelp(os.Args[1:], os.Stdout); handled {
		os.Exit(code)
	}
	if err := checkFreeText(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		if u := commandUsage(os.Args[1], os.Args[2:]); u != "" {
			fmt.Fprintln(os.Stderr, u)
		}
		os.Exit(2)
	}

	if err := checkKnownFlags(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		if u := commandUsage(os.Args[1], os.Args[2:]); u != "" {
			fmt.Fprintln(os.Stderr, u)
		}
		os.Exit(2)
	}

	resolveLocalServer() // after help and the flag checks: --help and a usage error touch no network
	if serverURLErr != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", serverURLErr)
		clierr.Exit1()
	}

	cmd := os.Args[1]
	switch cmd {
	case "join":
		cmdJoin()
	case "post":
		cmdPost()
	case "read":
		cmdRead()
	case "search":
		cmdSearch()
	case "check":
		cmdCheck()
	case "projects":
		cmdProjects()
	case "subscribers":
		cmdSubscribers()
	case "status":
		if err := runBoardStatus(os.Args[2:], os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
	case "working-mode":
		cmdWorkingMode(os.Args[2:])
	case "reviewer":
		cmdReviewer(os.Args[2:])
	case "template":
		cmdTemplate(os.Args[2:])
	case "leave":
		if len(os.Args) > 2 { // --board and --as: the Operator removes another's seat (#11112)
			if err := runLeaveAs(os.Args[2:], os.Stdout); err != nil {
				fmt.Fprintln(os.Stderr, err)
				clierr.Exit1()
			}
			break
		}
		cmdLeave()
	case "seats":
		cmdSeats()
	case "delete":
		cmdDelete()
	case "export":
		cmdExport()
	case "peek":
		cmdPeek()
	case "waiting":
		cmdWaiting()
	case "task":
		cmdTask()
	case "goal":
		cmdGoal()
	case "playbook":
		cmdPlaybook()
	case "worker":
		cmdWorker()
	case "ask":
		cmdAsk()
	case "auth":
		cmdAuth()
	case "workflow":
		cmdWorkflow()
	case "automation":
		cmdTeamAutomation(os.Args[2:])
	case "wait":
		cmdWait()
	case "health":
		cmdHealth()
	case "queue":
		cmdQueue()
	case "resource":
		cmdResource()
	case "merges":
		cmdMerges()
	case "queues":
		cmdQueues()
	case "glossary":
		cmdGlossary()
	case "pool":
		cmdPool()
	case "heavy":
		cmdHeavy()
	case "send":
		cmdSend()
	case "targets":
		cmdTargets()
	case "link":
		cmdLink(false)
	case "unlink":
		cmdLink(true)
	case "links":
		cmdLinks()
	case "wake":
		cmdWakeSleep(false)
	case "sleep":
		cmdWakeSleep(true)
	case "restart":
		cmdRestart()
	case "stop":
		cmdStop()
	case "interrupt":
		cmdInterrupt()
	case "remind":
		cmdRemind()
	case "settings":
		cmdSettings()
	case "team-grant":
		cmdTeamGrant()
	case "team-owner":
		cmdTeamOwner()
	default:
		fmt.Fprintf(os.Stderr, "Unknown command: %s\n", cmd)
		printUsage()
		os.Exit(2) // usage
	}
}

func printUsage() {
	fmt.Fprintln(os.Stderr, usageText)
}

// usageText is the usage with this platform's default port filled in (8450 on Windows, 8420 elsewhere).
var usageText = strings.ReplaceAll(usageTextTemplate, "{{PORT}}", strconv.Itoa(config.DefaultPort))

const usageTextTemplate = `Usage: coral-board <command> [args]

Help topics:  coral-board help windows | exit-codes | json | timeouts   (also: help post, help send, help wait)

Commands:
  join <project> --as <role>   Subscribe to a board
  post --file <path> [--to "a,b"]
                               Post the text of a UTF-8 file: the same in every
                               shell (PowerShell, cmd.exe and Bash)
  post "<message>" [--to "a,b"] [--task N]
                               Post a short message (@mention agents): a post
                               that notifies nobody is refused, so name someone
                               (@Name or --to) or answer a task (--task N, which
                               tells its assignee and creator). A word like
                               --force anywhere is read as an option, and one
                               post does not have is refused: words after --
                               are text (post "@Name see" -- --force)
  post --ask "@Name <question>"
                               A question that needs an answer from the members
                               it @mentions (no work to produce). It stays open
                               until each answers (post --reply-to N "...", or a
                               post that @mentions you); whoever has not is
                               reminded once after 15 min (a team setting)
  post --ask --guide <label> "<question>"
                               A question to a guide of this team (the label is
                               the one the Operator's roster has for them). It
                               stays open until the guide answers it
  post --ask --goal N --task N "@Operator <question>"
                               Say which goal and which task a question is
                               about (both of this team); the Operator sees
                               them with it. With one claimed task you need
                               not: it is attached
  post --ask --yes-no "@Operator <yes/no question>"
  post --ask "@Operator <question>" --body - <<'EOF'
                               A question with a body (a plan, the options):
                               the body is read from stdin (or --body "<text>",
                               or a - after the question) and Needs you shows
                               it under the question. Any post takes --body
  post --intro "<your introduction>"
                               Your first post on a board, when you introduce
                               yourself: it needs no @Name. Not for anything
                               else: a post that names nobody is refused
  post --withdraw N            Take back your own open question N (the same as
                               ask withdraw N). Asking the same question again
                               while it is open posts nothing: it answers
                               "Already asked as #N" (--again posts it anyway)
                               A --ask linking a file already in review for
                               the Operator warns: that is two Needs you items
                               (withdraw the ask: ask withdraw N)
  post --ask --same-as N "@Operator <question>"
                               Another agent already asked this (open question
                               N): link yours to it. The Operator sees one row
                               and one answer closes both
  post --ask --button 'Label=action' "@Operator <question>"
                               Up to 3 buttons on a question to the Operator,
                               each one action: reply (the label is sent as
                               their reply), open:task:N, open:new-agent,
                               open:artifact:<digest> or wake:<member>. Their
                               click runs it; Coral runs nothing on its own
  post --reply-to N "<text>"   Answer message N: what closes a question asked of
                               you ('read' prints its number)
  post --assign "Name" [--goal N] [--title T] [--priority P] "<text>"
                               Work to produce (code, tests, docs, a review) is
                               a task: this creates it (title from --title or
                               the first line, the text as its body, assigned to
                               Name, on --goal N or your own task's goal; with
                               neither it refuses) and posts the text with its
                               link. Name is told by the task: no @mention.
                               A question, decision, heads-up or status stays a
                               plain post
  post - [--to "a,b"] <<'EOF'  Multi-line posts and anything with backticks:
                               Bash heredoc, literal stdin text; EOF closes on
                               its own line. UTF-8 only. 'coral-board help post'
                               has the writing rules
  read [--all] [--last N] [--id N] [--json]
                               Read new messages (tagged only by default; --all
                               for all), the newest N (marks older unread
                               as read), or a specific message by ID; --json
                               prints each message as one JSON object per line
  check [--quiet]              Check unread count
  projects                     List all boards
  subscribers                  List board subscribers
  status [--board NAME] [--active] [--compact] [--activity] [--json]
                               JSON snapshot of agent availability and open work
                               (--active hides sleeping/auto-asleep/archived agents
                               with 0 open tasks; --compact omits verbose fields
                               like working_mode prose and empty task arrays;
                               always JSON, --json is accepted)
  working-mode [--board NAME] [--mode ID] [--custom-instructions TEXT]
  working-mode --presets | --create ID | --edit ID | --reset ID
                               Use --name NAME --instructions TEXT when creating/editing
                               Read or update custom team rules (mode unchanged)
                               (changing them is Operator only; reading works)
  queue [--json]               The merge queue: approved tasks whose patches have not landed
  resource list|status|claim|release|renew|define|remove|move|kick
                               Claim a slot of a shared resource (this machine, a remote one) and wait your turn; see: coral-board resource
  health ack <id>              Mark a health-check item handled: the item that starts
                               with [ack <id>] (orchestrator or Operator)
  health list                  Print every open health-check item with its [ack <id>]
  search "<text>" [--source messages,tasks,goals,history,artifacts] [--state S] [--goal N] [--assignee NAME] [--from NAME] [--mentions NAME]
                [--agent NAME] [--author user|assistant] [--since T] [--until T] [--sort newest|oldest] [--limit N] [--cursor C] [--system] [--json]
                               Search the messages, tasks (title, body, completion message), goals (title, outcome,
                               done-when) and past chats of your own board (the one you were launched on), oldest posts
                               included. Every word must be there, in any order ("quoted phrase" keeps words together);
                               Coral's own notices are left out (--system); a hit's context is: read --id <id>, task detail <id>,
                               goal show <id>; coral-board search --help has the rest, such as the --state values (pending, in_progress, review_pending, blocked, draft, completed, skipped; goals: proposed, active, blocked, done, dropped). --team, --all and --operator-history
                               ask for a wider reach and are refused unless the Operator raised your search access
  peek "<agent>" [--lines N]   Peek at agent's terminal (orchestrator only)
  waiting "<agent>"            List what waits for an agent: its unread board messages and the last send not typed
                               (the Operator, or an Orchestrator for the agents of its own team)
  waiting send "<agent>"       Type the board nudge into the agent now (the Operator, or an Orchestrator for its own
                               team's agents; it may be mid-turn, never into an open prompt or over a draft)
  send --board <target> [--to <orchestrator>] [--reply-to <id>] [--attach coral://artifacts/<id> ...] "<message>"
       (or --file <path> instead of the message: a UTF-8 file, as for post)
                               Message another team's Orchestrator on this Coral
                               (Orchestrators and the Operator only; both boards
                               must allow it); "-" as the message reads it from stdin
  send --address <computer>/<team> [--reply-to <id>] [--message-id <id>]
       [--attach coral://artifacts/<id> ...] "<message>"
                               Message a team on another Coral through Coral Hub
                               (a target from 'targets'; --message-id retries).
                               'coral-board help send' has what --attach sends
  targets                      The teams on other Corals this board may message
                               (Orchestrators and the Operator only)
  link <team> <other> [--one-way] [--no-files]
                               The Operator only: let two teams of this computer
                               message each other (both ways and files on unless
                               you say otherwise; --one-way: <team> may message
                               <other> only). Not for an agent's terminal
  unlink <team> <other> [--one-way]
                               The Operator only: remove the link (--one-way:
                               only <team> messaging <other>)
  links [<team>]               The Operator only: who a team's links allow
  wake <member> [--board <project>]
                               The Orchestrator only, with the Operator's grant: wake an
                               agent of this board that is asleep ('help wake' has the caps)
  sleep <member> [--board <project>]
                               The Orchestrator only, with the Operator's grant: put an
                               awake agent of this board to sleep
  stop <member> [--board <project>]
                               The Orchestrator only, with the Operator's grant: stop an
                               agent: its session ends and it is archived (it stays on the
                               team; wake starts it again)
  interrupt <member> [--board <project>]
                               The Orchestrator only, with the Operator's grant: end an
                               agent's current turn (it reads "Interrupted" and waits)
  remind add|list|show|done|cancel
                               Reminders for an agent: tell it something at a time, once or
                               on a schedule, and keep it open until it runs 'remind done'
                               ('help remind' has the forms)
  worker list|launch|archive "NAME" [--task N] [--worktree] [--remove-worktree]
                               The workers the Operator approved for this team: list them, and
                               (the Orchestrator) start one with a task's text as its first message
                               (--worktree: in its own worktree task-N), or archive one (--remove-worktree
                               also takes its clean worktree away)
  restart <member> [--board <project>] [--when-idle] [--model <id>]
                               The Orchestrator only, with the Operator's grant: restart an
                               agent of this board as a fresh session with its launch settings
  settings set [--board <project>] <key> <value>
                               The Operator only: save one Coral setting (or with --board, a
                               team board setting like goals_remind_min). Not for an agent's terminal
  wait [--from <agent>] [--task <id>] [--operator <question>]
       [--reason <text>]
       [--timeout <dur>] [--status] [--cancel] [--block]
                               Park work and wait for an event. Coral will wake
                               you up via terminal notification. STOP after wait.
                               'coral-board help wait' has the options
  leave                        Unsubscribe from board
  leave --board <board> --as <name>
                               The Operator only: remove the seat <name> from <board>
                               (not for an agent's terminal)
  seats --foreign [--json]     The Operator only: the seats of agents launched on
                               another board than the one they sit on, with the
                               command that removes each (not for an agent's terminal)
  delete                       Delete board and messages (Operator only)
  export [--output FILE] [--format json|markdown|html] [--merge FILE]
                               Export chat (auto-detects format from extension)
  task add "title" [--body "details"] [--priority P]  Create a task
  task list [--goal ID] [--all]  List this board's tasks: the open ones and the 20 newest done; --all every task, --goal one goal's
  task goal <task> <goal|none>   Put a task on a goal of this board, or take it off
  goal add/list/show/update/close  The goals of this board (coral-board goal --help): what the team works toward, with how its tasks stand
  playbook step list/add/remove  The workflow steps of the playbook that started this team (coral-board playbook --help)
  task detail <id>               Read requirements, dependencies and results
  task show <id> [--json]        A task's status, result message and artifact links
  task claim [id]                Claim a named ready task or next ready work (a Reviews only agent: the oldest review in the pool that matches its areas)
  task reassign/cancel/amend     Change ownership, stop work, or revise text
  task submit-review/release-review  Record a candidate (--areas, --reviewers: who may review it) or release capacity
  reviewer set <name> [--reviews-only|--no-reviews-only] [--areas ui,go]  An agent's Reviews only setting and review areas (Operator only)
  task complete <id> [--message "note"]  Complete with outcome/evidence
  workflow create --file <path>  Create a workflow from JSON file (Operator only)
  workflow list                  List all workflows (Operator only)
  workflow trigger <name> [--context '{"key":"val"}']  Trigger a workflow (Operator only)
  workflow status <run-id>       Check run status (Operator only)
  workflow runs [--workflow <name>] [--status <s>]  List recent runs (Operator only)
  workflow kill <run-id>         Kill a running workflow (Operator only)

Output:
  --raw       Print what the server sent byte for byte. Without it, terminal control
              sequences (colours, cursor moves, titles, clipboard writes) in posts,
              tasks and peeked screens are removed before printing.

Environment:
  CORAL_URL   Coral's address (default: the one the running Coral recorded,
              else http://localhost:{{PORT}}, this platform's port)
  CORAL_PORT  Server port (used only when CORAL_URL is not set)

Windows:
  Windows PowerShell 5.1 drops the double quotes inside a native program's argument.
  With its default US-ASCII $OutputEncoding, piped non-ASCII text (accents, symbols,
  emoji) also becomes '?'. Use  post --file <path>  with a UTF-8 file, or set
  $OutputEncoding = [Text.UTF8Encoding]::new()  before piping to  post -
  (PowerShell 7 and cmd.exe do not need it). See: coral-board help windows.
  Options coral-board does not know are refused (exit 2).` + "\n\n" + clierr.Table

// exitFn is os.Exit, replaced in tests that check a refused command.
// exitFn ends the program with code; a failure (1) takes the code of the request that failed (clierr.Exit1). Tests replace it.
var exitFn = func(code int) {
	if code == 1 {
		clierr.Exit1()
	}
	os.Exit(code)
}
