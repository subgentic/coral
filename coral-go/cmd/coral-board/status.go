package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
)

// runBoardStatus returns the same JSON used by the availability dashboard.
// Reading status never marks messages read, claims work, or assigns tasks.
func runBoardStatus(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	project := fs.String("board", "", "Board name (defaults to current subscription)")
	activity := fs.Bool("activity", false, "Include private bounded activity for open-task agents (Orchestrator/Operator only)")
	active := fs.Bool("active", false, "Exclude sleeping, auto-asleep, and archived agents with 0 open tasks")
	compact := fs.Bool("compact", false, "Omit verbose fields such as working_mode prose and empty task arrays")
	fs.Bool("json", true, "Accepted for consistency: status always prints JSON")
	fs.SetOutput(io.Discard) // the error is printed once, by the caller
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("usage: coral-board status [--board NAME] [--active] [--compact] [--activity] [--json]")
	}
	if *project == "" {
		st := loadState()
		if st == nil || st.Project == "" {
			return fmt.Errorf("not subscribed to a board; use --board NAME")
		}
		*project = st.Project
	}
	path := "/" + url.PathEscape(*project) + "/status"
	if *activity {
		path += "?activity=1&subscriber_id=" + url.QueryEscape(resolveSubscriberID())
	}
	data, status, err := apiCallRaw(http.MethodGet, path, nil)
	if err != nil {
		return err
	}
	if status != http.StatusOK {
		return fmt.Errorf("board status failed: %s", clierr.Describe(nil, status, data))
	}
	// A board with no subscriber, message or open task is not there (#285): not found (6), not an empty board's "No queue health
	// issues". A server from before the "exists" field says nothing, and its answer is printed as it was.
	var probe struct {
		Exists *bool `json:"exists"`
	}
	if json.Unmarshal(data, &probe) == nil && probe.Exists != nil && !*probe.Exists {
		clierr.Note(clierr.NotFound)
		return fmt.Errorf("Board not found: %s (coral-board projects lists the boards)", *project)
	}
	if *active || *compact {
		filtered, err := filterBoardStatus(data, *active, *compact)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(out, string(filtered))
		return err
	}
	var pretty bytes.Buffer
	if err := json.Indent(&pretty, data, "", "  "); err != nil {
		return err
	}
	_, err = fmt.Fprintln(out, pretty.String())
	return err
}

// filterBoardStatus applies client-side --active and --compact reductions to the /status JSON
// payload without losing 64-bit integer precision (#28327).
func filterBoardStatus(data []byte, active, compact bool) ([]byte, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var payload map[string]any
	if err := dec.Decode(&payload); err != nil {
		return nil, err
	}
	if rawAgents, ok := payload["agents"].([]any); ok {
		agents := make([]any, 0, len(rawAgents))
		for _, item := range rawAgents {
			agent, ok := item.(map[string]any)
			if !ok {
				agents = append(agents, item)
				continue
			}
			if active && isInactiveStatusAgent(agent) {
				continue
			}
			if compact {
				agent = compactStatusAgent(agent)
			}
			agents = append(agents, agent)
		}
		payload["agents"] = agents
	}
	if compact {
		delete(payload, "team")
		delete(payload, "exists")
		delete(payload, "artifacts_rev")
		delete(payload, "artifacts_all_rev")
		if wm, ok := payload["working_mode"].(map[string]any); ok {
			delete(wm, "instructions")
			delete(wm, "custom_instructions")
		}
		for _, key := range []string{"unassigned_tasks", "health_report"} {
			if items, ok := payload[key].([]any); ok && len(items) == 0 {
				delete(payload, key)
			}
		}
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(payload); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

// isInactiveStatusAgent reports whether an agent row should be hidden by --active:
// sleeping, auto-asleep, or archived with zero open tasks.
func isInactiveStatusAgent(agent map[string]any) bool {
	if statusAgentOpenTasks(agent) > 0 {
		return false
	}
	avail, _ := agent["availability"].(string)
	if avail == "sleeping" || avail == "archived" {
		return true
	}
	reason, _ := agent["reason"].(string)
	return strings.Contains(strings.ToLower(reason), "auto-asleep")
}

func statusAgentOpenTasks(agent map[string]any) int {
	if n, ok := statusJSONInt(agent["open_tasks"]); ok && n > 0 {
		return n
	}
	if tasks, ok := agent["tasks"].([]any); ok && len(tasks) > 0 {
		return len(tasks)
	}
	return 0
}

func statusJSONInt(v any) (int, bool) {
	switch n := v.(type) {
	case json.Number:
		i, err := n.Int64()
		return int(i), err == nil
	case float64:
		return int(n), true
	case int:
		return n, true
	case int64:
		return int(n), true
	default:
		return 0, false
	}
}

func compactStatusAgent(agent map[string]any) map[string]any {
	out := make(map[string]any, 6)
	name, _ := agent["name"].(string)
	if v, ok := agent["name"]; ok {
		out["name"] = v
	}
	if sub, ok := agent["subscriber_id"].(string); ok && sub != "" && sub != name {
		out["subscriber_id"] = sub
	}
	if v, ok := agent["availability"]; ok {
		out["availability"] = v
	}
	if v, ok := agent["open_tasks"]; ok {
		out["open_tasks"] = v
	}
	if reason, ok := agent["reason"].(string); ok && reason != "" {
		out["reason"] = reason
	}
	if tasks, ok := agent["tasks"].([]any); ok && len(tasks) > 0 {
		out["tasks"] = tasks
	}
	if wait, ok := agent["waiting_on"]; ok && wait != nil {
		out["waiting_on"] = wait
	}
	if act, ok := agent["activity"].(string); ok && act != "" {
		out["activity"] = act
	}
	return out
}
