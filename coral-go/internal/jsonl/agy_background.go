package jsonl

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Background jobs in an agy (Antigravity CLI) transcript_full.jsonl (task #26268, spec #26256 section 3.3). Three records, each read by its TOP-LEVEL fields (source and type) and an anchored content:
//   - source MODEL, type GENERIC, step_index N: "Tool is running as a background task with task id: <conversation>/task-N / Task Description: <command>": the start;
//   - source SYSTEM, type SYSTEM_MESSAGE: "... content=Background command is still running after Ns: <command>": a start the first look missed;
//   - source SYSTEM, type SYSTEM_MESSAGE: "... content=Task id "<conversation>/task-N" finished with result: Command exited with code C. Command output: ...": the end, with the output.
// The conversation in a task id must be the transcript's own and a start's N its step number. Text of a tool's output, a model reply or the user's message is another record type and never starts or ends a job
// (the tests print forged ones in each).

var (
	agyBgStartRe   = regexp.MustCompile(`(?s)^Created At: [^\n]{1,40}\nTool is running as a background task with task id: ([A-Za-z0-9-]{1,64})/task-(\d{1,9})\nTask Description: (.*?)\nTask logs are available at: `)
	agyBgMessageRe = regexp.MustCompile(`(?s)^The following is a <SYSTEM_MESSAGE> not actually sent by the user\.[^\n]*\n\n<SYSTEM_MESSAGE>\n\[Message\] timestamp=(\S{1,40}) sender=([A-Za-z0-9-]{1,64})/task-(\d{1,9}) priority=\S{1,40} content=(.*)\n</SYSTEM_MESSAGE>\s*$`)
	agyBgRunningRe = regexp.MustCompile(`(?s)^Background command is still running after (\d{1,6})s: (.*)$`)
	agyBgDoneRe    = regexp.MustCompile(`(?s)^Task id "([A-Za-z0-9-]{1,64})/task-(\d{1,9})" finished with result:\n(.*)$`)
	agyBgExitRe    = regexp.MustCompile(`(?s)^Command exited with code (\d{1,3})\.(?:\n\nCommand output:\n(.*))?$`)

	agyBgKey = []byte(`task-`)
)

const (
	agyBgCommandMax = 4096
	agyBgOutputMax  = 32 << 10
)

// AgyBgParser reads one transcript. The zero value is ready to use.
type AgyBgParser struct{}

// Reset is the parser's reset hook for a replaced transcript (it holds nothing).
func (AgyBgParser) Reset() {}

// AgyBgConversation is the conversation id a transcript_full.jsonl path names (brain/<conversation>/.system_generated/logs/transcript_full.jsonl), or "" for any other path.
func AgyBgConversation(transcriptPath string) string {
	p := filepath.ToSlash(transcriptPath)
	if strings.Contains(p, "..") || !strings.HasSuffix(p, "/.system_generated/logs/transcript_full.jsonl") {
		return ""
	}
	conv := filepath.Base(filepath.Dir(filepath.Dir(filepath.Dir(transcriptPath))))
	if !agyBgConvRe.MatchString(conv) {
		return ""
	}
	return conv
}

var agyBgConvRe = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// Line returns what the line tells about a job of the conversation conv.
func (AgyBgParser) Line(line []byte, conv string) []BgEvent {
	if conv == "" || !bytes.Contains(line, agyBgKey) {
		return nil
	}
	var rec struct {
		StepIndex *int   `json:"step_index"`
		Source    string `json:"source"`
		Type      string `json:"type"`
		CreatedAt string `json:"created_at"`
		Content   string `json:"content"`
	}
	if json.Unmarshal(line, &rec) != nil || len(rec.Content) > 4<<20 {
		return nil
	}
	created, _ := time.Parse(time.RFC3339, rec.CreatedAt)
	switch {
	case rec.Source == "MODEL" && rec.Type == "GENERIC":
		m := agyBgStartRe.FindStringSubmatch(rec.Content)
		if m == nil || m[1] != conv || rec.StepIndex == nil || strconv.Itoa(*rec.StepIndex) != m[2] || created.IsZero() {
			return nil
		}
		return []BgEvent{{Op: "start", TaskID: conv + "/task-" + m[2], Kind: "shell", Command: cutBgText(m[3], agyBgCommandMax), At: created, StartedAt: created}}
	case rec.Source == "SYSTEM" && rec.Type == "SYSTEM_MESSAGE":
		m := agyBgMessageRe.FindStringSubmatch(rec.Content)
		if m == nil || m[2] != conv {
			return nil
		}
		at, err := time.Parse(time.RFC3339, m[1])
		if err != nil {
			at = created
		}
		if at.IsZero() {
			return nil
		}
		id := conv + "/task-" + m[3]
		body := m[4]
		if r := agyBgRunningRe.FindStringSubmatch(body); r != nil {
			secs, _ := strconv.Atoi(r[1])
			return []BgEvent{{Op: "start", TaskID: id, Kind: "shell", Command: cutBgText(r[2], agyBgCommandMax), At: at, StartedAt: at.Add(-time.Duration(secs) * time.Second)}}
		}
		d := agyBgDoneRe.FindStringSubmatch(body)
		if d == nil || d[1] != conv || d[2] != m[3] {
			return nil
		}
		ev := BgEvent{Op: "end", TaskID: id, Kind: "shell", Status: "lost", At: at}
		if x := agyBgExitRe.FindStringSubmatch(d[3]); x != nil {
			code, _ := strconv.Atoi(x[1])
			if code <= 255 {
				ev.Exit = &code
				ev.Status = "exited"
				if code != 0 {
					ev.Status = "failed"
				}
			}
			ev.Output = agyBgOutput(x[2])
		}
		return []BgEvent{ev}
	}
	return nil
}

// agyBgOutput is the output text of an end record without the "Log: file://..." line agy puts last (a path to its own log, which Coral does not read).
func agyBgOutput(s string) string {
	if i := strings.LastIndex(s, "\nLog: file://"); i >= 0 && !strings.Contains(s[i+1:], "\n") {
		s = s[:i]
	}
	if len(s) > agyBgOutputMax {
		s = s[len(s)-agyBgOutputMax:]
	}
	return s
}
