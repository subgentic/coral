package jsonl

import (
	"bytes"
	"encoding/json"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Background jobs in a Claude Code transcript (task #26260, spec #26256). Claude Code writes three records Coral reads, each by its TOP-LEVEL shape only:
//   - an assistant record whose message.content has a tool_use (Bash, PowerShell, Monitor, TaskStop): the command and the description;
//   - the user record with that call's tool_result, whose top-level toolUseResult names the job (backgroundTaskId + backgroundOutputPath for a shell, taskId for a Monitor);
//   - a queue-operation "enqueue" record whose content is the job's <task-notification>: the end, with "(exit code N)" in the summary.
// Text inside a tool result or a message is never searched: a notification printed by a command is part of that command's output and starts no job and ends none (the tests print one).
// Claude Code does not publish these records; each field is read tolerantly and a missing one means no event.

// ClaudeBgEvent is one thing a line told about a job.
type ClaudeBgEvent struct {
	Op         string // "start", "end" or "stop"
	TaskID     string
	ToolUseID  string
	Kind       string // shell, monitor
	Command    string
	Desc       string
	OutputPath string
	Exit       *int
	Status     string // for an end: exited, failed, stopped, lost (the store's words)
	At         time.Time
	StartedAt  time.Time // an end record that knows when the job started (Codex: its end minus its duration; agy: the notice's age)
	Output     string    // Codex and agy: the output the end record carried (bounded here; the store redacts and cuts it)
}

// BgEvent is ClaudeBgEvent under the name the Codex and agy readers use for the same thing.
type BgEvent = ClaudeBgEvent

// ClaudeBgParser follows one transcript. It remembers the calls it saw start (bounded), to give a result its command; the zero value is ready to use.
type ClaudeBgParser struct {
	uses  map[string]claudeBgUse
	order []string
}

type claudeBgUse struct{ name, command, desc, taskID string }

const claudeBgUsesMax = 512

var (
	bgToolNames = map[string]bool{"Bash": true, "PowerShell": true, "Monitor": true, "TaskStop": true}
	bgIDRe      = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`)
	bgNotifyRe  = regexp.MustCompile(`(?s)^<task-notification>\s*<task-id>([^<]{1,64})</task-id>\s*<tool-use-id>([^<]{1,64})</tool-use-id>\s*<output-file>([^<]{1,500})</output-file>\s*<status>([A-Za-z_-]{1,24})</status>\s*<summary>([^<]*)</summary>\s*(?:<event>[^<]{0,64}</event>\s*)?</task-notification>$`)
	bgExitRe    = regexp.MustCompile(`^(\d{1,3})(?:\D|$)`)
	bgSessionRe = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,80}$`)

	bgAsstKey   = []byte(`"tool_use"`)
	bgResultKey = []byte(`"toolUseResult"`)
	bgQueueKey  = []byte(`task-notification`)
)

func validBgID(s string) bool { return bgIDRe.MatchString(s) && !strings.Contains(s, "..") }

// Reset forgets what the parser remembered (a replaced or truncated transcript).
func (p *ClaudeBgParser) Reset() { p.uses, p.order = nil, nil }

func (p *ClaudeBgParser) remember(id string, u claudeBgUse) {
	if p.uses == nil {
		p.uses = map[string]claudeBgUse{}
	}
	if _, ok := p.uses[id]; !ok {
		p.order = append(p.order, id)
	}
	p.uses[id] = u
	for len(p.order) > claudeBgUsesMax {
		delete(p.uses, p.order[0])
		p.order = p.order[1:]
	}
}

// Line reads one transcript line and returns what it said about background jobs (usually nothing). sessionID is the Claude session whose transcript it is: an output path is kept only when it lies in that session's folder.
func (p *ClaudeBgParser) Line(line []byte, sessionID string) []ClaudeBgEvent {
	switch {
	case bytes.Contains(line, bgQueueKey) && bytes.Contains(line, []byte(`"queue-operation"`)):
		return p.notification(line, sessionID)
	case bytes.Contains(line, bgResultKey) && bytes.Contains(line, []byte(`"type":"user"`)):
		return p.result(line, sessionID)
	case bytes.Contains(line, bgAsstKey) && bytes.Contains(line, []byte(`"assistant"`)):
		p.assistant(line)
	}
	return nil
}

type claudeBgRecord struct {
	Type        string          `json:"type"`
	Operation   string          `json:"operation"`
	Content     json.RawMessage `json:"content"`
	Timestamp   string          `json:"timestamp"`
	IsSidechain bool            `json:"isSidechain"`
	Message     struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
	ToolUseResult json.RawMessage `json:"toolUseResult"`
}

func parseBgRecord(line []byte) (rec claudeBgRecord, at time.Time, ok bool) {
	if json.Unmarshal(line, &rec) != nil || rec.IsSidechain {
		return rec, at, false
	}
	at, _ = time.Parse(time.RFC3339Nano, rec.Timestamp)
	return rec, at, true
}

func (p *ClaudeBgParser) assistant(line []byte) {
	rec, _, ok := parseBgRecord(line)
	if !ok || rec.Type != "assistant" {
		return
	}
	var blocks []struct {
		Type  string `json:"type"`
		ID    string `json:"id"`
		Name  string `json:"name"`
		Input struct {
			Command     string `json:"command"`
			Description string `json:"description"`
			TaskID      string `json:"task_id"`
		} `json:"input"`
	}
	if json.Unmarshal(rec.Message.Content, &blocks) != nil { // content may be a plain string: no call
		return
	}
	for _, b := range blocks {
		if b.Type != "tool_use" || !validBgID(b.ID) {
			continue
		}
		if !bgToolNames[b.Name] { // remembered by name only: a result of any other tool (an MCP server's, a Read's) is never a job
			p.remember(b.ID, claudeBgUse{name: "other"})
			continue
		}
		u := claudeBgUse{name: b.Name, command: b.Input.Command, desc: b.Input.Description}
		if b.Name == "TaskStop" && validBgID(b.Input.TaskID) {
			u.taskID = b.Input.TaskID
		}
		p.remember(b.ID, u)
	}
}

func (p *ClaudeBgParser) result(line []byte, sessionID string) []ClaudeBgEvent {
	rec, at, ok := parseBgRecord(line)
	if !ok || rec.Type != "user" {
		return nil
	}
	var blocks []struct {
		Type      string `json:"type"`
		ToolUseID string `json:"tool_use_id"`
		IsError   bool   `json:"is_error"`
	}
	if json.Unmarshal(rec.Message.Content, &blocks) != nil {
		return nil
	}
	var res struct {
		BackgroundTaskID     string `json:"backgroundTaskId"`
		BackgroundOutputPath string `json:"backgroundOutputPath"`
		TaskID               string `json:"taskId"`
	}
	if json.Unmarshal(rec.ToolUseResult, &res) != nil { // a string or an array result is no job
		return nil
	}
	var out []ClaudeBgEvent
	for _, b := range blocks {
		if b.Type != "tool_result" || !validBgID(b.ToolUseID) {
			continue
		}
		u, known := p.uses[b.ToolUseID]
		if known && !bgToolNames[u.name] {
			continue
		}
		switch {
		case known && u.name == "TaskStop":
			if !b.IsError && u.taskID != "" {
				out = append(out, ClaudeBgEvent{Op: "stop", TaskID: u.taskID, ToolUseID: b.ToolUseID, Status: "stopped", At: at})
			}
		case known && u.name == "Monitor" && !b.IsError && validBgID(res.TaskID):
			out = append(out, ClaudeBgEvent{Op: "start", TaskID: res.TaskID, ToolUseID: b.ToolUseID, Kind: "monitor", Command: u.command, Desc: u.desc, At: at})
		case (!known || u.name == "Bash" || u.name == "PowerShell") && !b.IsError && validBgID(res.BackgroundTaskID):
			out = append(out, ClaudeBgEvent{Op: "start", TaskID: res.BackgroundTaskID, ToolUseID: b.ToolUseID, Kind: "shell", Command: u.command, Desc: u.desc,
				OutputPath: ClaudeBgOutputPath(res.BackgroundOutputPath, res.BackgroundTaskID, sessionID), At: at})
		}
	}
	return out
}

func (p *ClaudeBgParser) notification(line []byte, sessionID string) []ClaudeBgEvent {
	rec, at, ok := parseBgRecord(line)
	if !ok || rec.Type != "queue-operation" || rec.Operation != "enqueue" {
		return nil
	}
	var content string
	if json.Unmarshal(rec.Content, &content) != nil { // content is a string; a list is not a notification
		return nil
	}
	if len(content) > 8192 {
		return nil
	}
	m := bgNotifyRe.FindStringSubmatch(content)
	if m == nil || !validBgID(m[1]) || !validBgID(m[2]) {
		return nil
	}
	taskID, toolUseID, outFile, word, summary := m[1], m[2], m[3], m[4], unescapeXML(m[5])
	ev := ClaudeBgEvent{Op: "end", TaskID: taskID, ToolUseID: toolUseID, Kind: "shell", At: at, OutputPath: ClaudeBgOutputPath(outFile, taskID, sessionID)}
	if strings.HasPrefix(summary, "Monitor ") {
		ev.Kind = "monitor"
	}
	// "Background command "<cmd>" completed (exit code N)": the code follows the LAST "(exit code " (the command is quoted text before it).
	if i := strings.LastIndex(summary, "(exit code "); i >= 0 {
		if mm := bgExitRe.FindStringSubmatch(summary[i+len("(exit code "):]); mm != nil {
			if n, err := strconv.Atoi(mm[1]); err == nil && n >= 0 && n <= 255 {
				ev.Exit = &n
			}
		}
	}
	switch word {
	case "completed":
		ev.Status = "exited"
		if ev.Exit != nil && *ev.Exit != 0 {
			ev.Status = "failed"
		}
	case "failed", "error":
		ev.Status = "failed"
	case "killed", "stopped", "cancelled", "canceled":
		ev.Status = "stopped"
	default:
		ev.Status = "lost" // a status this reader does not know: it ended, how is not said
	}
	if q := strings.Index(summary, `"`); q >= 0 {
		if r := strings.LastIndex(summary, `" `); r > q {
			ev.Command = summary[q+1 : r]
		}
	}
	return []ClaudeBgEvent{ev}
}

func unescapeXML(s string) string {
	return strings.NewReplacer("&lt;", "<", "&gt;", ">", "&quot;", `"`, "&apos;", "'", "&amp;", "&").Replace(s)
}

// ClaudeBgOutputPath is p when it is where Claude Code puts a job's output for this Claude session and task (<root>/claude-<uid>/<project>/<session>/tasks/<task>.output), else "". It checks the text only; the output
// route checks the file system again when it reads, so nothing a transcript says is opened without that.
func ClaudeBgOutputPath(p, taskID, sessionID string) string {
	if p == "" || len(p) > 512 || strings.ContainsAny(p, "\x00\r\n") || !validBgID(taskID) {
		return ""
	}
	if !bgSessionRe.MatchString(sessionID) {
		return ""
	}
	q := strings.ReplaceAll(p, `\`, "/")
	if strings.Contains(q, "..") {
		return ""
	}
	parts := strings.Split(strings.TrimRight(q, "/"), "/")
	n := len(parts)
	if n < 6 || parts[n-1] != taskID+".output" || parts[n-2] != "tasks" || parts[n-3] != sessionID || !strings.HasPrefix(parts[n-5], "claude-") || parts[n-4] == "" {
		return ""
	}
	return path.Clean(q) // the slash form: the reader converts
}
