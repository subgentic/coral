package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// MOCK_AGENT_SCRIPT_DIR=<folder> (#25117) makes the mock a scripted agent for the playbook workflow tests: when the folder holds <agent name>.sh, the mock runs it with sh once, in the agent's own
// environment (its session token, CORAL_URL, a coral-board in MOCK_AGENT_CORAL_BOARD), so the script calls the real coral-board and coral-agent commands in order like an agent would. The first
// prompt Coral handed the agent is saved to <folder>/<agent name>.prompt and named in MOCK_AGENT_PROMPT_FILE (the Orchestrator reads its brief from it). The script's output goes to
// <folder>/<agent name>.log and its exit code to <folder>/<agent name>.exit, so a test can tell a script that failed from one that is still going. The mock stays up afterwards, as an idle agent.
// A name with no script, or no MOCK_AGENT_SCRIPT_DIR, changes nothing.

var scriptNameRe = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// agentScriptPath is the script an agent called name would run in dir, or "" when there is none.
func agentScriptPath(dir, name string) string {
	if dir == "" || name == "" {
		return ""
	}
	p := filepath.Join(dir, scriptNameRe.ReplaceAllString(name, "_")+".sh")
	if st, err := os.Stat(p); err != nil || !st.Mode().IsRegular() {
		return ""
	}
	return p
}

// startScript runs the agent's script in the background and returns whether there was one.
func startScript(dir, name, prompt string) bool {
	script := agentScriptPath(dir, name)
	if script == "" {
		return false
	}
	base := strings.TrimSuffix(script, ".sh")
	promptFile := base + ".prompt"
	_ = os.WriteFile(promptFile, []byte(prompt), 0o600)
	go func() {
		logf, err := os.Create(base + ".log")
		if err != nil {
			return
		}
		defer logf.Close()
		cmd := exec.Command("sh", script)
		cmd.Env = append(os.Environ(), "MOCK_AGENT_PROMPT_FILE="+promptFile, "MOCK_AGENT_NAME="+name)
		if cb := coralBoard(); cb != "" {
			cmd.Env = append(cmd.Env, "MOCK_AGENT_CORAL_BOARD="+cb)
		}
		cmd.Stdout, cmd.Stderr = logf, logf
		code := "0"
		if err := cmd.Run(); err != nil {
			code = "1"
			if ee, ok := err.(*exec.ExitError); ok {
				code = strings.TrimSpace(strings.TrimPrefix(ee.ProcessState.String(), "exit status "))
			}
		}
		_ = os.WriteFile(base+".exit", []byte(code+"\n"), 0o600)
	}()
	return true
}

func firstNonEmptyStr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}
