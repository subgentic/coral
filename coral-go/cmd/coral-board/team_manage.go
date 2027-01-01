package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
)

// coral-board team-grant get|set <team> and team-owner <team> (task #30721): the Orchestrator of the team that started a team reads and changes what that team's Orchestrator may do, within its own grant;
// the Operator links an older team to the team that started it. The server decides: it refuses anyone else, and a value beyond the launching team's own.

const teamGrantUsageText = `Usage: coral-board team-grant get <team> [--json]
       coral-board team-grant set <team> [--enabled true|false] [--stop true|false] [--seat SESSION] [--max-per-hour N] [--max-live N] [--idle-minutes N]
(the Operator, or the Orchestrator of the team that started <team>; never more than your own team has. For the team's other settings: coral-board settings set --board <team> <key> <value>)`

const teamOwnerUsageText = `Usage: coral-board team-owner <team> <launching-team>
       coral-board team-owner <team> --clear
(the Operator only: says which team started <team>, so that team's Orchestrator may manage it)`

func cmdTeamGrant() {
	if err := runTeamGrant(os.Args[2:], os.Stdout); err != nil {
		exitOnTeamErr(err, "team-grant")
	}
}

func cmdTeamOwner() {
	if err := runTeamOwner(os.Args[2:], os.Stdout); err != nil {
		exitOnTeamErr(err, "team-owner")
	}
}

func exitOnTeamErr(err error, cmd string) {
	if _, usage := err.(errLinkUsage); usage {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		if u := commandUsage(cmd, nil); u != "" {
			fmt.Fprintln(os.Stderr, u)
		}
		os.Exit(2)
	}
	fmt.Fprintln(os.Stderr, err)
	clierr.Exit1()
}

func teamBool(key, v string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "true", "on", "1", "yes":
		return true, nil
	case "false", "off", "0", "no":
		return false, nil
	}
	return false, errLinkUsage{key + " must be true or false"}
}

func runTeamGrant(args []string, out io.Writer) error {
	if len(args) < 2 || (args[0] != "get" && args[0] != "set") || strings.HasPrefix(args[1], "-") {
		return errLinkUsage{"team-grant get|set <team> ..."}
	}
	verb, team := args[0], strings.TrimSpace(args[1])
	path := "/" + url.PathEscape(team) + "/orchestrator-grant"
	asJSON := false
	set := map[string]any{}
	rest := args[2:]
	for i := 0; i < len(rest); i++ {
		a := rest[i]
		name, val, hasVal := strings.Cut(a, "=")
		if a == "--json" && verb == "get" {
			asJSON = true
			continue
		}
		if verb == "get" || !strings.HasPrefix(a, "--") {
			return errLinkUsage{"unexpected " + a}
		}
		if !hasVal {
			if i+1 >= len(rest) {
				return errLinkUsage{name + " needs a value"}
			}
			i++
			val = rest[i]
		}
		switch name {
		case "--enabled", "--stop":
			b, err := teamBool(name, val)
			if err != nil {
				return err
			}
			key := "enabled"
			if name == "--stop" {
				key = "stop_enabled"
			}
			set[key] = b
		case "--seat":
			set["seat_session"] = strings.TrimSpace(val)
		case "--max-per-hour", "--max-live", "--idle-minutes":
			n, err := strconv.Atoi(strings.TrimSpace(val))
			if err != nil || n < 1 {
				return errLinkUsage{name + " must be a whole number of 1 or more"}
			}
			set[map[string]string{"--max-per-hour": "max_per_hour", "--max-live": "max_live", "--idle-minutes": "idle_minutes"}[name]] = n
		default:
			return errLinkUsage{"unknown option " + name}
		}
	}
	data, status, err := apiCallRawTimeout(http.MethodGet, path, nil, 10*1e9)
	if err != nil {
		return err
	}
	if status < 200 || status > 299 {
		return fmt.Errorf("not read (HTTP %d): %s", status, trimReply(data))
	}
	if verb == "get" {
		if asJSON {
			fmt.Fprintln(out, strings.TrimSpace(string(data)))
			return nil
		}
		var g map[string]any
		if json.Unmarshal(data, &g) != nil {
			return fmt.Errorf("unreadable answer: %s", trimReply(data))
		}
		fmt.Fprintf(out, "%s: orchestrator %s, stop %s, seat %v, up to %v an hour and %v live, idle %v min (set by %v)\n", team, onWord(g["enabled"]), onWord(g["stop_enabled"]), g["seat_session"], g["max_per_hour"], g["max_live"], g["idle_minutes"], g["set_by"])
		return nil
	}
	if len(set) == 0 {
		return errLinkUsage{"team-grant set needs at least one option"}
	}
	var body map[string]any // the whole grant goes back with the change: a save that leaves a value out would reset it
	if json.Unmarshal(data, &body) != nil {
		return fmt.Errorf("unreadable answer: %s", trimReply(data))
	}
	delete(body, "project")
	delete(body, "set_by")
	delete(body, "set_at")
	delete(body, "started_by")
	for k, v := range set {
		body[k] = v
	}
	data, status, err = apiCallRawTimeout(http.MethodPut, path, body, 10*1e9)
	if err != nil {
		return err
	}
	if status < 200 || status > 299 {
		return fmt.Errorf("not saved (HTTP %d): %s", status, trimReply(data))
	}
	fmt.Fprintf(out, "Saved the grant of %s.\n", team)
	return nil
}

func onWord(v any) string {
	if b, ok := v.(bool); ok && b {
		return "on"
	}
	return "off"
}

func runTeamOwner(args []string, out io.Writer) error {
	var team, parent string
	clear := false
	for _, a := range args {
		switch {
		case a == "--clear":
			clear = true
		case strings.HasPrefix(a, "-"):
			return errLinkUsage{"unknown option " + a}
		case team == "":
			team = strings.TrimSpace(a)
		case parent == "":
			parent = strings.TrimSpace(a)
		default:
			return errLinkUsage{"team-owner takes a team and the team that started it"}
		}
	}
	if team == "" || clear == (parent != "") {
		return errLinkUsage{"team-owner <team> <launching-team> | team-owner <team> --clear"}
	}
	data, status, err := apiCallRawAt("/api", http.MethodPut, "/teams/detail/"+url.PathEscape(team)+"/owner", map[string]any{"launched_by_board": parent}, 10*1e9)
	if err != nil {
		return err
	}
	if status < 200 || status > 299 {
		return fmt.Errorf("not saved (HTTP %d): %s", status, trimReply(data))
	}
	if clear {
		fmt.Fprintf(out, "%s no longer has a launching team.\n", team)
	} else {
		fmt.Fprintf(out, "%s was started by %s: its Orchestrator may manage it, within its own grant.\n", team, parent)
	}
	return nil
}
