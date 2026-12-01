package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
	"github.com/subgentic/coral/internal/hooks"
)

// cmdLaunch starts an agent through the server's launch API, so it gets the
// same defaults (agent type, model, permission mode) and shows up in the UI
// like one started from + New Agent.
func cmdLaunch(args []string) {
	var dir string
	var flagArgs []string
	for i := 0; i < len(args); i++ {
		if strings.HasPrefix(args[i], "-") {
			flagArgs = append(flagArgs, args[i])
			if !strings.Contains(args[i], "=") && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				flagArgs = append(flagArgs, args[i+1])
				i++
			}
		} else if dir == "" {
			dir = args[i]
		}
	}

	fs := flag.NewFlagSet("launch", flag.ContinueOnError)
	agentType := fs.String("type", "", "Agent type: claude, codex, agy, pi or terminal (default: your Coral setting)")
	name := fs.String("name", "", "Display name")
	model := fs.String("model", "", "Model (default: your Coral setting for the agent type)")
	prompt := fs.String("prompt", "", "Initial prompt")
	boardID := fs.String("board", "", "Join this board: its id (coral-board's state, or GET /api/board/projects). An agent seated on a team whose Orchestrator access is on joins its own team when this is not given")
	worktree := fs.Bool("worktree", false, "Start the agent in its own git worktree task-N (needs --task N); remove it later with: coral-board stop NAME --remove-worktree")
	task := fs.Int64("task", 0, "The task number the agent is started for; with --worktree it names the worktree: task-N")
	// Its permissions (task #23378): the same mode names and capability strings as a team file (agent_docs/team-config.md), translated per CLI by the server as a team's are. An agent's launch is held
	// to its own mode and capabilities: a wider ask is refused with the reason.
	permissionMode := fs.String("permission-mode", "", "Permission mode: default, plan, acceptEdits, auto, dontAsk or bypassPermissions (default: your Coral setting; an agent's launch never above its own)")
	var allow, deny repeatedFlag
	fs.Var(&allow, "allow", "A capability it may use, as in a team file's capabilities (file_read, file_write, shell, shell:<pattern>, web_access, git_write, agent_spawn, notebook); repeat for more")
	fs.Var(&deny, "deny", "A capability it may not use; repeat for more")
	fs.Usage = func() {
		fmt.Fprintln(os.Stderr, `Usage: coral-agent launch [dir] [--type T] [--name N] [--model M] [--prompt P] [--board ID] [--permission-mode M] [--allow CAP]... [--deny CAP]... [--worktree --task N]`)
		fs.PrintDefaults()
	}
	clihelp.ParseFlags(fs, flagArgs, func() string { return commandUsage(os.Args[1], os.Args[2:]) })

	if dir == "" {
		dir = "."
	}
	absDir, err := filepath.Abs(dir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Invalid directory %s: %v\n", dir, err)
		clierr.Exit1()
	}
	if info, err := os.Stat(absDir); err != nil || !info.IsDir() {
		fmt.Fprintf(os.Stderr, "Not a directory: %s\n", absDir)
		clierr.Exit1()
	}

	body := map[string]any{"working_dir": absDir}
	for key, val := range map[string]string{
		"agent_type": *agentType, "display_name": *name, "model": *model, "prompt": *prompt,
		"board_id":        *boardID, // joins that existing board (#3536); never starts one
		"permission_mode": *permissionMode,
	} {
		if val != "" {
			body[key] = val
		}
	}
	if len(allow) > 0 || len(deny) > 0 {
		body["capabilities"] = map[string][]string{"allow": allow, "deny": deny}
	}

	if *worktree {
		if *task <= 0 {
			fmt.Fprintln(os.Stderr, "--worktree needs --task N: the worktree is called task-N")
			clierr.Exit1()
		}
		body["worktree_task"] = *task
	} else if *task != 0 {
		fmt.Fprintln(os.Stderr, "--task N goes with --worktree")
		clierr.Exit1()
	}

	// Launching checks the agent CLI and starts its session, which can take a
	// few seconds, so this call gets longer than the task calls.
	data, status, err := apiCall("POST", "/api/sessions/launch", body, 60*time.Second)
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
		fmt.Fprintf(os.Stderr, "Error launching agent: %s\n", msg)
		clierr.Exit1()
	}

	// Older servers don't echo agent_type back.
	launchedType, _ := result["agent_type"].(string)
	if launchedType == "" {
		launchedType = *agentType
	}
	sessionName, _ := result["session_name"].(string)
	label := strings.TrimSpace(launchedType + " agent")
	if *name != "" {
		label = *name
		if launchedType != "" {
			label += " (" + launchedType + ")"
		}
	}
	fmt.Printf("Launched %s in %s\n", label, absDir)
	if wt, _ := result["worktree"].(map[string]any); wt != nil {
		if n, _ := wt["name"].(string); n != "" {
			fmt.Printf("  Own worktree: %s (coral-board stop %q --remove-worktree takes it away when it is clean; the branch is kept)\n", n, label)
		}
	}
	fmt.Printf("  Session: %s\n", sessionName)
	printLaunchNotice(os.Stdout, result)
	fmt.Printf("  Open Coral to work with it: %s\n", hooks.RedactedURL(serverURL))
}

// printLaunchNotice says what the server answered about permissions (#14353, Security's MUST 3): the mode the agent started in, where to lower it, and, until the owner has read it in the
// dashboard, the first-launch notice. A server that answers none of these (an older one) prints nothing.
func printLaunchNotice(w io.Writer, result map[string]any) {
	if mode, _ := result["permission_mode"].(string); mode != "" {
		fmt.Fprintf(w, "  Permission mode: %s\n", mode)
	}
	if lower, _ := result["permission_lowering"].(string); lower != "" {
		fmt.Fprintf(w, "  %s\n", lower)
	}
	if d, ok := result["launch_disclosure"].(map[string]any); ok {
		if text, _ := d["text"].(string); text != "" {
			fmt.Fprintf(w, "  Notice: %s\n", text)
		}
	}
}

// repeatedFlag is a flag given more than once (--allow file_read --allow shell): each value in order, blanks dropped.
type repeatedFlag []string

func (r *repeatedFlag) String() string { return strings.Join(*r, ",") }

func (r *repeatedFlag) Set(v string) error {
	if v = strings.TrimSpace(v); v != "" {
		*r = append(*r, v)
	}
	return nil
}
