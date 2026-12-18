package main

import (
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/subgentic/coral/internal/clihelp"
)

// commands are the top-level commands main dispatches.
var commands = map[string]bool{
	"bind-codex": true, "ui": true, "launch": true, "team": true, "artifact": true,
	"task": true, "history": true, "search": true, "notify": true, "ask": true, "docs": true, "skills": true,
}

// textFlags take free text that is sent to the server.
var textFlags = map[string]bool{
	"message": true, "body": true, "prompt": true, "title": true,
	"workflow-instructions": true,
}

// handleHelp prints usage when args ask for it: "--help", "-h" or "help" as
// the command, a help flag as any argument of a known command, or "help" as
// the subcommand of task, ui or history. It reports whether it handled args
// and the exit code.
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
	if cmd == "help" && len(rest) > 0 && !clihelp.IsHelpArg(rest[0]) && clihelp.HelpAreas("coral-agent", agentOther, rest[0], agentAreas, usage, w) {
		return true, 0
	}
	if cmd == "help" && len(rest) > 0 && !clihelp.IsHelpArg(rest[0]) {
		return true, clihelp.HelpTopic("coral-agent", rest[0], w, func(name string) string {
			if commands[name] {
				return commandUsage(name, nil)
			}
			return ""
		})
	}
	if clihelp.IsHelpArg(cmd) || cmd == "help" {
		fmt.Fprint(w, clihelp.Overview("coral-agent", agentOther, agentAreas), "\n", agentUsageText, "\n") // the overview first (#20399), then every command
		return true, 0
	}
	subHelp := len(rest) > 0 && rest[0] == "help" && (cmd == "task" || cmd == "ui" || cmd == "history")
	if !commands[cmd] || !(subHelp || clihelp.Requested(rest)) {
		return false, 0
	}
	fmt.Fprintln(w, commandUsage(cmd, rest))
	return true, 0
}

// commandUsage returns the usage for one command, or for one task
// subcommand when rest names it.
// usageError is a refusal of the command line itself (a value that is not what the command takes), as opposed to a failure of the work: it exits 2 with the
// command's usage line, as the exit-codes topic says.
type usageError struct{ msg string }

func (e usageError) Error() string { return e.msg }

// failUsage prints msg and the usage of cmd on stderr and exits 2. Nothing is written to stdout.
func failUsage(msg, cmd string, rest []string) {
	usage := commandUsage(cmd, rest)
	if cmd == "ui" {
		usage = strings.SplitN(usage, string([]byte{10, 10}), 2)[0] // the one-line forms, not the paragraph on handing a panel to a subagent
	}
	fmt.Fprintf(os.Stderr, "Error: %s\n%s\n", msg, usage)
	os.Exit(2)
}

func commandUsage(cmd string, rest []string) string {
	switch cmd {
	case "task":
		if len(rest) > 0 {
			if lines := clihelp.UsageLines(taskUsageText(), rest[0]); lines != "" {
				return "Usage: coral-agent task <subcommand> [args]\n\n" + lines
			}
		}
		return taskUsageText()
	case "history", "search":
		return historyUsageText
	case "check":
		return checkUsageText
	case "ui":
		return uiUsageText
	case "artifact":
		return artifactUsage(rest)
	case "notify":
		return notifyUsageText
	case "ask":
		return askUsageText
	case "docs":
		return docsUsageText
	case "skills":
		return skillsUsageText
	}
	if lines := clihelp.UsageLines(agentUsageText, cmd); lines != "" {
		return "Usage: coral-agent <command> [args]\n\n" + lines
	}
	return agentUsageText
}

// checkFreeText rejects the value of a text-taking option that is itself an
// option (task notes, titles, launch prompts), so it is never sent.
func checkFreeText(args []string) error {
	if len(args) == 0 || !commands[args[0]] {
		return nil
	}
	return clihelp.CheckTextFlags(args[1:], textFlags)
}
