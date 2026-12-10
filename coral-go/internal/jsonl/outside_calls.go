package jsonl

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"regexp"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/outcalls"
)

// OutCall is one tool call of a session, reduced to what the Outside calls card keeps: when it happened and which outside services it reached (task #25490).
// The command, the address and every argument are classified inside this file and dropped: nothing returned names one.
type OutCall struct {
	At        time.Time
	Class     outcalls.Class
	Services  []string
	Invisible bool
}

var (
	outToolUseKey  = []byte(`"tool_use"`)
	outCodexKeys   = [][]byte{[]byte(`"custom_tool_call"`), []byte(`"function_call"`)}
	codexCmdRe     = regexp.MustCompile(`cmd\s*:\s*("(?:[^"\\]|\\.)*")`)
	codexToolNames = regexp.MustCompile(`tools\.([A-Za-z0-9_]+)\(`)
)

// OutsideCalls reads the session's transcript (Claude or Codex) for the tool calls in [from, to) and classifies each by the outside service it reaches. ok is false for another agent type or a session with
// no transcript: no figures, never zeros. A transcript last written before from has no call in the range and is not opened.
func (r *SessionReader) OutsideCalls(sessionID, workingDir, agentType string, from, to time.Time) ([]OutCall, bool) {
	if agentType != at.Claude && agentType != at.Codex {
		return nil, false
	}
	path := resolveTranscriptPathMode(sessionID, workingDir, agentType, true)
	if path == "" {
		return nil, false
	}
	fi, err := os.Stat(path)
	if err != nil || !fi.Mode().IsRegular() {
		return nil, false
	}
	if fi.ModTime().Before(from) {
		return nil, true
	}
	f, err := openTranscript(path, agentType)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	if off := seekTimestamp(f, fi.Size(), from); off > 0 {
		if _, err := f.Seek(off, 0); err != nil {
			return nil, false
		}
	}
	var out []OutCall
	br := bufio.NewReaderSize(f, 256*1024)
	for {
		line, err := br.ReadBytes('\n')
		if err != nil {
			break // the end, or a line not finished yet
		}
		line = bytes.TrimRight(line, "\r\n")
		var calls []outcalls.Result
		var at0 time.Time
		if agentType == at.Codex {
			calls, at0 = codexLineCalls(line)
		} else {
			calls, at0 = claudeLineCalls(line)
		}
		if at0.IsZero() || at0.Before(from) || !at0.Before(to) {
			continue
		}
		for _, c := range calls {
			out = append(out, OutCall{At: at0, Class: c.Class, Services: c.Services, Invisible: c.Invisible})
		}
	}
	return out, true
}

func claudeLineCalls(line []byte) ([]outcalls.Result, time.Time) {
	if !bytes.Contains(line, outToolUseKey) || len(line) == 0 || line[0] != '{' {
		return nil, time.Time{}
	}
	var e struct {
		Type      string `json:"type"`
		Timestamp string `json:"timestamp"`
		Message   struct {
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	}
	if json.Unmarshal(line, &e) != nil || e.Type != "assistant" {
		return nil, time.Time{}
	}
	t, err := time.Parse(time.RFC3339Nano, e.Timestamp)
	if err != nil {
		return nil, time.Time{}
	}
	var blocks []struct {
		Type  string `json:"type"`
		Name  string `json:"name"`
		Input struct {
			Command string `json:"command"`
			URL     string `json:"url"`
		} `json:"input"`
	}
	if json.Unmarshal(e.Message.Content, &blocks) != nil {
		return nil, time.Time{}
	}
	var out []outcalls.Result
	for _, b := range blocks {
		if b.Type == "tool_use" {
			out = append(out, outcalls.Tool(b.Name, b.Input.Command, b.Input.URL))
		}
	}
	return out, t
}

func codexLineCalls(line []byte) ([]outcalls.Result, time.Time) {
	if len(line) == 0 || line[0] != '{' || !bytes.Contains(line, outCodexKeys[0]) && !bytes.Contains(line, outCodexKeys[1]) {
		return nil, time.Time{}
	}
	var e struct {
		Type      string `json:"type"`
		Timestamp string `json:"timestamp"`
		Payload   struct {
			Type      string `json:"type"`
			Name      string `json:"name"`
			Input     string `json:"input"`
			Arguments string `json:"arguments"`
		} `json:"payload"`
	}
	if json.Unmarshal(line, &e) != nil || e.Type != "response_item" {
		return nil, time.Time{}
	}
	t, err := time.Parse(time.RFC3339Nano, e.Timestamp)
	if err != nil {
		return nil, time.Time{}
	}
	var out []outcalls.Result
	switch e.Payload.Type {
	case "custom_tool_call": // code that calls tools: each cmd: "..." is a shell call, each other tools.name( is a tool
		cmds := codexCmdRe.FindAllStringSubmatch(e.Payload.Input, -1)
		for _, m := range cmds {
			var c string
			if json.Unmarshal([]byte(m[1]), &c) == nil {
				out = append(out, outcalls.Tool("exec_command", c, ""))
			}
		}
		for _, m := range codexToolNames.FindAllStringSubmatch(e.Payload.Input, -1) {
			if m[1] != "exec_command" {
				out = append(out, outcalls.Tool(codexToolName(m[1]), "", ""))
			}
		}
		if len(out) == 0 {
			out = append(out, outcalls.Tool("tool:"+e.Payload.Name, "", ""))
		}
	case "function_call":
		if e.Payload.Name == "exec_command" || e.Payload.Name == "shell" {
			var a struct {
				Cmd     string          `json:"cmd"`
				Command json.RawMessage `json:"command"`
			}
			_ = json.Unmarshal([]byte(e.Payload.Arguments), &a)
			cmd := a.Cmd
			if cmd == "" {
				var s string
				if json.Unmarshal(a.Command, &s) == nil {
					cmd = s
				} else {
					var parts []string
					if json.Unmarshal(a.Command, &parts) == nil {
						cmd = joinWords(parts)
					}
				}
			}
			out = append(out, outcalls.Tool("exec_command", cmd, ""))
		} else {
			out = append(out, outcalls.Tool(codexToolName(e.Payload.Name), "", ""))
		}
	default:
		return nil, time.Time{}
	}
	return out, t
}

// codexToolName keeps an MCP tool's own name (so it is its server) and gives any other tool a name that is not a shell tool.
func codexToolName(n string) string {
	if len(n) > 5 && n[:5] == "mcp__" {
		return n
	}
	return "tool:" + n
}

func joinWords(p []string) string {
	var b bytes.Buffer
	for i, w := range p {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString("'" + w + "'")
	}
	return b.String()
}
