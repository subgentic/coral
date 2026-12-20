package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/url"
	"os"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
	"github.com/subgentic/coral/internal/clitext"
)

// coral-board restart <member> (#15112): the board's Orchestrator restarts an agent of its board as a fresh session with the settings it was launched with, under the Operator's grant
// (route POST /api/board/{project}/agents/{member}/restart). --model restarts it onto another model and changes nothing else (task #28310). The server decides everything; its sentence is what is printed.

const restartUsageText = `Usage: coral-board restart <member> [--board <project>] [--when-idle] [--model <id>]

  Restart an agent of this board as a fresh session (no context) with the settings it was launched with: the same CLI, model, mode, folder, board seat and job title. The board says who restarted whom.

  --model <id> restarts it onto that model instead, a full model ID its CLI lists (for example claude-sonnet-5-5; an alias such as sonnet is refused). Nothing else changes, and later restarts and wakes keep
  the new model. The board says which model.

  Only the board's Orchestrator, and only while the Operator has switched on "the orchestrator may wake, sleep, stop and start agents" for the board: any other caller, or the switch off, is refused with
  the server's reason. It counts toward the hourly cap shared with wake. An agent in the middle of a turn is refused; with --when-idle the restart is queued for its next idle (dropped after two hours).`

func cmdRestart() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, restartUsageText)
		os.Exit(2)
	}
	member, args := os.Args[2], os.Args[3:]
	if strings.HasPrefix(member, "-") {
		for i, a := range os.Args[2:] {
			if !strings.HasPrefix(a, "-") && (i == 0 || (os.Args[2+i-1] != "--board" && os.Args[2+i-1] != "--model")) { // a flag's value is not the member
				member, args = a, append(append([]string{}, os.Args[2:2+i]...), os.Args[3+i:]...)
				break
			}
		}
	}
	fs := flag.NewFlagSet("restart", flag.ContinueOnError)
	boardFlag := fs.String("board", "", "The board (default: the one you joined)")
	whenIdle := fs.Bool("when-idle", false, "Queue the restart for the agent's next idle instead of refusing a busy one")
	modelFlag := fs.String("model", "", "Restart onto this model: a full model ID the agent's CLI lists, such as claude-sonnet-5-5")
	clihelp.ParseFlags(fs, args, func() string { return restartUsageText })
	member = strings.TrimSpace(member)
	if member == "" || strings.HasPrefix(member, "-") {
		fmt.Fprintf(os.Stderr, "Error: name the agent to restart.\n%s\n", restartUsageText)
		os.Exit(2)
	}
	project := strings.TrimSpace(*boardFlag)
	if project == "" {
		st := loadState()
		if st == nil {
			fmt.Fprintln(os.Stderr, "Not subscribed to any board. Run: coral-board join <project> --as <role> or give --board <project>")
			clierr.Exit1()
		}
		project = st.Project
	}
	path := fmt.Sprintf("/%s/agents/%s/restart", url.PathEscape(project), url.PathEscape(member))
	if *whenIdle {
		path += "?when_idle=1"
	}
	var body any
	model := strings.TrimSpace(*modelFlag)
	if model != "" {
		body = map[string]string{"model": model}
	}
	data := goalCall("POST", path, body, "restarting "+member, 200)
	var out struct {
		Restarted string `json:"restarted"`
		Queued    string `json:"queued"`
		Model     string `json:"model"`
	}
	_ = json.Unmarshal(data, &out)
	onto := ""
	if out.Model != "" {
		onto = " onto " + clitext.Clean(out.Model)
	}
	if out.Queued != "" {
		fmt.Printf("%s is busy: its restart%s is queued for its next idle.\n", clitext.Clean(out.Queued), onto)
		return
	}
	who := member
	if out.Restarted != "" {
		who = out.Restarted
	}
	if onto != "" {
		fmt.Printf("Restarted %s%s as a fresh session; its other launch settings are kept.\n", clitext.Clean(who), onto)
		return
	}
	fmt.Printf("Restarted %s as a fresh session with its launch settings.\n", clitext.Clean(who))
}
