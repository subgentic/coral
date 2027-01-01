package main

import (
	"fmt"
	"io"
	"slices"
	"strings"

	"github.com/subgentic/coral/internal/clihelp"
)

// commands are the top-level commands main dispatches.
var commands = map[string]bool{
	"join": true, "post": true, "read": true, "check": true, "projects": true,
	"subscribers": true, "status": true, "working-mode": true, "leave": true,
	"delete": true, "export": true, "peek": true, "waiting": true, "task": true, "workflow": true, "automation": true,
	"wait": true, "send": true, "targets": true, "health": true, "link": true, "unlink": true, "links": true,
	"queue": true, "merges": true, "queues": true, "glossary": true, "pool": true, "resource": true, "heavy": true, "goal": true, "playbook": true, "ask": true, "auth": true, "reviewer": true, "template": true, "seats": true, "settings": true, "team-grant": true, "team-owner": true, "wake": true, "sleep": true, "stop": true, "interrupt": true, "restart": true, "remind": true, "search": true, "worker": true,
}

// textFlags take free text that is sent to the server.
var textFlags = map[string]bool{
	"message": true, "reason": true, "body": true, "instructions": true,
	"custom-instructions": true, "note": true, "workflow-instructions": true,
	// Board goals (#7116): the free-text options of coral-board goal.
	"title": true, "outcome": true, "done-when": true, "blocked-on": true,
}

// handleHelp prints usage when args ask for it: "--help", "-h" or "help" as
// the command, or a help flag as any argument of a known command (also
// "task help" and "workflow help"). It reports whether it handled args and
// the exit code.
func handleHelp(args []string, w io.Writer) (bool, int) {
	if len(args) == 0 {
		return false, 0
	}
	cmd, rest := args[0], args[1:]
	usage := func(name string) string {
		if commands[name] {
			return commandUsage(name, nil)
		}
		return ""
	}
	if cmd == "help" && len(rest) > 0 && !clihelp.IsHelpArg(rest[0]) && clihelp.HelpAreas("coral-board", boardOther, rest[0], boardAreas, usage, w) {
		return true, 0
	}
	if cmd == "help" && len(rest) > 0 && !clihelp.IsHelpArg(rest[0]) {
		return true, clihelp.HelpTopic("coral-board", rest[0], w, func(name string) string {
			if commands[name] {
				return commandUsage(name, nil)
			}
			return ""
		})
	}
	if clihelp.IsHelpArg(cmd) || cmd == "help" {
		fmt.Fprint(w, clihelp.Overview("coral-board", boardOther, boardAreas), "\n", usageText, "\n") // the overview first (#20399), then every command
		return true, 0
	}
	subHelp := (cmd == "task" || cmd == "workflow" || cmd == "goal") && len(rest) > 0 && rest[0] == "help"
	if !commands[cmd] || !(subHelp || clihelp.Requested(rest)) {
		return false, 0
	}
	fmt.Fprintln(w, commandUsage(cmd, rest))
	return true, 0
}

// commandUsage returns the usage for one command, or for one task or
// workflow subcommand when rest names it.
func commandUsage(cmd string, rest []string) string {
	switch cmd {
	case "goal":
		return goalUsageText
	case "playbook":
		return playbookUsageText
	case "search":
		return searchUsage
	case "resource":
		return resourceUsageText
	case "merges":
		return mergesUsageText
	case "queues":
		return queuesUsageText
	case "glossary":
		return glossaryUsageText
	case "pool":
		return poolUsageText
	case "heavy":
		return heavyUsageText
	case "team-grant":
		return teamGrantUsageText
	case "team-owner":
		return teamOwnerUsageText
	case "wake", "sleep":
		return wakeUsageText
	case "stop":
		return stopUsageText
	case "interrupt":
		return interruptUsageText
	case "remind":
		return remindUsageText
	case "worker":
		return workerUsageText
	case "restart":
		return restartUsageText
	case "task", "workflow":
		full := taskUsageText
		if cmd == "workflow" {
			full = workflowUsageText
		}
		if len(rest) > 0 {
			if lines := clihelp.UsageLines(full, rest[0]); lines != "" {
				return "Usage: coral-board " + cmd + " <subcommand> [args]\n\n" + lines
			}
		}
		return full
	}
	if lines := clihelp.UsageLines(usageText, cmd); lines != "" {
		switch cmd {
		case "post":
			lines += "\n\n" + postNote + "\n\n" + windowsTextNote
		case "send":
			lines += "\n\n" + sendNote + "\n\n" + windowsTextNote
		case "wait":
			lines += "\n\n" + waitNote
		}
		return "Usage: coral-board <command> [args]\n\n" + lines
	}
	return usageText
}

// windowsTextNote is added to post's and send's help: the two things that damage a message on Windows before Coral sees it.
const windowsTextNote = `On Windows: PowerShell 5.1 drops the double quotes inside a native
program's argument. With its default US-ASCII $OutputEncoding, piped
non-ASCII text becomes '?'. For text with quotes or non-ASCII use
--file <path> (a UTF-8 file), or set
$OutputEncoding = [Text.UTF8Encoding]::new()  before piping to "-".
PowerShell 7 and cmd.exe need neither. More: coral-board help windows`

// postNote is how to write a post: in post's help, not in the list of every command.
const postNote = `Writing a post: start with a one-line summary, then numbered points, one
per line, and answer by number. Use @Name; put SHAs, branches and paths in
backticks (in Bash use post - <<'EOF', never double quotes: backticks and
$( ) run commands there). For long reports, logs, diffs and evidence, use
coral-agent artifact upload <file> and link coral://artifacts/<digest> in a
short post. Text from "-" or --file must be UTF-8: a leading byte-order mark
is dropped, CRLF becomes LF and one final newline is dropped; nothing else.
An @mention that names no member of this board (a typo, or another team's
sender such as "@Orchestrator (coral-hub)") is refused: exit 1, nothing
posted. Reach another team with coral-board send --board <team>.`

// sendNote is what --attach sends and what it does not guarantee: in send's help.
const sendNote = `--attach to a team on this Coral: up to 4 files your team uploaded, 8 MiB each,
16 MiB per send; both boards need cross_team_artifacts on. The files are not
scanned for malware and not redacted: never attach secrets. An agent that knows
an artifact id on this Coral can read its bytes and upload them again: team
visibility stops accidents, it is not a boundary; the switches, allowlist and
quotas are the limits.
--attach with --address: up to 4 files you uploaded (8 MiB each, 16 MiB per
send) go through Coral Hub before the message, as they are: not scanned for
malware by the receiver, not redacted by the hub (a text file with a secret in
it is refused here). Your board and the receiving board both need
cross_team_artifacts on.`

// waitNote is what wait's options mean, in wait's help.
const waitNote = `wait registers the wait and returns at once: stop your turn then; Coral wakes
you with a terminal notification when it resolves. A wait lasts 2 hours unless
you set --timeout (a duration such as 30m or 2h). A new wait replaces your old
one on the board.
  --status    show your active wait (or that there is none)
  --cancel    remove it
  --block     do not return: wait in this process until it resolves
  --reason    a short note shown with the wait
Choose one target at most: --from, --task or --operator; with none,
the wait ends on a message that reaches you: one that names you, your role or
everyone (@notify-all), including a post on a task you own. A member that
receives all messages (an orchestrator) keeps any message that is not meant for
someone else.`

// postFlags and sendFlags are the options of post and of send. They are read in any case (--TO is --to) and anywhere before or among the words of the message.
var (
	postFlags = []string{"--to", "--file", "--task", "--assign", "--goal", "--title", "--priority", "--ask", "--reply-to", "--guide", "--button", "--yes-no", "--again", "--withdraw", "--same-as", "--intro", "--body"}
	sendFlags = []string{"--board", "--to", "--address", "--reply-to", "--message-id", "--attach", "--file"}
)

// postSwitches are post's options that take no value.
var postSwitches = map[string]bool{"--ask": true, "--again": true, "--yes-no": true, "--intro": true}

// isPostValueOption: post's options, each of which takes a value.
func isPostValueOption(opt string) bool {
	for _, k := range postFlags {
		if opt == k && !postSwitches[k] {
			return true
		}
	}
	return false
}

// foldOpt is arg lower-cased when that is one of known (so --TO is --to), else arg as it is.
func foldOpt(arg string, known []string) string {
	if strings.HasPrefix(arg, "--") {
		low := strings.ToLower(arg)
		for _, k := range known {
			if low == k {
				return k
			}
		}
	}
	return arg
}

// unknownOptionError is the refusal of an option-shaped first word of a message, with a "did you mean" when it is a typo of a real option.
func unknownOptionError(cmd, arg string, known []string) error {
	hint := "To post text that starts with '-', put -- before it."
	if cmd == "post" {
		hint = "Every word after -- is text: post \"@Name <text>\" -- <text with that word>. A body from stdin is --body - (or - after the text)."
	}
	if near, ok := clihelp.NearFlag(arg, known); ok {
		hint = "Did you mean " + near + "? " + hint
	}
	return fmt.Errorf("unknown option %q for %s. Its options: %s. %s", arg, cmd, strings.Join(known, " "), hint)
}

// checkFreeText rejects free text that is really an option, so a mistyped
// flag is never posted or stored: any word of a post that is no option of post (the first word of a send), and the value of
// any text-taking option.
func checkFreeText(args []string) error {
	if len(args) == 0 || !commands[args[0]] {
		return nil
	}
	rest := args[1:]
	if args[0] == "post" {
		// Options are read anywhere among the words of the message, so an option-shaped word that is no option of post is refused wherever it stands
		// (CLI sprint item c: "post --ask ... --yes-no --body -" posted the literal "--body -" and dropped the heredoc). Text with such a word goes after --.
		for i := 0; i < len(rest); i++ {
			if rest[i] == "--" {
				break
			}
			if opt := foldOpt(rest[i], postFlags); isPostValueOption(opt) {
				i++
				continue
			} else if postSwitches[opt] || rest[i] == "--broadcast" { // --broadcast is the operator's own opt-out, not listed anywhere an agent reads
				continue
			}
			if name, _, inline := strings.Cut(rest[i], "="); inline && clihelp.IsFlagLike(name) {
				if known := foldOpt(name, postFlags); slices.Contains(postFlags, known) {
					return fmt.Errorf("post reads %s with its value as the next word: write %s <value>, not %s", known, known, rest[i])
				}
				return unknownOptionError("post", rest[i], postFlags)
			}
			if clihelp.IsFlagLike(rest[i]) {
				return unknownOptionError("post", rest[i], postFlags)
			}
		}
	}
	if args[0] == "send" {
		// The message's first word must not be an option.
		for i := 0; i < len(rest); i++ {
			if rest[i] == "--" {
				break
			}
			switch foldOpt(rest[i], sendFlags) {
			case "--board", "--to", "--address", "--reply-to", "--message-id", "--attach", "--file":
				i++
				continue
			}
			if clihelp.IsFlagLike(rest[i]) {
				return unknownOptionError("send", rest[i], sendFlags)
			}
			break
		}
	}
	return clihelp.CheckTextFlags(rest, textFlags)
}
