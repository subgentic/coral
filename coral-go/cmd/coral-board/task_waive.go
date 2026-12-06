package main

import (
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
)

// cmdTaskWaive is "task waive <id> --rule NAME --reason TEXT": the Operator waives one playbook rule on one task (#24790). An agent's call is refused by the server.
func cmdTaskWaive(st *boardState, args []string) {
	const usage = "Usage: coral-board task waive <task-id> --rule reviewers|evidence:pull_request|evidence:commit --reason \"why\"   (the Operator only)"
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, usage)
		clierr.Exit1()
	}
	id, err := strconv.ParseInt(args[0], 10, 64)
	if err != nil || id <= 0 {
		fmt.Fprintf(os.Stderr, "Invalid task ID: %s\n%s\n", args[0], usage)
		clierr.Exit1()
	}
	fs := flag.NewFlagSet("task-waive", flag.ContinueOnError)
	rule := fs.String("rule", "", "The rule to waive: reviewers, evidence:pull_request or evidence:commit")
	reason := fs.String("reason", "", "Why (required, one line)")
	clihelp.ParseFlags(fs, args[1:], func() string { return usage })
	if *rule == "" || *reason == "" {
		fmt.Fprintln(os.Stderr, usage)
		clierr.Exit1()
	}
	data, status, err := apiCallRaw("POST", fmt.Sprintf("/%s/tasks/%d/waive", url.PathEscape(st.Project), id), map[string]string{"rule": *rule, "reason": *reason})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	if status != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Error: %s\n", clierr.Describe(nil, status, data))
		clierr.Exit1()
	}
	fmt.Printf("Waived the rule %s on task #%d: %s\n", *rule, id, *reason)
}
