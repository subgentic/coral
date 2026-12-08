package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"

	"github.com/subgentic/coral/internal/clierr"
)

const playbookUsageText = `Usage: coral-board playbook step <subcommand> [args]

Subcommands:
  step list                      The steps of the playbook that started this team, numbered, and whether the playbook is open
  step add '<step>' [--at N]     Add one step, written as YAML: '{ on: task.complete, ask: operator.approve }'. It goes last, or at place N
  step remove <N>                Remove step N

The Operator may always change a team's steps. The team's Orchestrator may only when its playbook is open (workflow_open: true, the default for a playbook in Coral's own folder; a playbook in a
repository is locked unless it says so). The change is for this team alone, applies from the next move of a task and is posted to the board; the playbook file is unchanged. A step that does not parse
is refused and nothing changes. Events: task.create, task.submit_review, task.complete, goal.all_tasks_done. Primitives: needs, task.approvals, ask, do, by, level.`

// cmdPlaybook is "coral-board playbook step list|add|remove" (task #25149).
func cmdPlaybook() {
	if len(os.Args) < 4 || os.Args[2] != "step" {
		if len(os.Args) >= 3 && (os.Args[2] == "--help" || os.Args[2] == "-h" || os.Args[2] == "help") {
			fmt.Println(playbookUsageText)
			return
		}
		fmt.Fprintln(os.Stderr, playbookUsageText)
		clierr.Exit1()
	}
	sub, args := os.Args[3], os.Args[4:]
	if sub == "--help" || sub == "-h" || sub == "help" {
		fmt.Println(playbookUsageText)
		return
	}
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board. Run: coral-board join <project> --as <role>")
		clierr.Exit1()
	}
	path := "/" + url.PathEscape(st.Project) + "/playbook/steps"
	switch sub {
	case "list":
		data, status, err := apiCallRaw("GET", path, nil)
		showSteps(data, status, err, "")
	case "add":
		step, at := "", 0
		for i := 0; i < len(args); i++ {
			switch {
			case args[i] == "--at" && i+1 < len(args):
				n, err := strconv.Atoi(args[i+1])
				if err != nil || n < 1 {
					fmt.Fprintln(os.Stderr, "--at is a place from 1\n"+playbookUsageText)
					clierr.Exit1()
				}
				at = n
				i++
			case step == "":
				step = args[i]
			default:
				fmt.Fprintln(os.Stderr, playbookUsageText)
				clierr.Exit1()
			}
		}
		if step == "" {
			fmt.Fprintln(os.Stderr, playbookUsageText)
			clierr.Exit1()
		}
		data, status, err := apiCallRaw("POST", path, map[string]any{"op": "add", "step": step, "at": at, "subscriber_id": resolveSubscriberID()})
		showSteps(data, status, err, "Added the step.")
	case "remove":
		n, err := 0, error(nil)
		if len(args) == 1 {
			n, err = strconv.Atoi(args[0])
		}
		if len(args) != 1 || err != nil || n < 1 {
			fmt.Fprintln(os.Stderr, playbookUsageText)
			clierr.Exit1()
		}
		data, status, err := apiCallRaw("POST", path, map[string]any{"op": "remove", "at": n, "subscriber_id": resolveSubscriberID()})
		showSteps(data, status, err, fmt.Sprintf("Removed step %d.", n))
	default:
		fmt.Fprintln(os.Stderr, playbookUsageText)
		clierr.Exit1()
	}
}

func showSteps(data []byte, status int, err error, done string) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}
	var out struct {
		Open  bool   `json:"open"`
		Level string `json:"level"`
		Steps []struct {
			N    int    `json:"n"`
			Step string `json:"step"`
		} `json:"steps"`
		Notes []string `json:"notes"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		fmt.Fprintln(os.Stderr, "Error: the steps could not be read")
		clierr.Exit1()
	}
	if done != "" {
		fmt.Println(done)
	}
	open := "locked: only the Operator can change them"
	if out.Open {
		open = "open: the Orchestrator can add and remove steps"
	}
	fmt.Printf("Workflow steps (level %s; %s):\n", out.Level, open)
	for _, s := range out.Steps {
		fmt.Printf("  %d. %s\n", s.N, s.Step)
	}
	for _, n := range out.Notes {
		fmt.Printf("  note: %s\n", n)
	}
}
