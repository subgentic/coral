package main

// Codex mode (#24081): MOCK_AGENT_CODEX=1, or a stand-in named codex, answers as the Codex CLI does, not as Claude Code. Coral reads a Codex agent's chat and state from its rollout file,
// <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl, which names the Coral session by the marker in the developer instructions Coral passes as -c developer_instructions=<text>
// (transcriptlink.BindCodexByMarker, no hook needed). So the stand-in writes that file in Codex's records: session_meta, the developer message with the instructions, then for each turn
// task_started, the person's message (as an event and as a response item), an optional tool call and its output, the answer (phase final_answer) and task_complete.
//
// The turn's answer and tool come from the same script as the Claude mode (MOCK_AGENT_REPLIES, replies.go). A scripted tool with "run": true is run for real (sh -c, 30 s at most, in the agent's
// folder, with the agent's own environment): that is how a walk with no live model creates a task, asks the person a question (coral-board post --ask) or submits a review file.

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// codexMode reports whether this process answers as Codex.
func codexMode() bool {
	if os.Getenv("MOCK_AGENT_CODEX") == "1" {
		return true
	}
	base := strings.ToLower(strings.TrimSuffix(filepath.Base(os.Args[0]), ".exe"))
	return base == "codex"
}

// codexInstructionsArg is the text of -c developer_instructions=<text> (the launch passes it so), "" when there is none.
func codexInstructionsArg(args []string) string {
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "-c" || args[i] == "--config" {
			if v, ok := strings.CutPrefix(args[i+1], "developer_instructions="); ok {
				return strings.Trim(v, "\"")
			}
		}
	}
	return ""
}

// codexRollout is the stand-in's rollout file.
type codexRollout struct {
	mu           sync.Mutex
	path         string
	thread       string
	cwd          string
	model        string
	instructions string
	started      bool
	turns        int

	script     []scriptedReply
	scriptRead bool
	unkeyed    int
}

// newCodexRollout prepares the rollout for a Codex started with args; nil when the home cannot be found.
func newCodexRollout(args []string, model string) *codexRollout {
	home := os.Getenv("CODEX_HOME")
	if home == "" {
		h, err := os.UserHomeDir()
		if err != nil || h == "" {
			return nil
		}
		home = filepath.Join(h, ".codex")
	}
	if model == "" {
		model = "gpt-5-codex"
	}
	cwd, _ := os.Getwd()
	now := time.Now()
	thread := newUUID()
	name := fmt.Sprintf("rollout-%s-%s.jsonl", now.Format("2006-01-02T15-04-05"), thread)
	return &codexRollout{
		path:         filepath.Join(home, "sessions", now.Format("2006"), now.Format("01"), now.Format("02"), name),
		thread:       thread,
		cwd:          cwd,
		model:        model,
		instructions: codexInstructionsArg(args),
	}
}

func codexRecord(at time.Time, kind string, payload map[string]any) map[string]any {
	return map[string]any{"timestamp": at.UTC().Format("2006-01-02T15:04:05.000Z"), "type": kind, "payload": payload}
}

func codexMessage(at time.Time, role, partType, text, phase string) map[string]any {
	p := map[string]any{"type": "message", "role": role, "content": []any{map[string]any{"type": partType, "text": text}}}
	if phase != "" {
		p["phase"] = phase
	}
	return codexRecord(at, "response_item", p)
}

// Turn appends one turn answering prompt. Errors are reported, not fatal.
func (c *codexRollout) Turn(prompt string) error {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.turns++
	if !c.scriptRead {
		c.script, c.scriptRead = loadScriptedReplies(), true
	}
	sr := scriptedReplyFor(c.script, &c.unkeyed, prompt)
	start := time.Now()
	var lines []map[string]any
	if !c.started {
		c.started = true
		lines = append(lines,
			codexRecord(start, "session_meta", map[string]any{"id": c.thread, "timestamp": start.UTC().Format(time.RFC3339), "cwd": c.cwd, "originator": "codex_cli_rs", "cli_version": "0.99.0", "source": "cli"}),
			codexMessage(start, "developer", "input_text", c.instructions, ""),
			codexRecord(start, "turn_context", map[string]any{"cwd": c.cwd, "model": c.model}),
		)
	}
	lines = append(lines,
		codexRecord(start, "event_msg", map[string]any{"type": "task_started"}),
		codexRecord(start, "event_msg", map[string]any{"type": "user_message", "message": prompt}),
		codexMessage(start, "user", "input_text", prompt, ""),
	)
	var tool *scriptedTool
	if sr != nil {
		tool = sr.Tool
	}
	if tool != nil {
		id := "call_mock" + strings.ReplaceAll(newUUID(), "-", "")[:16]
		args, _ := json.Marshal(map[string]any{"command": []string{"bash", "-lc", tool.Command}})
		lines = append(lines, codexRecord(start.Add(300*time.Millisecond), "response_item", map[string]any{"type": "function_call", "name": "shell", "call_id": id, "arguments": string(args)}))
		output := tool.Output
		if tool.Run {
			if err := appendJSONLines(c.path, lines); err != nil { // the call is in the rollout while it runs, as Codex records it: the turn is open until it ends
				return err
			}
			lines = nil
			output = runScriptedCommand(tool.Command)
		}
		out, _ := json.Marshal(map[string]any{"output": output, "metadata": map[string]any{"exit_code": 0}})
		lines = append(lines, codexRecord(time.Now(), "response_item", map[string]any{"type": "function_call_output", "call_id": id, "output": string(out)}))
	}
	text := fmt.Sprintf("Mock reply %d to: %s", c.turns, firstLine(prompt))
	if sr != nil {
		text = sr.Text
	} else if readyMode() {
		text = readyReply(prompt)
	}
	end := time.Now().Add(100 * time.Millisecond)
	lines = append(lines,
		codexMessage(end, "assistant", "output_text", text, "final_answer"),
		codexRecord(end, "event_msg", map[string]any{"type": "agent_message", "message": text, "phase": "final_answer"}),
		codexRecord(end.Add(50*time.Millisecond), "event_msg", map[string]any{"type": "task_complete", "last_agent_message": text}),
	)
	return appendJSONLines(c.path, lines)
}

// runScriptedCommand runs a scripted tool's command for real and returns what it printed.
func runScriptedCommand(command string) string {
	cmd := exec.Command("sh", "-c", command)
	done := make(chan struct{})
	var out []byte
	var err error
	go func() { out, err = cmd.CombinedOutput(); close(done) }()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		<-done
		return strings.TrimSpace(string(out)) + "\n[mock-agent] killed after 30 s"
	}
	if err != nil {
		return strings.TrimSpace(string(out)) + "\n[mock-agent] " + err.Error()
	}
	return strings.TrimSpace(string(out))
}

// appendJSONLines appends lines to the file at path, making its folders.
func appendJSONLines(path string, lines []map[string]any) error {
	var buf strings.Builder
	for _, l := range lines {
		b, err := json.Marshal(l)
		if err != nil {
			return err
		}
		buf.Write(b)
		buf.WriteByte('\n')
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.WriteString(buf.String()); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
