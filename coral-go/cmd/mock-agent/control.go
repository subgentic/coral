package main

// MOCK_AGENT_CONTROL_DIR=<folder> (#27255, goal #457): a test drives the mock through files, with no port and no server endpoint. The mock reads <folder>/<session id>/<name>.json in name order (the
// writer renames each into place), does what it says and writes <name>.done beside it: {"id": ...} or {"error": ...}. tests/frontend/coral_mock.mjs is the writer. The folder must be under a temp
// folder, as ready mode's transcript must be. Unset, nothing changes.
//
//	{"verb":"say","text":...}                          an assistant message in the transcript; id = the entry's uuid
//	{"verb":"user","text":...}                         a person's turn; id = the entry's uuid
//	{"verb":"tool","name":...,"command":...,"output":...,"is_error":true,"delay_ms":500}  a tool call, then its result; id = the tool_use id
//	{"verb":"busy","seconds":30} | {"verb":"idle"}     MOCK_BUSY, and the Escape that ends it (or dismisses a menu)
//	{"verb":"upload","file":"/abs/path"}               coral-agent artifact upload as this agent (it holds the session token the route needs); id = the coral://artifacts/<digest> link
//	{"verb":"ask","kind":"question|question-text|permission|dialog","name":...}  the menu and its hooks; id = the tool_use id of the built-in menus

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type controlCommand struct {
	Verb    string  `json:"verb"`
	Text    string  `json:"text"`
	Name    string  `json:"name"`
	Command string  `json:"command"`
	Output  string  `json:"output"`
	IsError bool    `json:"is_error"`
	DelayMS int     `json:"delay_ms"`
	Seconds float64 `json:"seconds"`
	Kind    string  `json:"kind"`
	File    string  `json:"file"`
}

type controlReply struct {
	ID    string `json:"id,omitempty"`
	Error string `json:"error,omitempty"`
}

// boxMu guards the input box between the keyboard's reads and the control folder's commands; boxAccess is set once raw-input mode has its box.
var (
	boxMu     sync.Mutex
	boxAccess atomic.Pointer[func(func(*inputBox, func(string)))]
)

// controlFolder is this agent's command folder, or "" when the channel is off: unset, a folder that is not under a temp folder, or a session id that is not a uuid (it names the folder).
func controlFolder(root, sessionID string) (string, error) {
	if root == "" {
		return "", nil
	}
	if !filepath.IsAbs(root) || !underTemp(root) {
		return "", fmt.Errorf("MOCK_AGENT_CONTROL_DIR %q is not under a temp folder: ignored", root)
	}
	if !sessionIDRe.MatchString(sessionID) {
		return "", errors.New("MOCK_AGENT_CONTROL_DIR: no session id: ignored")
	}
	return filepath.Join(root, sessionID), nil
}

// startControl serves this agent's command folder until the mock ends.
func startControl(root, sessionID string, tr *transcript) {
	dir, err := controlFolder(root, sessionID)
	if err != nil {
		sayErrf("[mock-agent] %v\n", err)
		return
	}
	if dir == "" {
		return
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		sayErrf("[mock-agent] control: %v\n", err)
		return
	}
	go func() {
		for {
			serveControl(dir, tr)
			time.Sleep(50 * time.Millisecond) // sleep-ok: the poll of the command folder
		}
	}()
}

// serveControl runs the commands waiting in dir, in name order.
func serveControl(dir string, tr *transcript) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".json") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	for _, name := range names {
		path := filepath.Join(dir, name)
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var reply controlReply
		var c controlCommand
		if err := json.Unmarshal(data, &c); err != nil {
			reply.Error = "not a command: " + err.Error()
		} else if reply.ID, err = runControl(c, tr); err != nil {
			reply.Error = err.Error()
		}
		if err := os.Remove(path); err != nil {
			continue // it stays and would run again: say nothing done
		}
		out, _ := json.Marshal(reply)
		writeAtomic(strings.TrimSuffix(path, ".json")+".done", string(out))
	}
}

func runControl(c controlCommand, tr *transcript) (string, error) {
	switch c.Verb {
	case "say", "user", "tool":
		if tr == nil {
			return "", errors.New("this mock writes no transcript (start it with MOCK_AGENT_READY=1)")
		}
		if c.Verb == "tool" {
			return tr.tool(c)
		}
		if strings.TrimSpace(c.Text) == "" {
			return "", errors.New(c.Verb + " needs text")
		}
		if c.Verb == "user" {
			return tr.userSays(c.Text)
		}
		busy := false
		_ = withBox(func(b *inputBox, _ func(string)) { busy = b.isBusy() })
		return tr.say(c.Text, busy)
	case "busy":
		secs := c.Seconds
		if secs <= 0 {
			secs = 30
		}
		return "", withBox(func(_ *inputBox, submit func(string)) { submit(fmt.Sprintf("MOCK_BUSY %g", secs)) })
	case "idle":
		return "", withBox(func(b *inputBox, submit func(string)) { b.feed([]byte{0x1b}, submit) })
	case "ask":
		return askControl(c)
	case "upload":
		return uploadControl(c.File)
	}
	return "", fmt.Errorf("unknown verb %q", c.Verb)
}

var artifactLink = regexp.MustCompile(`coral://artifacts/[0-9a-f]{64}`)

// uploadControl uploads a file with the agent's own tool, so the server sees the agent's session token (the upload route takes no other caller), and returns the link it prints. The tool is the
// one on PATH, or the one beside this program (a test run builds them into one folder).
func uploadControl(file string) (string, error) {
	if !filepath.IsAbs(file) {
		return "", errors.New("upload needs the absolute path of a file")
	}
	if st, err := os.Stat(file); err != nil || st.IsDir() {
		return "", fmt.Errorf("upload: %s is not a file", file)
	}
	tool, err := exec.LookPath("coral-agent")
	if err != nil {
		self, serr := os.Executable()
		if serr != nil {
			return "", errors.New("upload: coral-agent is not on PATH")
		}
		tool = filepath.Join(filepath.Dir(self), "coral-agent")
		if _, serr := os.Stat(tool); serr != nil {
			return "", errors.New("upload: coral-agent is not on PATH or beside the mock")
		}
	}
	out, err := exec.Command(tool, "artifact", "upload", file).CombinedOutput()
	if link := artifactLink.FindString(string(out)); link != "" {
		return link, nil
	}
	msg := strings.TrimSpace(string(out))
	if len(msg) > 300 {
		msg = msg[:300]
	}
	return "", fmt.Errorf("upload failed (%v): %s", err, msg)
}

// askControl types the control line for a menu, so its hooks are those a typed line gives.
func askControl(c controlCommand) (string, error) {
	line, id := "", ""
	switch c.Kind {
	case "question", "":
		line, id = "MOCK_ASK_QUESTION", "toolu_mock_q_"
	case "question-text":
		line, id = "MOCK_ASK_QUESTION_TEXT", "toolu_mock_q_"
	case "permission":
		line, id = "MOCK_ASK_PERMISSION", "toolu_mock_"
	case "dialog":
		if c.Name == "" {
			return "", errors.New("ask dialog needs a name")
		}
		line = "MOCK_DIALOG " + c.Name
	default:
		return "", fmt.Errorf("unknown ask kind %q", c.Kind)
	}
	var session string
	if err := withBox(func(b *inputBox, submit func(string)) { session = b.session; submit(line) }); err != nil {
		return "", err
	}
	if id != "" {
		id += session
	}
	return id, nil
}

// withBox runs fn on the input box, as the keyboard's reader would; it waits up to 10 s for the box of a mock that is still starting.
func withBox(fn func(*inputBox, func(string))) error {
	for i := 0; i < 200; i++ {
		if access := boxAccess.Load(); access != nil {
			(*access)(fn)
			return nil
		}
		time.Sleep(50 * time.Millisecond) // sleep-ok: a poll of the pointer above, 10 s at most
	}
	return errors.New("this mock has no input box (start it with MOCK_AGENT_READY=1)")
}

// say appends an assistant message; while a turn is open it does not end it.
func (t *transcript) say(text string, busy bool) (string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	start := time.Now()
	reply := t.common("assistant", start)
	var stop any = "end_turn"
	if busy {
		stop = nil
	}
	reply["message"] = t.assistantMessage([]any{map[string]any{"type": "text", "text": text}}, stop)
	reply["requestId"] = "req_mock" + strings.ReplaceAll(newUUID(), "-", "")[:20]
	lines := []map[string]any{reply}
	if !busy {
		end := t.common("system", start)
		end["subtype"], end["durationMs"], end["messageCount"], end["isMeta"] = "turn_duration", 100, 2, false
		lines = append(lines, end)
	}
	return reply["uuid"].(string), t.append(lines)
}

func (t *transcript) userSays(text string) (string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	user := t.common("user", time.Now())
	user["message"] = map[string]any{"role": "user", "content": text}
	user["permissionMode"] = "default"
	return user["uuid"].(string), t.append([]map[string]any{user})
}

// tool appends a call and, delay_ms later, its result.
func (t *transcript) tool(c controlCommand) (string, error) {
	name := c.Name
	if name == "" {
		name = "Bash"
	}
	id := "toolu_mock" + strings.ReplaceAll(newUUID(), "-", "")[:20]
	t.mu.Lock()
	call := t.common("assistant", time.Now())
	call["message"] = t.assistantMessage([]any{map[string]any{"type": "tool_use", "id": id, "name": name, "input": map[string]any{"command": c.Command, "description": "Run " + c.Command}}}, "tool_use")
	call["requestId"] = "req_mock" + strings.ReplaceAll(newUUID(), "-", "")[:20]
	err := t.append([]map[string]any{call})
	t.mu.Unlock()
	if err != nil {
		return "", err
	}
	time.Sleep(time.Duration(c.DelayMS) * time.Millisecond) // sleep-ok: the delay the command asked for
	t.mu.Lock()
	defer t.mu.Unlock()
	result := t.common("user", time.Now())
	result["message"] = map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": c.Output, "is_error": c.IsError}}}
	result["toolUseResult"] = map[string]any{"stdout": c.Output, "stderr": "", "interrupted": false}
	return id, t.append([]map[string]any{result})
}

func (t *transcript) assistantMessage(content []any, stop any) map[string]any {
	return map[string]any{
		"model": t.model, "id": "msg_mock" + strings.ReplaceAll(newUUID(), "-", "")[:20], "type": "message", "role": "assistant",
		"content": content, "stop_reason": stop, "stop_sequence": nil,
		"usage": map[string]any{"input_tokens": 1200, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 9000, "output_tokens": 80, "service_tier": "standard"},
	}
}
