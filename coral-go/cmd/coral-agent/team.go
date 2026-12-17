package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/hooks"
)

const teamLaunchUsage = `Usage: coral-agent team launch <dir> --name "<team name>" --member Orchestrator [--member "Role[:type[:model]]"]... [--prompt P]`

// cmdTeam is "coral-agent team launch" (#27314): the seat of a team whose Orchestrator access allows new teams starts one, linked to its own, through POST /api/board/{team}/teams.
func cmdTeam(args []string) {
	if len(args) == 0 || args[0] != "launch" {
		fmt.Fprintln(os.Stderr, teamLaunchUsage)
		os.Exit(2) // usage
	}
	var dirs, flagArgs []string
	for i := 1; i < len(args); i++ {
		if strings.HasPrefix(args[i], "-") {
			flagArgs = append(flagArgs, args[i])
			if !strings.Contains(args[i], "=") && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				flagArgs = append(flagArgs, args[i+1])
				i++
			}
		} else {
			dirs = append(dirs, args[i])
		}
	}
	fs := flag.NewFlagSet("team launch", flag.ContinueOnError)
	name := fs.String("name", "", "The new team's name (one no team has or had)")
	var members repeatedFlag
	fs.Var(&members, "member", "A member, Role[:type[:model]]; repeat for more. Exactly one is the Orchestrator")
	prompt := fs.String("prompt", "", "The job, given to the new team's Orchestrator")
	fs.Usage = func() {
		fmt.Fprintln(os.Stderr, teamLaunchUsage)
		fs.PrintDefaults()
	}
	clihelp.ParseFlags(fs, flagArgs, func() string { return commandUsage("team", nil) })
	if len(dirs) != 1 || strings.TrimSpace(*name) == "" || len(members) == 0 {
		fmt.Fprintln(os.Stderr, teamLaunchUsage)
		os.Exit(2)
	}
	dir, err := filepath.Abs(dirs[0])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Invalid directory %s: %v\n", dirs[0], err)
		clierr.Exit1()
	}
	var list []map[string]string
	for _, m := range members {
		parts := strings.SplitN(m, ":", 3) // a model's own name may hold a colon
		one := map[string]string{"role": strings.TrimSpace(parts[0])}
		if len(parts) > 1 && strings.TrimSpace(parts[1]) != "" {
			one["agent_type"] = strings.TrimSpace(parts[1])
		}
		if len(parts) > 2 && strings.TrimSpace(parts[2]) != "" {
			one["model"] = strings.TrimSpace(parts[2])
		}
		list = append(list, one)
	}
	team := ownTeam()
	if team == "" {
		fmt.Fprintln(os.Stderr, "Only an agent on a team can start another team: this session is on no team.")
		clierr.Exit1()
	}
	body := map[string]any{"working_dir": dir, "team_name": *name, "members": list, "prompt": *prompt}
	// Each member's CLI is checked and started in turn, so the call is allowed what the server allows a team launch.
	timeout := 2*time.Minute + time.Duration(len(list))*10*time.Second
	data, status, err := apiCall("POST", "/api/board/"+url.PathEscape(team)+"/teams", body, timeout)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
	var result map[string]any
	json.Unmarshal(data, &result)
	if status != http.StatusOK {
		msg, _ := result["message"].(string)
		if msg == "" {
			msg, _ = result["error"].(string)
		}
		if msg == "" {
			msg = clierr.Describe(nil, status, data)
		}
		fmt.Fprintf(os.Stderr, "Error starting the team: %s\n", clitext.Clean(msg))
		clierr.Exit1()
	}
	board, _ := result["board_id"].(string)
	fmt.Printf("Started team %s in %s, linked to yours\n", clitext.Clean(*name), dir)
	agents, _ := result["agents"].([]any)
	for _, a := range agents {
		m, _ := a.(map[string]any)
		who, _ := m["name"].(string)
		if failed, _ := m["error"].(string); failed != "" {
			fmt.Printf("  %s: not started: %s\n", clitext.Clean(who), clitext.Clean(failed))
			continue
		}
		mode, _ := m["permission_mode"].(string)
		fmt.Printf("  %s: started (permission mode %s)\n", clitext.Clean(who), clitext.Clean(mode))
	}
	printLaunchNotice(os.Stdout, result)
	fmt.Printf("  Message its Orchestrator: coral-board send --board %s \"...\"\n", clitext.Clean(board))
}

// ownTeam is the board this agent session is seated on, from the state file coral-board keeps for it; "" outside a session or on no team.
func ownTeam() string {
	session := os.Getenv("CORAL_SESSION_NAME")
	if session == "" {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(cliauth.DataDir(), hooks.BoardStateFileName(session)))
	if err != nil {
		return ""
	}
	var state struct {
		Project string `json:"project"`
	}
	if json.Unmarshal(data, &state) != nil {
		return ""
	}
	return state.Project
}
