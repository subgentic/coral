package jsonl

import (
	"bytes"
	"encoding/json"
	"strings"
	"time"
)

// Background jobs in a Codex rollout (task #26268, spec #26256 section 3.2). Codex writes one record when a command ends: event_msg / item_completed with item.type CommandExecution, holding the command, its exit
// code, its duration and its output. No record says a command started, so a Codex job is known at its end only (the footer's "N background terminals running" is still the count of the running ones). Only that
// top-level shape is read: a record of another type, or the same words inside a command's output, is nothing.
//
// Every command is a CommandExecution; a job is one that outlived the first wait (Codex's exec_command yields after 10 s), so a command that ran less than CodexBgMinDuration is not listed.

// CodexBgMinDuration is how long a command ran before it counts as a background job.
const CodexBgMinDuration = 10 * time.Second

const (
	codexBgOutputMax  = 32 << 10
	codexBgCommandMax = 4096
)

var codexBgKey = []byte(`"CommandExecution"`)

// CodexBgParser reads one rollout. The zero value is ready to use.
type CodexBgParser struct{}

// Reset is the parser's reset hook for a replaced rollout (it holds nothing).
func (CodexBgParser) Reset() {}

// Line returns the end of the job the line records, if it records one.
func (CodexBgParser) Line(line []byte) []BgEvent {
	if !bytes.Contains(line, codexBgKey) {
		return nil
	}
	var rec struct {
		Timestamp time.Time `json:"timestamp"`
		Type      string    `json:"type"`
		Payload   struct {
			Type string `json:"type"`
			Item struct {
				Type      string          `json:"type"`
				ID        string          `json:"id"`
				ProcessID json.RawMessage `json:"process_id"`
				Command   json.RawMessage `json:"command"`
				Status    string          `json:"status"`
				ExitCode  *int            `json:"exit_code"`
				Duration  struct {
					Secs  int64 `json:"secs"`
					Nanos int64 `json:"nanos"`
				} `json:"duration"`
				Output string `json:"aggregated_output"`
			} `json:"item"`
		} `json:"payload"`
	}
	if json.Unmarshal(line, &rec) != nil || rec.Type != "event_msg" || rec.Payload.Type != "item_completed" || rec.Payload.Item.Type != "CommandExecution" || rec.Timestamp.IsZero() {
		return nil
	}
	it := rec.Payload.Item
	if it.Duration.Secs < 0 || it.Duration.Nanos < 0 || it.Duration.Nanos >= 1e9 || it.Duration.Secs > 7*24*3600 {
		return nil
	}
	dur := time.Duration(it.Duration.Secs)*time.Second + time.Duration(it.Duration.Nanos)
	if dur < CodexBgMinDuration {
		return nil
	}
	id := codexBgID(it.ID, it.ProcessID)
	if id == "" {
		return nil
	}
	cmd := codexBgCommand(it.Command)
	if cmd == "" {
		return nil
	}
	status := "exited"
	switch it.Status {
	case "completed":
		if it.ExitCode != nil && *it.ExitCode != 0 {
			status = "failed"
		}
	case "failed":
		status = "failed"
	default:
		status = "lost" // a status this reader does not know: ended, outcome unknown
	}
	out := it.Output
	if len(out) > codexBgOutputMax {
		out = out[len(out)-codexBgOutputMax:]
	}
	exit := it.ExitCode
	if exit != nil && (*exit < 0 || *exit > 255) {
		exit = nil
	}
	return []BgEvent{{Op: "end", TaskID: id, Kind: "terminal", Command: cmd, Exit: exit, Status: status, At: rec.Timestamp, StartedAt: rec.Timestamp.Add(-dur), Output: out}}
}

// codexBgID is the record's own id ("exec-<uuid>"); the OS process id alone is not unique, so it is used only when there is no id.
func codexBgID(id string, pid json.RawMessage) string {
	if validBgID(id) {
		return id
	}
	p := strings.Trim(strings.TrimSpace(string(pid)), `"`)
	if p != "" && len(p) <= 20 && strings.Trim(p, "0123456789") == "" {
		return "pid-" + p
	}
	return ""
}

// codexBgCommand is the command a shell ran: the third word of ["/bin/zsh","-lc","<command>"], else the words joined.
func codexBgCommand(raw json.RawMessage) string {
	var words []string
	if json.Unmarshal(raw, &words) != nil {
		var one string
		if json.Unmarshal(raw, &one) != nil {
			return ""
		}
		return cutBgText(one, codexBgCommandMax)
	}
	if len(words) == 3 && strings.HasPrefix(words[1], "-") && strings.HasSuffix(words[1], "c") {
		return cutBgText(words[2], codexBgCommandMax)
	}
	return cutBgText(strings.Join(words, " "), codexBgCommandMax)
}

func cutBgText(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return strings.ToValidUTF8(s[:max], "")
}
