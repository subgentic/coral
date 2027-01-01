package main

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/clihelp"
)

// Commands whose options are all known and which take no free text: a misspelt or unknown option is refused (exit 2, with the usage line)
// instead of being ignored. "task list --json" used to print a table and a script took it for JSON.
var (
	jsonOnly = clihelp.FlagSpec{Bools: []string{"--json"}}
	noFlags  = clihelp.FlagSpec{}
)

// checkKnownFlags checks args (os.Args[1:], --raw already taken out) against the table for its command and subcommand. A command that is
// not in the table is not checked here.
func checkKnownFlags(args []string) error {
	if len(args) == 0 {
		return nil
	}
	cmd, rest := args[0], args[1:]
	var spec clihelp.FlagSpec
	switch cmd {
	case "read":
		spec = clihelp.FlagSpec{Bools: []string{"--all", "-a", "--json"}, Values: []string{"--id", "--last"}}
	case "check":
		spec = clihelp.FlagSpec{Bools: []string{"--quiet"}}
	case "projects", "subscribers", "delete", "targets":
		spec = noFlags
	case "leave":
		spec = clihelp.FlagSpec{Values: []string{"--board", "--as"}} // the Operator removes a seat (#11112); bare, the caller leaves its own
	case "seats":
		spec = clihelp.FlagSpec{Bools: []string{"--foreign", "--json"}}
	case "link":
		spec = clihelp.FlagSpec{Bools: []string{"--one-way", "--no-files"}, Positional: 2}
	case "unlink":
		spec = clihelp.FlagSpec{Bools: []string{"--one-way"}, Positional: 2}
	case "links":
		spec = clihelp.FlagSpec{Positional: 1}
	case "wake", "sleep":
		spec = clihelp.FlagSpec{Bools: []string{"--swap"}, Values: []string{"--board"}, Positional: 1}
	case "stop":
		spec = clihelp.FlagSpec{Bools: []string{"--remove-worktree"}, Values: []string{"--board"}, Positional: 1}
	case "interrupt":
		spec = clihelp.FlagSpec{Values: []string{"--board"}, Positional: 1}
	case "restart":
		spec = clihelp.FlagSpec{Bools: []string{"--when-idle"}, Values: []string{"--board", "--model"}, Positional: 1}
	case "team-grant":
		spec = clihelp.FlagSpec{Bools: []string{"--json"}, Values: []string{"--enabled", "--stop", "--seat", "--max-per-hour", "--max-live", "--idle-minutes"}, Positional: 2}
	case "team-owner":
		spec = clihelp.FlagSpec{Bools: []string{"--clear"}, Positional: 2}
	case "settings":
		spec = clihelp.FlagSpec{Values: []string{"--board"}, Positional: 3}
	case "status":
		spec = clihelp.FlagSpec{Bools: []string{"--activity", "--active", "--compact", "--json"}, Values: []string{"--board"}}
	case "search":
		spec = clihelp.FlagSpec{Bools: []string{"--json", "--team", "--all", "--operator-history", "--system", "--include-current", "--exclude-automated"}, Values: []string{"--from", "--since", "--until", "--sort", "--limit", "--cursor", "--mentions", "--source", "--state", "--goal", "--assignee", "--release", "--agent", "--author"}, Positional: 1}
	case "queue":
		spec = jsonOnly
	case "resource":
		spec = clihelp.FlagSpec{Bools: []string{"--json", "--wait", "--here", "--remote", "--dry-run", "--run", "--usual", "--mine", "--drain", "--undrain"}, Values: []string{"--timeout", "--note", "--slots", "--machine", "--lease", "--allow", "--match", "--pool", "--description", "--facts", "--weight", "--needs", "--overflow-for", "--prelude", "--since", "--handout", "--cleanup", "--limit", "--min-mem", "--host", "--label", "--refuse", "--idle-grace", "--default-lease", "--wait-stale", "--claim-window", "--aging-step", "--aging-cap", "--entries-per-agent"}, Positional: 12}
		if slices.Contains(rest, "--") {
			spec.Positional = -1 // claim --run -- <command>: everything after -- is the command (#18488)
		}
	case "merges":
		spec = clihelp.FlagSpec{Bools: []string{"--json"}, Values: []string{"--repo", "--branch", "--teams", "--movers", "--description", "--column", "--stage", "--stage-list", "--release-branch", "--match-trailer", "--run", "--base", "--head", "--result", "--note", "--reason", "--release"}, Positional: 210}
	case "glossary":
		spec = clihelp.FlagSpec{Bools: []string{"--json", "--all", "--built-in", "--match-case"}, Values: []string{"--meaning", "--note", "--example", "--also", "--word"}, Positional: 3}
	case "pool":
		spec = clihelp.FlagSpec{Bools: []string{"--json", "--no-template"}, Values: []string{"--add", "--remove", "--template", "--auto-launch"}, Positional: 2}
	case "queues":
		spec = clihelp.FlagSpec{Bools: []string{"--json", "--check", "--wait"}, Values: []string{"--type", "--commit", "--ref", "--reason", "--batch", "--template", "--name", "--set", "-f", "--file", "--amount", "--unit", "--what", "--timeout"}, Positional: 3}
	case "heavy":
		spec = clihelp.FlagSpec{Values: []string{"--pool", "--timeout", "--min-mem"}, Positional: -1} // everything after -- is the command
	case "auth":
		spec = clihelp.FlagSpec{Bools: []string{"--json"}, Values: []string{"--action", "--destination", "--summary", "--ttl", "--valid", "--file", "--digest", "--consume-id", "--board"}, Positional: 3}
	case "ask":
		spec = clihelp.FlagSpec{Bools: []string{"--json"}, Values: []string{"--note", "--board"}, Positional: 4}
	case "playbook":
		if len(rest) < 2 || rest[0] != "step" {
			return nil
		}
		switch rest[1] {
		case "add":
			spec = clihelp.FlagSpec{Values: []string{"--at"}, Positional: 1}
		case "remove":
			spec = clihelp.FlagSpec{Positional: 1}
		case "list":
			spec = clihelp.FlagSpec{}
		default:
			return nil
		}
		rest = rest[2:]
	case "worker":
		spec = clihelp.FlagSpec{Bools: []string{"--json", "--worktree", "--remove-worktree"}, Values: []string{"--task"}, Positional: 2}
	case "goal":
		if len(rest) == 0 {
			return nil
		}
		sub := rest[0]
		rest = rest[1:]
		switch sub {
		case "list":
			spec = clihelp.FlagSpec{Bools: []string{"--json"}, Values: []string{"--state"}}
		case "show":
			spec = clihelp.FlagSpec{Bools: []string{"--json"}, Positional: 1}
		case "brief":
			spec = clihelp.FlagSpec{Bools: []string{"--json"}, Positional: 2} // "goal #65" may arrive as two words
		case "add":
			spec = clihelp.FlagSpec{Values: []string{"--outcome", "--done-when", "--state", "--driver"}, Positional: 1}
		case "update":
			spec = clihelp.FlagSpec{Values: []string{"--title", "--outcome", "--done-when", "--state", "--driver", "--blocked-on"}, Positional: 1}
		case "close":
			spec = clihelp.FlagSpec{Values: []string{"--reason", "--state", "--result", "--no-result"}, Positional: 1}
		case "request":
			spec = clihelp.FlagSpec{Values: []string{"--to", "--ask"}, Positional: 1}
		case "requests":
			spec = clihelp.FlagSpec{Bools: []string{"--json"}, Values: []string{"--status"}}
		case "request-decline":
			spec = clihelp.FlagSpec{Values: []string{"--reason"}, Positional: 1}
		default:
			return nil
		}
	case "task":
		if len(rest) == 0 {
			return nil
		}
		sub := rest[0]
		rest = rest[1:]
		switch sub {
		case "list":
			spec = clihelp.FlagSpec{Bools: []string{"--json", "--all"}, Values: []string{"--goal", "--release"}}
		case "current":
			spec = clihelp.FlagSpec{Bools: []string{"--json", "--rules"}}
		case "goal":
			spec = clihelp.FlagSpec{Positional: 2}
		case "detail", "view":
			spec = clihelp.FlagSpec{Bools: []string{"--json", "--rules"}, Values: []string{"--version"}, Positional: 1} // task detail N --version K reads an earlier version of the task (the census, #17860: the table refused it)
		case "show":
			spec = clihelp.FlagSpec{Bools: []string{"--json"}, Positional: 1}
		default:
			return nil
		}
	default:
		return nil
	}
	if err := clihelp.CheckFlags(rest, spec); err != nil {
		return err
	}
	if cmd == "read" {
		return checkReadNumbers(rest)
	}
	return nil
}

// checkReadNumbers refuses a read's --id or --last that is not a whole number from 1 up (0, a negative, a word or a number too big for an int
// all used to be read as "not given", so --last abc asked for no limit and --id abc read the unread list).
func checkReadNumbers(args []string) error {
	for i, a := range args {
		name, value, inline := strings.Cut(a, "=")
		if name != "--id" && name != "--last" {
			continue
		}
		if !inline {
			if i+1 >= len(args) {
				continue
			}
			value = args[i+1]
		}
		if n, err := strconv.Atoi(value); err != nil || n < 1 {
			return fmt.Errorf("%s needs a whole number, 1 or more (got %q)", name, value)
		}
	}
	return nil
}
