package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
)

// coral-board automation job ... and automation workflow ... (#27679): the scheduled jobs and workflows the team's Orchestrator makes itself, when the Operator turned on "Orchestrator may make automations" for
// the team. Only the Orchestrator seat; the server answers 403 with the reason otherwise. They are the team's own: the Operator's are neither listed nor reachable.

const grantedAutomationUsage = `Usage: coral-board automation job <command>
       coral-board automation workflow <command>

Scheduled prompt jobs the Orchestrator makes itself (needs the Operator's switch "Orchestrator may make automations"):
  job list                      The jobs you made.
  job show <id>                 One job, whole.
  job runs <id>                 Its recent runs.
  job add --name N --cron "0 * * * *" --prompt TEXT [--timezone TZ] [--repo-path DIR] [--disabled]
  job add --name N --cron "0 * * * *" --workflow <id>        A job that runs a workflow (yours, or one the Operator approved)
  job add --file job.json       The same as JSON: name, description, cron_expr, timezone, prompt, repo_path, base_branch, enabled, max_duration_s, workflow_id
  job change <id> [--cron ..] [--prompt ..] [--timezone ..] [--name ..] [--enable | --disable] | --file job.json
  job toggle <id>               Turn it on or off.   job run <id>   Run it now.   job delete <id>

Workflows the Orchestrator makes itself:
  workflow list | show <id> | runs <id> | delete <id> | run <id>
  workflow add --file wf.json   {"name","description","steps":[{"name","type":"agent","prompt","agent":{"agent_type":"claude"}}],"default_agent","max_duration_s","enabled"}
  workflow change <id> --file wf.json

A job takes no flags, no trust_worktree and no no_worktree. It runs in this team's folder or one inside it. A workflow has agent steps; a shell step only when the
Operator turned off "Shell steps need my approval" (otherwise propose it: coral-board automation propose). The Operator sets how many, and how often a schedule may fire.`

// grantedRequest maps the words after "job" or "workflow" to one request: method, a path under /api/board/<project>, and a body (nil when none).
func grantedRequest(project, kind string, args []string) (method, path string, body any, err error) {
	if len(args) == 0 {
		return "", "", nil, fmt.Errorf("a command is needed")
	}
	seg := map[string]string{"job": "automation-jobs", "workflow": "automation-workflows"}[kind]
	if seg == "" {
		return "", "", nil, fmt.Errorf("unknown kind %q", kind)
	}
	base := "/" + url.PathEscape(project) + "/" + seg
	cmd, rest := args[0], args[1:]
	id := func() (string, error) {
		if len(rest) == 0 {
			return "", fmt.Errorf("%s %s needs an id", kind, cmd)
		}
		if n, e := strconv.ParseInt(rest[0], 10, 64); e != nil || n <= 0 {
			return "", fmt.Errorf("%q is not an id", rest[0])
		}
		return rest[0], nil
	}
	switch cmd {
	case "list":
		return "GET", base, nil, nil
	case "show", "runs", "toggle", "run", "delete":
		i, e := id()
		if e != nil {
			return "", "", nil, e
		}
		switch cmd {
		case "show":
			return "GET", base + "/" + i, nil, nil
		case "runs":
			return "GET", base + "/" + i + "/runs", nil, nil
		case "delete":
			return "DELETE", base + "/" + i, nil, nil
		default:
			if cmd == "toggle" && kind == "workflow" {
				return "", "", nil, fmt.Errorf("a workflow is turned on or off with: workflow change <id> --file (with enabled)")
			}
			return "POST", base + "/" + i + "/" + cmd, map[string]any{}, nil
		}
	case "add", "change":
		var target string
		flags := rest
		if cmd == "change" {
			i, e := id()
			if e != nil {
				return "", "", nil, e
			}
			target, flags = base+"/"+i, rest[1:]
		} else {
			target = base
		}
		b, e := grantedBody(kind, flags)
		if e != nil {
			return "", "", nil, e
		}
		if cmd == "add" {
			return "POST", target, b, nil
		}
		return "PUT", target, b, nil
	}
	return "", "", nil, fmt.Errorf("unknown command %q", cmd)
}

// grantedBody is the JSON of add and change: a file, or (for a job) flags.
func grantedBody(kind string, args []string) (map[string]any, error) {
	body := map[string]any{}
	for i := 0; i < len(args); i++ {
		a := args[i]
		val := func() (string, error) {
			if i+1 >= len(args) {
				return "", fmt.Errorf("%s needs a value", a)
			}
			i++
			return args[i], nil
		}
		set := func(key string) error {
			v, e := val()
			if e == nil {
				body[key] = v
			}
			return e
		}
		var e error
		switch {
		case a == "--file" || a == "-f":
			var path string
			if path, e = val(); e != nil {
				return nil, e
			}
			data, rerr := os.ReadFile(path)
			if rerr != nil {
				return nil, fmt.Errorf("reading %s: %v", path, rerr)
			}
			if json.Unmarshal(data, &body) != nil {
				return nil, fmt.Errorf("%s is not a JSON object", path)
			}
		case kind == "job" && a == "--name":
			e = set("name")
		case kind == "job" && a == "--cron":
			e = set("cron_expr")
		case kind == "job" && a == "--prompt":
			e = set("prompt")
		case kind == "job" && a == "--timezone":
			e = set("timezone")
		case kind == "job" && a == "--repo-path":
			e = set("repo_path")
		case kind == "job" && a == "--description":
			e = set("description")
		case kind == "job" && a == "--disabled", kind == "job" && a == "--disable":
			body["enabled"] = false
		case kind == "job" && a == "--enable":
			body["enabled"] = true
		case kind == "job" && a == "--workflow":
			var v string
			if v, e = val(); e == nil {
				n, perr := strconv.ParseInt(v, 10, 64)
				if perr != nil || n <= 0 {
					return nil, fmt.Errorf("%q is not a workflow id", v)
				}
				body["workflow_id"] = n
			}
		default:
			return nil, fmt.Errorf("unknown option %s (see: coral-board automation job --help)", a)
		}
		if e != nil {
			return nil, e
		}
	}
	if len(body) == 0 {
		return nil, fmt.Errorf("nothing was given: use flags or --file")
	}
	return body, nil
}

// cmdGrantedAutomation runs automation job and automation workflow.
func cmdGrantedAutomation(kind string, args []string) {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Println(grantedAutomationUsage)
		if len(args) == 0 {
			clierr.Exit1()
		}
		os.Exit(0)
	}
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board. Run: coral-board join <project> --as <role>")
		clierr.Exit1()
	}
	method, path, body, err := grantedRequest(st.Project, kind, args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n\n%s\n", err, grantedAutomationUsage)
		clierr.Exit1()
	}
	data, status, err := apiCallRaw(method, path, body)
	checkDone(data, status, err)
	var pretty any
	if json.Unmarshal(data, &pretty) == nil {
		out, _ := json.MarshalIndent(pretty, "", "  ")
		fmt.Println(strings.TrimSpace(string(out)))
		return
	}
	fmt.Println(strings.TrimSpace(string(data)))
}
