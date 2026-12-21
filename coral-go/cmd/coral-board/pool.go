package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clitext"
)

const poolUsageText = `Usage: coral-board pool <list|add|remove|rename|members|set> [args]

A pool is a named group of agents. A task given to a pool is routed to one free member of it (awake, not the Orchestrator, nothing in progress, not waiting on a person); with no free member it waits quietly
and goes to the first member that frees up. Every board has the built-in Team pool (all its agents), where a task with no assignee waits. Anyone on the board lists pools; only the team's Orchestrator or the Operator changes them.

  pool list [--json]                       the pools with their members
  pool add <name>                          make an empty pool
  pool remove <name>                       delete a pool (its waiting tasks go back to the Team pool; the Team pool cannot be removed)
  pool rename <old> <new>                  rename a pool (the Team pool cannot be renamed)
  pool members <name> [--add A,B] [--remove C]   show the members, or add and remove them (names of agents on the board)

  pool set <name> [--template WORKER | --no-template] [--auto-launch on|off]
                                           the approved worker (coral-board worker list) Coral may start for a task that waits here with no free member,
                                           and the switch for that (off until the Operator turns it on; it needs a template; changing the template turns it off). The order for a waiting task: a free member;
                                           else a sleeping member of the pool is woken; else, with auto-launch on, a worker is started from the template and
                                           joins the pool. A pool may hold any number of agents. Waking and starting count toward the board's hourly limit and
                                           need the Operator's switch "the orchestrator may wake, sleep, stop and start agents"; with it off, or the limit
                                           reached, the task waits and the board says why once.

  task add "title" --pool <name>           give a new task to a pool (not together with --assignee)
  task reassign <id> --pool <name>         move a task to a pool
`

type poolView struct {
	ID      int64    `json:"id"`
	Name    string   `json:"name"`
	Builtin bool     `json:"builtin"`
	Members []string `json:"members"`
	// Template and AutoLaunch: the worker Coral may start for a waiting task, and whether it may (Pools 4).
	Template   string `json:"template"`
	AutoLaunch bool   `json:"auto_launch"`
}

func poolFailure(what string) {
	fmt.Fprintln(os.Stderr, what)
	exitFn(1)
}

func cmdPool() {
	args := os.Args[2:]
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, poolUsageText)
		exitFn(1)
		return
	}
	st := loadState()
	if st == nil {
		poolFailure("Not subscribed to any board.")
		return
	}
	base := "/" + url.PathEscape(st.Project) + "/pools"
	switch sub, rest := args[0], args[1:]; sub {
	case "list":
		poolList(base, rest)
	case "add":
		poolAdd(base, rest)
	case "remove":
		poolRemove(base, rest)
	case "rename":
		poolRename(base, rest)
	case "members":
		poolMembers(base, rest)
	case "set":
		poolSet(base, rest)
	default:
		fmt.Fprintln(os.Stderr, "Unknown pool command: "+sub)
		fmt.Fprint(os.Stderr, poolUsageText)
		exitFn(1)
	}
}

func poolsRead(base string) ([]poolView, bool) {
	data, status, err := apiCallRaw(http.MethodGet, base, nil)
	if err != nil || status != http.StatusOK {
		poolFailure("Could not read the pools: " + clierr.Describe(err, status, data))
		return nil, false
	}
	var out struct {
		Pools []poolView `json:"pools"`
	}
	if json.Unmarshal(data, &out) != nil {
		poolFailure("Could not read the pools: the answer was not understood")
		return nil, false
	}
	return out.Pools, true
}

// poolByName finds a pool by name, ignoring case, as the board does.
func poolByName(base, name string) (poolView, bool) {
	pools, ok := poolsRead(base)
	if !ok {
		return poolView{}, false
	}
	for _, p := range pools {
		if strings.EqualFold(p.Name, strings.TrimSpace(name)) {
			return p, true
		}
	}
	names := make([]string, len(pools))
	for i, p := range pools {
		names[i] = clitext.CleanName(p.Name)
	}
	poolFailure(fmt.Sprintf("No pool named %q on this board. Pools: %s", clitext.CleanName(name), strings.Join(names, ", ")))
	return poolView{}, false
}

func poolList(base string, rest []string) {
	asJSON := false
	for _, a := range rest {
		if a != "--json" {
			poolFailure("Usage: coral-board pool list [--json]")
			return
		}
		asJSON = true
	}
	data, status, err := apiCallRaw(http.MethodGet, base, nil)
	if err != nil || status != http.StatusOK {
		poolFailure("Could not read the pools: " + clierr.Describe(err, status, data))
		return
	}
	if asJSON {
		fmt.Println(string(data))
		return
	}
	var out struct {
		Pools []poolView `json:"pools"`
	}
	if json.Unmarshal(data, &out) != nil {
		poolFailure("Could not read the pools: the answer was not understood")
		return
	}
	for _, p := range out.Pools {
		fmt.Println(poolWords(p))
	}
}

func poolWords(p poolView) string {
	kind := ""
	if p.Builtin {
		kind = " (built in: every agent of the team)"
	}
	members := "no members"
	if len(p.Members) > 0 || p.Builtin {
		names := make([]string, len(p.Members))
		for i, m := range p.Members {
			names[i] = clitext.CleanName(m)
		}
		members = fmt.Sprintf("%d member(s): %s", len(names), strings.Join(names, ", "))
	}
	launch := ""
	if p.Template != "" {
		launch = ", worker " + clitext.CleanName(p.Template) + ", auto-launch "
		if p.AutoLaunch {
			launch += "on"
		} else {
			launch += "off"
		}
	}
	return fmt.Sprintf("%s%s: %s%s", clitext.CleanName(p.Name), kind, members, launch)
}

func poolArg(rest []string, n int, usage string) []string {
	if len(rest) != n {
		poolFailure("Usage: " + usage)
		return nil
	}
	return rest
}

func poolAdd(base string, rest []string) {
	a := poolArg(rest, 1, "coral-board pool add <name>")
	if a == nil {
		return
	}
	data, status, err := apiCallRaw(http.MethodPost, base, map[string]any{"name": a[0]})
	if err != nil || status != http.StatusCreated {
		poolFailure("Could not make the pool: " + clierr.Describe(err, status, data))
		return
	}
	fmt.Printf("Made pool %s. Add members with: coral-board pool members %s --add \"Agent A,Agent B\"\n", clitext.CleanName(a[0]), clitext.CleanName(a[0]))
}

func poolRemove(base string, rest []string) {
	a := poolArg(rest, 1, "coral-board pool remove <name>")
	if a == nil {
		return
	}
	p, ok := poolByName(base, a[0])
	if !ok {
		return
	}
	data, status, err := apiCallRaw(http.MethodDelete, fmt.Sprintf("%s/%d", base, p.ID), nil)
	if err != nil || status != http.StatusOK {
		poolFailure("Could not remove the pool: " + clierr.Describe(err, status, data))
		return
	}
	fmt.Printf("Removed pool %s\n", clitext.CleanName(p.Name))
}

func poolRename(base string, rest []string) {
	a := poolArg(rest, 2, "coral-board pool rename <old> <new>")
	if a == nil {
		return
	}
	p, ok := poolByName(base, a[0])
	if !ok {
		return
	}
	data, status, err := apiCallRaw(http.MethodPut, fmt.Sprintf("%s/%d", base, p.ID), map[string]any{"name": a[1]})
	if err != nil || status != http.StatusOK {
		poolFailure("Could not rename the pool: " + clierr.Describe(err, status, data))
		return
	}
	fmt.Printf("Renamed pool %s to %s\n", clitext.CleanName(p.Name), clitext.CleanName(a[1]))
}

func poolNames(v string) []string {
	var out []string
	for _, n := range strings.Split(v, ",") {
		if n = strings.TrimSpace(n); n != "" {
			out = append(out, n)
		}
	}
	return out
}

func poolMembers(base string, rest []string) {
	const usage = "coral-board pool members <name> [--add A,B] [--remove C]"
	name, add, remove := "", []string{}, []string{}
	for i := 0; i < len(rest); i++ {
		switch a := rest[i]; {
		case a == "--add" || a == "--remove":
			if i+1 >= len(rest) {
				poolFailure("Usage: " + usage)
				return
			}
			if a == "--add" {
				add = append(add, poolNames(rest[i+1])...)
			} else {
				remove = append(remove, poolNames(rest[i+1])...)
			}
			i++
		case strings.HasPrefix(a, "-"):
			poolFailure("Unknown option " + a + "\nUsage: " + usage)
			return
		case name == "":
			name = a
		default:
			poolFailure("Usage: " + usage)
			return
		}
	}
	if name == "" {
		poolFailure("Usage: " + usage)
		return
	}
	p, ok := poolByName(base, name)
	if !ok {
		return
	}
	for _, m := range add {
		if data, status, err := apiCallRaw(http.MethodPost, fmt.Sprintf("%s/%d/members", base, p.ID), map[string]any{"member": m}); err != nil || status != http.StatusOK {
			poolFailure(fmt.Sprintf("Could not add %s: %s", clitext.CleanName(m), clierr.Describe(err, status, data)))
			return
		}
	}
	for _, m := range remove {
		if data, status, err := apiCallRaw(http.MethodDelete, fmt.Sprintf("%s/%d/members/%s", base, p.ID, url.PathEscape(m)), nil); err != nil || status != http.StatusOK {
			poolFailure(fmt.Sprintf("Could not remove %s: %s", clitext.CleanName(m), clierr.Describe(err, status, data)))
			return
		}
	}
	if len(add) > 0 || len(remove) > 0 {
		var ok bool
		if p, ok = poolByName(base, name); !ok {
			return
		}
	}
	fmt.Println(poolWords(p))
}

// poolSet: pool set <name> [--template W | --no-template] [--auto-launch on|off].
func poolSet(base string, rest []string) {
	const usage = "coral-board pool set <name> [--template WORKER | --no-template] [--auto-launch on|off]"
	name := ""
	body := map[string]any{}
	for i := 0; i < len(rest); i++ {
		switch a := rest[i]; {
		case a == "--no-template":
			body["template"] = ""
		case a == "--template" || a == "--auto-launch":
			if i+1 >= len(rest) {
				poolFailure("Usage: " + usage)
				return
			}
			v := rest[i+1]
			i++
			if a == "--template" {
				body["template"] = v
				break
			}
			switch strings.ToLower(v) {
			case "on", "true", "yes":
				body["auto_launch"] = true
			case "off", "false", "no":
				body["auto_launch"] = false
			default:
				poolFailure("--auto-launch is on or off\nUsage: " + usage)
				return
			}
		case strings.HasPrefix(a, "-"):
			poolFailure("Unknown option " + a + "\nUsage: " + usage)
			return
		case name == "":
			name = a
		default:
			poolFailure("Usage: " + usage)
			return
		}
	}
	if name == "" || len(body) == 0 {
		poolFailure("Usage: " + usage)
		return
	}
	p, ok := poolByName(base, name)
	if !ok {
		return
	}
	data, status, err := apiCallRaw(http.MethodPut, fmt.Sprintf("%s/%d/launch", base, p.ID), body)
	if err != nil || status != http.StatusOK {
		poolFailure("Could not change the pool: " + clierr.Describe(err, status, data))
		return
	}
	var out poolView
	_ = json.Unmarshal(data, &out)
	fmt.Println(poolWords(out))
}
