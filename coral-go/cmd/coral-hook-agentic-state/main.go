// Command coral-hook-agentic-state reads Claude Code hook JSON from stdin,
// parses agent events (tool use, stop, notification, prompt), and posts
// them to the Coral dashboard activity timeline.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/claudeartifact"
	"github.com/subgentic/coral/internal/hooks"
	"github.com/subgentic/coral/internal/quota"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/sessionstate"
	"github.com/subgentic/coral/internal/transcriptlink"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--quota-statusline" { // Coral's statusLine command (task #28569): prints nothing, keeps only the validated rate_limits numbers
		func() {
			defer func() { recover() }()
			_ = quota.CaptureClaude(os.Stdin, filepath.Join(hooks.CoralDir(), "quota"), time.Now())
		}()
		return
	}
	hooks.InstallIdentity("coral-hook-agentic-state") // the agent session's token, sent with every request (#3387)
	defer func() {
		if r := recover(); r != nil {
			hooks.LogCrash(r)
		}
	}()

	d, opts, ok := readHookPayload(os.Stdin, os.Args[1:])
	if !ok {
		return
	}
	if opts.piGate { // Pi's resource gate (pi_gate.go): one line of refusal on standard output or nothing, and no event is recorded
		runPiGate(d)
		return
	}
	agyEvent := opts.agyEvent
	agyModel := agyModelOf(d, agyEvent)               // read before fromAgy rewrites the payload
	agyConversation := agyConversationOf(d, agyEvent) // read before fromAgy rewrites the payload
	if agyEvent != "" {
		// Antigravity CLI (agy) hooks (#3481): its payload names neither the event nor
		// the tool the way Claude's does; it is translated, and an event Coral doesn't
		// record is dropped here.
		var ok bool
		if d, ok = fromAgy(d, agyEvent); !ok {
			hooks.DebugLog(fmt.Sprintf("AGENTIC_STATE AGY_SKIPPED: %s", agyEvent))
			return
		}
	}

	if opts.hermesEvent != "" {
		var ok bool
		if d, ok = fromHermes(d, opts.hermesEvent); !ok { // only the allow-listed keys are read: nothing else in the payload reaches a post
			hooks.DebugLog("AGENTIC_STATE HERMES_SKIPPED")
			return
		}
	} else if len(os.Args) > 1 && contains(os.Args[1:], "--hermes") {
		return // --hermes named an event Coral does not record
	}

	var piStop map[string]any // the Stop a Pi shutdown event carries (fromPi's _pi_stop): read only for a --pi invocation, never from any other payload
	if opts.piEvent != "" {
		var ok bool
		if d, ok = fromPi(d, opts.piEvent); !ok { // only the allow-listed keys are read: nothing else in the payload reaches a post
			hooks.DebugLog("AGENTIC_STATE PI_SKIPPED")
			return
		}
		piStop, _ = d["_pi_stop"].(map[string]any)
		delete(d, "_pi_stop")
	} else if len(os.Args) > 1 && contains(os.Args[1:], "--pi") {
		return // --pi named an event Coral does not record
	}

	if piStop != nil {
		handle(piStop, opts, agyModel, agyConversation) // Pi's last event carries the Stop that has not been sent: Stop, then SessionEnd, in this order, in this one process (#11107 slice 1b)
	}
	handle(d, opts, agyModel, agyConversation)
}

// handle posts one hook event: the payload already in the Claude shape.
func handle(d map[string]any, opts hookArgs, agyModel, agyConversation string) {
	agyEvent, hooksRev := opts.agyEvent, opts.hooksRev
	hookType := hookTypeOf(d)
	hooks.DebugLog(fmt.Sprintf("AGENTIC_STATE INPUT: hook_type=%s argv=%v", hooks.LogID(hookType), os.Args[1:]))

	base := hooks.CoralBase()
	sessionID := hooks.ResolveSessionID(hooks.StrVal(d, "session_id"))
	bindTranscripts(d, sessionID, agyConversation)
	agentName := hooks.ResolveAgentName(d)
	if opts.hermesEvent != "" {
		agentName = hermesAgentName() // Hermes runs its hooks in its own install folder: the payload's folder is not the agent's
	}
	if agentName == "" {
		hooks.DebugLog(fmt.Sprintf("DROPPED (no agent_name): hook_type=%s", hookType))
		return
	}

	postAgyModel(base, agentName, sessionID, agyModel)

	if hookType == "PreToolUse" {
		why, run := recordPendingToolRun(base, agentName, sessionID, d, agyEvent, hooksRev)
		if why != "" && refusalApplies(agyEvent, os.Getenv("CORAL_SESSION_NAME")) {
			os.Stdout.Write(preToolDeny(why)) // the command is not run (#11157)
			hooks.DebugLog(fmt.Sprintf("PRETOOL_REFUSED: agent=%s", agentName))
		} else if run != "" && agyEvent == "" && strings.HasPrefix(os.Getenv("CORAL_SESSION_NAME"), "claude-") {
			if out := preToolRun(d, run); out != nil {
				os.Stdout.Write(out) // the agent's own command runs on the machine its slot is on (#17587)
				hooks.DebugLog(fmt.Sprintf("PRETOOL_RAN_THERE: agent=%s", agentName))
			}
		}
		return
	}

	// Claude's turn ended: if the agent has unread board messages, Coral hands them over
	// here and the agent goes on (#3481, #3475 3A); its turn didn't end, so no stop is
	// recorded. Any failure means no hand-off: the stop is recorded as usual.
	if hookType == "Stop" && agyEvent == "" && strings.HasPrefix(os.Getenv("CORAL_SESSION_NAME"), "claude-") {
		active, _ := d["stop_hook_active"].(bool)
		if out := turnEndHandoff(base, agentName, active); out != nil {
			os.Stdout.Write(out)
			hooks.DebugLog(fmt.Sprintf("TURN_END_HANDOFF: agent=%s", agentName))
			return
		}
	}

	event := parseAgenticEvent(d, hookType, sessionID)
	if event == nil {
		hooks.DebugLog(fmt.Sprintf("DROPPED (parse returned nil): hook_type=%s agent=%s", hookType, agentName))
		return
	}

	if hooksRev > 0 {
		event["hooks_rev"] = hooksRev // which hook set this agent loaded at launch (#3655 F3)
	}
	if mode := claudePermissionMode(d); mode != "" && agyEvent == "" && strings.HasPrefix(os.Getenv("CORAL_SESSION_NAME"), "claude-") {
		event["permission_mode"] = mode // the CLI's mode now (it follows Shift+Tab): the dashboard's Mode button reads it
	}
	if _, goOn := postEvent(base, agentName, hookType, event); !goOn {
		return
	}

	if hookType == "Stop" && opts.piEvent == "" { // not Pi's: its usage is read turn by turn from its session file, and this would count each turn twice (#11293)
		forwardTokenUsage(base, agentName, sessionID, d)
	}

	if hookType == "Stop" && opts.piEvent == "Stop" {
		// A Pi agent's turn has settled (agent_settled, not the Stop a shutdown event carries): ask Coral whether it has board messages to hand over, and say so to the extension on standard output (pi_delivery.go).
		piHandoff(base, agentName, os.Stdout)
	}

	hooks.DebugLog(fmt.Sprintf("DONE: agent=%s event_type=%s", agentName, event["event_type"]))
}

// readHookPayload reads the hook's stdin as the JSON object the CLI sent and the hook's own arguments (--session-clear marks the payload as a /clear). It reports false, having logged why, when
// there is nothing to record: stdin could not be read, the payload is over the size bound, or it is not JSON.
func readHookPayload(in io.Reader, args []string) (map[string]any, hookArgs, bool) {
	raw, ok, err := hooks.ReadStdin(in)
	if err != nil {
		hooks.DebugLog(fmt.Sprintf("AGENTIC_STATE STDIN_ERROR: %v", err))
		return nil, hookArgs{}, false
	}
	if !ok {
		hooks.DebugLog("AGENTIC_STATE DROPPED: the payload is over the size bound")
		return nil, hookArgs{}, false
	}

	hooks.DebugLog(fmt.Sprintf("AGENTIC_STATE RAW(%d)", len(raw))) // the size only: never the payload (#3571)

	var d map[string]any
	if err := json.Unmarshal(raw, &d); err != nil {
		hooks.DebugLog("AGENTIC_STATE JSON_ERROR")
		return nil, hookArgs{}, false
	}

	// --session-clear flag injects marker for /clear detection
	opts := parseArgs(args)
	if opts.sessionClear {
		d["_coral_session_clear"] = true
	}
	return d, opts, true
}

// hookTypeOf is the event's name: the CLIs name it hook_event_name, type, event or event_name.
func hookTypeOf(d map[string]any) string {
	for _, key := range []string{"hook_event_name", "type", "event", "event_name"} {
		if name, _ := d[key].(string); name != "" {
			return name
		}
	}
	return ""
}

// bindTranscripts links the Coral session to the CLI's own transcript: a Codex thread, or an agy conversation.
func bindTranscripts(d map[string]any, sessionID, agyConversation string) {
	if strings.HasPrefix(os.Getenv("CORAL_SESSION_NAME"), "codex-") {
		if threadID := codexThreadID(d); threadID != "" && threadID != sessionID {
			if err := transcriptlink.BindCodex(sessionID, threadID); err != nil {
				hooks.DebugLog(fmt.Sprintf("CODEX_LINK_FAILED: %v", err))
			}
		}
	}
	if strings.HasPrefix(os.Getenv("CORAL_SESSION_NAME"), "hermes-") && transcriptlink.IsSessionID(sessionID) {
		// Hermes keys its session rows by its own id, which every payload of its hooks names (fromHermes kept it only in the Hermes form): the link is what the chat reads them by (#11831).
		if id := hooks.StrVal(d, "session_id"); id != "" && id != sessionID {
			if err := transcriptlink.BindHermes(hooks.CoralDir(), sessionID, id); err != nil {
				hooks.DebugLog(fmt.Sprintf("HERMES_LINK_FAILED: %v", err))
			}
		}
	}
	if agyConversation != "" && transcriptlink.IsSessionID(sessionID) {
		// agy keys its transcript by its own conversation id: the link is what chat, history search and token usage find it by (#7764).
		if err := transcriptlink.BindAgy(sessionID, agyConversation); err != nil {
			hooks.DebugLog(fmt.Sprintf("AGY_LINK_FAILED: %v", err))
		}
	}
}

// postAgyModel tells Coral the model agy runs: it names its model in every payload, and Coral shows it on the session (#4588).
func postAgyModel(base, agentName, sessionID, agyModel string) {
	if agyModel == "" {
		return
	}
	report := map[string]any{"session_id": sessionID, "model": agyModel}
	if err := hooks.CoralPost(base, hooks.LivePath(agentName, "/context-window"), report); err != nil {
		hooks.DebugLog(fmt.Sprintf("AGY_MODEL_POST_FAILED: agent=%s err=%v", hooks.LogID(agentName), err))
	}
}

// recordPendingTool records the tool call that is starting (PreToolUse), so the chat can show what a permission prompt, question or plan approval is asking. It is not
// an activity event; its PostToolUse is.
func recordPendingTool(base, agentName, sessionID string, d map[string]any, agyEvent string, hooksRev int) (refuse string) {
	refuse, _ = recordPendingToolRun(base, agentName, sessionID, d, agyEvent, hooksRev)
	return refuse
}

// recordPendingToolRun is recordPendingTool, and also the command Coral says to run instead (run): the agent's own command wrapped to run on the machine its slot is on (#17587).
func recordPendingToolRun(base, agentName, sessionID string, d map[string]any, agyEvent string, hooksRev int) (refuse, run string) {
	pending := parsePendingTool(d, sessionID)
	if pending == nil {
		return "", ""
	}
	raw, err := hooks.CoralAPI(base, "POST", hooks.LivePath(agentName, "/pending-tool"), pending)
	if err != nil {
		hooks.DebugLog(fmt.Sprintf("PENDING_POST_FAILED: agent=%s tool=%v err=%v", agentName, pending["tool_name"], err))
	} else {
		// Coral answers "refuse" with the reason when the command stops processes by a pattern (pkill, killall): it is not a pending tool and the CLI is told not to run it.
		var r struct {
			Refuse string `json:"refuse"`
			Run    string `json:"run"`
		}
		if json.Unmarshal(raw, &r) == nil && r.Refuse != "" {
			return r.Refuse, ""
		} else if r.Run != "" {
			run = r.Run
		}
	}
	// agy sends no hook for a question to the user, only this PreToolUse: its ask_question always waits for the user, so the
	// request is recorded as Claude's PermissionRequest records it (#4819). A tool permission prompt is not known from here: the
	// server confirms those from the screen (it records the same event).
	if event := agyWaitEvent(d, agyEvent, sessionID); event != nil {
		if hooksRev > 0 {
			event["hooks_rev"] = hooksRev
		}
		if _, err := hooks.CoralAPI(base, "POST", hooks.LivePath(agentName, "/events"), event); err != nil {
			hooks.DebugLog(fmt.Sprintf("POST_FAILED: base=%s agent=%s event_type=%s err=%v", hooks.RedactedURL(base), agentName, event["event_type"], err))
		}
	}
	return "", run
}

// refusalApplies is whether Coral's refusal is written as this CLI's PreToolUse answer: a Claude or a Codex session (Codex 0.166.0's PreToolUse takes Claude's permissionDecision deny, #13647), and not an agy hook. Any other
// CLI is never told to hold a command: it runs.
func refusalApplies(agyEvent, sessionName string) bool {
	return agyEvent == "" && (strings.HasPrefix(sessionName, "claude-") || strings.HasPrefix(sessionName, "codex-"))
}

// timeoutNote is what the agent is told when its go test was given -timeout 60m (the Makefile value; internal/resources.GoTestTimeout).
const timeoutNote = "Coral added -timeout 60m to your go test (it had none; Go stops a package at 10 minutes otherwise, and internal/server/routes needs 25 to 32). Give your own -timeout to change it."

// preToolRun is the PreToolUse hook output that has Claude Code run run in place of the Bash command (updatedInput: the tool's whole input, its command replaced, the rest as the agent gave it). nil when the call
// carries no command to replace. It makes NO permission decision: the changed call goes through Claude's normal permission flow (prompt, rules and mode), evaluated against the changed input.
func preToolRun(d map[string]any, run string) []byte {
	in, _ := d["tool_input"].(map[string]any)
	if in == nil || run == "" {
		return nil
	}
	if _, ok := in["command"].(string); !ok {
		return nil
	}
	changed := make(map[string]any, len(in))
	for k, v := range in {
		changed[k] = v
	}
	changed["command"] = run
	hso := map[string]any{
		"hookEventName": "PreToolUse",
		"updatedInput":  changed, // no permissionDecision: Claude's own permission flow decides on the changed command, as it does for any call (an "allow" here would skip the prompt, Security's MUST on #17587)
	}
	if !strings.HasPrefix(run, "coral-board heavy run") { // a command run here with only its go test timeout added (#25358): the agent is told so, in the hook's own context and not in the command
		hso["additionalContext"] = timeoutNote
	}
	out, err := json.Marshal(map[string]any{"hookSpecificOutput": hso})
	if err != nil {
		return nil
	}
	return out
}

// preToolDeny is the PreToolUse hook output that stops the tool call and tells the agent why: Claude Code's permissionDecision "deny" with the reason.
func preToolDeny(reason string) []byte {
	out, err := json.Marshal(map[string]any{
		"hookSpecificOutput": map[string]any{
			"hookEventName":            "PreToolUse",
			"permissionDecision":       "deny",
			"permissionDecisionReason": reason,
		},
	})
	if err != nil {
		return nil
	}
	return out
}

// postEvent posts the activity event and reports whether it was sent. A tool call that ended (PostToolUse) is recorded without the agent waiting for Coral's answer; the Stop event
// keeps the full wait (its turn end is what the dashboard turns on, and the token count follows it).
// ok: Coral took it. goOn: the rest of the hook still runs: after a sent event, and after a Stop whose event Coral refused, so one failed write does not also hold back the agent's board messages.
func postEvent(base, agentName, hookType string, event map[string]any) (ok, goOn bool) {
	post := func() error {
		_, err := hooks.CoralAPI(base, "POST", hooks.LivePath(agentName, "/events"), event)
		return err
	}
	if hookType == "PostToolUse" {
		post = func() error { return hooks.CoralPost(base, hooks.LivePath(agentName, "/events"), event) }
	}
	if err := post(); err != nil {
		hooks.DebugLog(fmt.Sprintf("POST_FAILED: base=%s agent=%s event_type=%s err=%v", hooks.RedactedURL(base), agentName, event["event_type"], err))
		var refused *hooks.StatusError
		return false, hookType == "Stop" && errors.As(err, &refused)
	}
	return true, true
}

// forwardTokenUsage sends the token usage a Stop payload carries (when it carries any).
func forwardTokenUsage(base, agentName, sessionID string, d map[string]any) {
	if d["total_input_tokens"] == nil && d["total_output_tokens"] == nil && d["total_cost_usd"] == nil {
		return
	}
	tokenData := map[string]any{
		"session_id":    sessionID,
		"input_tokens":  d["total_input_tokens"],
		"output_tokens": d["total_output_tokens"],
		"cost_usd":      d["total_cost_usd"],
		"num_turns":     d["num_turns"],
	}
	_ = hooks.CoralPost(base, hooks.LivePath(agentName, "/token-usage"), tokenData)
}

// claudePermissionMode is the permission mode a Claude hook payload carries (permission_mode), when it is one of the six words the CLI has, and the empty string otherwise. The server checks again.
func claudePermissionMode(d map[string]any) string {
	m, _ := d["permission_mode"].(string)
	switch m {
	case "default", "acceptEdits", "plan", "auto", "bypassPermissions", "dontAsk":
		return m
	}
	return ""
}

// hookArgs are the hook's own arguments, from the command Coral installed.
type hookArgs struct {
	sessionClear bool   // --session-clear: a /clear
	agyEvent     string // --agy <event>: an Antigravity hook
	piGate       bool   // --pi tool_call: Coral's Pi extension asks whether a bash call must wait for a shared machine's slot (pi_gate.go)
	piEvent      string // --pi <event>: Coral's Pi extension (pi_events.go); only an event of piEventNames
	hermesEvent  string // --hermes <event>: Coral's entry in Hermes's config.yaml (hermes_events.go); only an event of hermesEventNames
	hooksRev     int    // --hooks-rev N: the hook set's revision (#3655 F3); 0 when absent or not a positive number
}

func parseArgs(args []string) hookArgs {
	var o hookArgs
	for i, arg := range args {
		switch {
		case arg == "--session-clear":
			o.sessionClear = true
		case arg == "--agy" && i+1 < len(args):
			o.agyEvent = args[i+1]
		case arg == "--pi" && i+1 < len(args):
			o.piEvent = piEventNames[args[i+1]]
			o.piGate = args[i+1] == "tool_call"
		case arg == "--hermes" && i+1 < len(args):
			o.hermesEvent = hermesEventNames[args[i+1]]
		case arg == "--hooks-rev" && i+1 < len(args):
			if n, err := strconv.Atoi(args[i+1]); err == nil && n > 0 {
				o.hooksRev = n
			}
		}
	}
	return o
}

// turnEndHandoff asks Coral whether to keep the agent going with its board messages,
// and returns the Stop hook output that does, or nil. Claude shows a blocking reason as
// "Stop hook error: <reason>" whatever it says, so the reason is short and the
// instruction is the additionalContext ("Stop hook feedback"); verified on 2.1.300.
func turnEndHandoff(base, agentName string, stopHookActive bool) []byte {
	if stopHookActive {
		return nil // Claude's own loop guard: hand off at most once per stop chain
	}
	raw, err := hooks.CoralAPI(base, "POST", hooks.LivePath(agentName, "/turn-end"), map[string]any{"stop_hook_active": false})
	if err != nil {
		hooks.DebugLog(fmt.Sprintf("TURN_END_FAILED: %v", err))
		return nil
	}
	var r struct {
		Handoff bool   `json:"handoff"`
		Reason  string `json:"reason"`
		Context string `json:"context"`
	}
	if json.Unmarshal(raw, &r) != nil || !r.Handoff || r.Reason == "" {
		return nil
	}
	out, err := json.Marshal(map[string]any{
		"decision": "block",
		"reason":   r.Reason,
		"hookSpecificOutput": map[string]any{
			"hookEventName":     "Stop",
			"additionalContext": r.Context,
		},
	})
	if err != nil {
		return nil
	}
	return out
}

// agyWaitEvent is the request event of an agy PreToolUse that can only be a wait: its ask_question tool, which stops for the user's
// answer. It has Claude's AskUserQuestion shape (a permission_request of kind question, with the tool's name, so the tool's PostToolUse
// answers it), keyed by the tool call's id. d is the payload after fromAgy. Any other tool, and any other agent, gives nil.
func agyWaitEvent(d map[string]any, agyEvent, sessionID string) map[string]any {
	tool, _ := d["tool_name"].(string)
	if agyEvent == "" || tool != "ask_question" {
		return nil
	}
	return map[string]any{
		"event_type":  "permission_request",
		"summary":     "Waiting for the user: question (" + hooks.Truncate(tool, 60) + ")",
		"detail_json": map[string]any{"kind": "question", "tool_name": tool},
		"tool_name":   tool,
		"tool_use_id": hooks.StrVal(d, "tool_use_id"),
		"session_id":  sessionID,
	}
}

// parsePendingTool builds the pending-tool payload for a PreToolUse hook.
func parsePendingTool(d map[string]any, sessionID string) map[string]any {
	tool, _ := d["tool_name"].(string)
	if tool == "" {
		return nil
	}
	return map[string]any{
		"session_id":  sessionID,
		"tool_use_id": hooks.StrVal(d, "tool_use_id"),
		"tool_name":   tool,
		"tool_input":  hooks.GetToolInput(d),
	}
}

func parseAgenticEvent(d map[string]any, hookType, sessionID string) map[string]any {
	// The agent's own signals that it waits on the user, or stopped waiting (#3481,
	// #3475 phase 0). They are matched by event name first: PermissionRequest carries a
	// tool_name and would otherwise read as a tool call.
	if event := parseRequestEvent(d, hookType, sessionID); event != nil {
		return event
	}

	// Claude's PreCompact: the conversation is being compacted (/compact, or the CLI's own when the context is full). Nothing else says so until the SessionStart that follows it, so the agent looked idle
	// while it was not able to take a message (#19090).
	if hookType == "PreCompact" {
		return map[string]any{"event_type": "compact_start", "summary": "Compacting conversation", "session_id": sessionID}
	}

	// SessionStart / /clear: a turn boundary whatever started the session; its summary says what did, from
	// the hook's source (Claude and Codex both send it; a fresh launch was shown as "/clear", #4545).
	if hookType == "SessionStart" || d["_coral_session_clear"] != nil {
		event := map[string]any{
			"event_type": "session_reset",
			"summary":    sessionStartSummary(d),
			"session_id": sessionID,
		}
		// After a /clear the CLI's session has a new id and a new transcript file, while Coral's id for the agent is the one it launched it under: the new id is told, so Coral reads the new file (#14849).
		if own := hooks.StrVal(d, "session_id"); own != "" && own != sessionID && (d["_coral_session_clear"] != nil || hooks.StrVal(d, "source") == "clear") {
			event["detail_json"] = map[string]any{"claude_session_id": own, "source": "clear"}
		}
		return event
	}

	// UserPromptSubmit
	if hookType == "UserPromptSubmit" || (d["prompt"] != nil && d["tool_name"] == nil && d["stop_hook_active"] == nil) {
		return map[string]any{
			"event_type": "prompt_submit",
			"summary":    "User submitted prompt",
			"session_id": sessionID,
		}
	}

	if tool := toolNameOf(d); tool != "" {
		return toolUseEvent(d, hookType, sessionID, tool)
	}

	if hookType == "Stop" || d["stop_hook_active"] != nil {
		return stopEvent(d, hookType, sessionID)
	}

	if hookType == "Notification" || d["message"] != nil {
		return notificationEvent(d, sessionID)
	}

	return nil
}

// toolNameOf is the tool a payload names: tool_name, else the name of its tool object, else name.
func toolNameOf(d map[string]any) string {
	tool, _ := d["tool_name"].(string)
	if tool == "" {
		if toolData, _ := d["tool"].(map[string]any); toolData != nil {
			tool, _ = toolData["name"].(string)
		}
	}
	if tool == "" {
		tool, _ = d["name"].(string)
	}
	return tool
}

// toolUseEvent is the activity event of a tool call: its summary and detail, the exit code of a shell command (from the CLI's own transcript where the payload has none), a failure, and the
// timing the agent measured.
func toolUseEvent(d map[string]any, hookType, sessionID, tool string) map[string]any {
	inp := hooks.GetToolInput(d)
	summary := hooks.MakeToolSummary(tool, inp)
	detail := makeToolDetail(tool, inp)
	if resp := makeResponseDetail(d["tool_response"]); resp != nil {
		detail = withDetail(detail, "response", resp)
	}
	// Codex's PostToolUse gives a shell command's output as a plain string, with no exit code: its
	// transcript has it (#4545).
	shellFailed := false
	if _, isText := d["tool_response"].(string); isText && hookType == "PostToolUse" && codexShellTools[tool] {
		if code, status, ok := codexToolResult(hooks.StrVal(d, "transcript_path"), hooks.StrVal(d, "tool_use_id")); ok {
			detail = withDetail(detail, "exit_code", code)
			shellFailed = status == "failed" || code != 0
		}
	}
	// agy's PostToolUse says error "" for a command that exited non-zero: its transcript has the code (#4577).
	if step, isAgy := d["_agy_step"].(int64); isAgy && hookType == "PostToolUse" && tool == "run_command" {
		if code, ok := agyToolResult(hooks.StrVal(d, "_agy_artifacts"), hooks.StrVal(d, "transcript_path"), step); ok {
			detail = withDetail(detail, "exit_code", code)
			shellFailed = shellFailed || code != 0
		}
	}
	if shellFailed {
		summary = "Failed: " + summary
		detail = withDetail(detail, "failed", true)
	}
	// PostToolUseFailure: the tool errored or was interrupted.
	if hookType == "PostToolUseFailure" || d["error"] != nil {
		summary = "Failed: " + summary
		detail = withDetail(detail, "failed", true)
		if errMsg, _ := d["error"].(string); errMsg != "" {
			detail = withDetail(detail, "error", hooks.Truncate(errMsg, 300))
		}
		if interrupted, _ := d["is_interrupt"].(bool); interrupted {
			detail = withDetail(detail, "interrupted", true)
		}
	}
	event := map[string]any{
		"event_type":  "tool_use",
		"tool_name":   tool,
		"summary":     summary,
		"detail_json": detail,
		"session_id":  sessionID,
	}
	if id, _ := d["tool_use_id"].(string); id != "" {
		event["tool_use_id"] = id
	}
	// Measured by the agent around the tool call itself.
	if ms, ok := d["duration_ms"].(float64); ok && ms >= 0 {
		event["duration_ms"] = int64(ms)
	}
	return event
}

// stopEvent is the event of the agent's turn ending.
func stopEvent(d map[string]any, hookType, sessionID string) map[string]any {
	reason, _ := d["reason"].(string)
	if reason == "" {
		reason = "unknown"
	}
	event := map[string]any{
		"event_type": "stop",
		"summary":    "Agent stopped: " + reason,
		"session_id": sessionID,
	}
	// A Pi turn that ended on a provider error (task #26726): fromPi carries the extension's failed flag and class here; no other agent's Stop has these keys.
	if failed, _ := d["_pi_failed"].(bool); failed {
		event["detail_json"] = map[string]any{"failed": true, "error_class": sessionstate.NormalizeErrorClass(hooks.StrVal(d, "_pi_error_class"))}
	}
	// A claude.ai artifact link in the reply this turn ended with (#6583): only the ids, read from the end of the agent's own transcript.
	if hookType == "Stop" && strings.HasPrefix(os.Getenv("CORAL_SESSION_NAME"), "claude-") {
		if ids := claudeartifact.LastAssistantIDs(hooks.StrVal(d, "transcript_path")); len(ids) > 0 {
			event["detail_json"] = map[string]any{"claude_artifact_ids": ids}
		}
		// The background tasks Claude Code lists for the session (Stop's background_tasks, task #26260): Coral closes the jobs it has that the CLI no longer lists. Sent only when the field is there, so an
		// empty list (nothing runs) is told apart from an older CLI that has no field. Each entry is cut to a few fields and sizes here; the server reads them as data, never runs them.
		if tasks, ok := backgroundTasksOf(d); ok {
			detail, _ := event["detail_json"].(map[string]any)
			if detail == nil {
				detail = map[string]any{}
			}
			detail["background_tasks"] = tasks
			event["detail_json"] = detail
		}
	}
	return event
}

// notificationEvent is the event of a CLI notification.
func notificationEvent(d map[string]any, sessionID string) map[string]any {
	message, _ := d["message"].(string)
	event := map[string]any{
		"event_type": "notification",
		"summary":    "Notification: " + hooks.Truncate(message, 100),
		"session_id": sessionID,
	}
	// Claude Code names the kind (permission_prompt, idle_prompt, elicitation_dialog,
	// ...): kept so the state needn't rely on the message's wording (#3475).
	if t, _ := d["notification_type"].(string); t != "" {
		event["detail_json"] = map[string]any{"notification_type": t}
	}
	return event
}

// codexThreadID is the Codex thread this hook fires for: the session_id of Codex's own
// payload, nothing else (#4590). The environment is not a source: CODEX_THREAD_ID is exported
// to a session's shell commands, so a Codex session started from another one's shell inherits
// its parent's id, and binding that would show the parent's transcript in the child's chat.
func codexThreadID(d map[string]any) string {
	return hooks.StrVal(d, "session_id")
}

// agyConversationOf is the agy conversation an agy hook payload names (conversationId, in every payload of agy 1.3.5 and later), "" for any other agent's payload. It is what
// ties a Coral session to agy's transcript, which agy keys by its own conversation id (#7764).
func agyConversationOf(d map[string]any, agyEvent string) string {
	if agyEvent == "" {
		return ""
	}
	return hooks.StrVal(d, "conversationId")
}

// agyModelOf is the model an agy hook payload names (modelName), for the two events that open
// a session or a turn: a /model switch shows at the next turn's first PreInvocation. "" for
// any other event or payload.
func agyModelOf(d map[string]any, event string) string {
	if event != "SessionStart" && event != "PreInvocation" {
		return ""
	}
	if event == "PreInvocation" {
		if n, _ := d["invocationNum"].(float64); n != 0 {
			return ""
		}
	}
	return hooks.StrVal(d, "modelName")
}

// fromAgy translates an agy (Antigravity CLI 1.3.5) hook payload into the Claude shape
// parseAgenticEvent reads. agy's hooks (installed per session through --add-dir) are
// SessionStart, PreInvocation, PreToolUse, PostToolUse, PostInvocation and Stop; its
// payload is camelCase: toolCall{name,args}, error, terminationReason, invocationNum.
//   - PreInvocation 0 (the model's first call of a turn) starts a turn, as a prompt;
//     later PreInvocations and every PostInvocation record nothing.
//   - PreToolUse goes to the pending tool, like Claude's: while it is pending a
//     permission prompt can be open (agy signals no prompt itself).
//   - An empty error is not a failure.
func fromAgy(d map[string]any, event string) (map[string]any, bool) {
	out := map[string]any{"hook_event_name": event}
	if call, _ := d["toolCall"].(map[string]any); call != nil {
		out["tool_name"], _ = call["name"].(string)
		if args, _ := call["args"].(map[string]any); args != nil {
			out["tool_input"] = args
		}
	}
	if step, ok := d["stepIdx"].(float64); ok {
		out["tool_use_id"] = fmt.Sprintf("agy-step-%d", int64(step))
		out["_agy_step"] = int64(step) // the transcript record of a tool's result (agyToolResult)
	}
	if path, _ := d["transcriptPath"].(string); path != "" {
		out["transcript_path"] = path
	}
	if dir, _ := d["artifactDirectoryPath"].(string); dir != "" {
		out["_agy_artifacts"] = dir // the conversation's folder: a step's output (agyToolResult)
	}
	if errMsg, _ := d["error"].(string); errMsg != "" && event == "PostToolUse" {
		out["error"] = errMsg
	}
	switch event {
	case "SessionStart":
		// agy 1.4.2 names no source: its SessionStart is the session starting, never a /clear (#4577). A
		// source it names is kept.
		out["source"] = "startup"
		if src, _ := d["source"].(string); src != "" {
			out["source"] = src
		}
	case "PreToolUse", "PostToolUse":
	case "PreInvocation":
		if n, _ := d["invocationNum"].(float64); n != 0 {
			return nil, false
		}
		out["hook_event_name"] = "UserPromptSubmit"
	case "Stop":
		reason, _ := d["terminationReason"].(string)
		if reason == "" {
			reason = "unknown"
		}
		out["reason"] = strings.ToLower(reason)
	default:
		return nil, false
	}
	return out, true
}

// requestKinds maps the tool a Claude PermissionRequest is for to what the user is
// asked: a question (AskUserQuestion), a plan approval (ExitPlanMode), else a tool
// permission (all three fire PermissionRequest; verified on Claude Code 2.1.300).
var requestKinds = map[string]string{"AskUserQuestion": "question", "ExitPlanMode": "plan"}

// parseRequestEvent maps the hooks that open or close a request to the user, and the
// end of a session:
//   - PermissionRequest (a tool permission, question or plan approval) and Elicitation
//     (an MCP server asks for input): permission_request, with its kind.
//   - ElicitationResult: request_resolved. A permission prompt has no such hook (an
//     approval shows as the tool's PostToolUse, a denial as nothing at all).
//   - StopFailure (the turn ended on an API error): stop.
//   - SessionEnd: session_end.
func parseRequestEvent(d map[string]any, hookType, sessionID string) map[string]any {
	switch hookType {
	case "PermissionRequest":
		tool, _ := d["tool_name"].(string)
		kind := requestKinds[tool]
		if kind == "" {
			kind = "permission"
		}
		detail := map[string]any{"kind": kind, "tool_name": tool}
		if w := wantsOf(tool, hooks.GetToolInput(d)); w != "" {
			// What the request wants to do, in the agent's own words (#6622): the server turns it into the one clean, redacted line before anything is stored. It is not in the summary:
			// the summary is read by the classifiers and auto-accept, which an agent's command must not be able to address.
			detail["wants"] = w
		}
		event := map[string]any{
			"event_type":  "permission_request",
			"summary":     "Waiting for the user: " + kind + " (" + hooks.Truncate(tool, 60) + ")",
			"detail_json": detail,
			"session_id":  sessionID,
		}
		if tool != "" {
			event["tool_name"] = tool
		}
		return event
	case "Elicitation":
		server, _ := d["mcp_server_name"].(string)
		return map[string]any{
			"event_type":  "permission_request",
			"summary":     "Waiting for the user: input for " + hooks.Truncate(server, 60),
			"detail_json": map[string]any{"kind": "elicitation", "mcp_server": server},
			"session_id":  sessionID,
		}
	case "ElicitationResult":
		action, _ := d["action"].(string)
		return map[string]any{
			"event_type":  "request_resolved",
			"summary":     "Input request answered: " + hooks.Truncate(action, 20),
			"detail_json": map[string]any{"kind": "elicitation", "action": action},
			"session_id":  sessionID,
		}
	case "StopFailure":
		msg, _ := d["error"].(string)
		return map[string]any{
			"event_type":  "stop",
			"summary":     "Agent stopped: error",
			"detail_json": map[string]any{"failed": true, "error": hooks.Truncate(msg, 300), "error_class": sessionstate.ClassifyError(msg)}, // Claude's error type (rate_limit, server_error...) read as a class (task #26726)
			"session_id":  sessionID,
		}
	case "SessionEnd":
		reason, _ := d["reason"].(string)
		if reason == "" {
			reason = "other"
		}
		return map[string]any{
			"event_type":  "session_end",
			"summary":     "Session ended: " + hooks.Truncate(reason, 40),
			"detail_json": map[string]any{"reason": reason},
			"session_id":  sessionID,
		}
	}
	return nil
}

// maxWantsInput is how much of one tool input a request's wants reads.
const maxWantsInput = 1 << 10

// wantsOf is the sentence for what a PermissionRequest wants to do, from the tool's own input: "Wants to run: <command>" for a command, "Wants to know: <question>" for a question, "Wants to edit <path>" for a file, "Wants to
// fetch <url>", else "Wants to use <tool>". "" when it names no tool. Each input is cut to 1 KiB; the server cleans, redacts and cuts it again before it is stored.
func wantsOf(tool string, inp map[string]any) string {
	cut := func(s string) string {
		if len(s) > maxWantsInput {
			s = s[:maxWantsInput]
		}
		return strings.ToValidUTF8(s, "")
	}
	if cmd := commandOf(inp); cmd != "" {
		return "Wants to run: " + cut(cmd)
	}
	// A question to the person (AskUserQuestion): what it asks, not the tool's name (#10195).
	if qs, _ := inp["questions"].([]any); len(qs) > 0 {
		if q, _ := qs[0].(map[string]any); q != nil {
			if text, _ := q["question"].(string); strings.TrimSpace(text) != "" {
				return "Wants to know: " + cut(strings.TrimRight(strings.TrimSpace(text), ":?"))
			}
		}
	}
	for _, key := range []string{"file_path", "path", "filePath", "notebook_path"} {
		if p, _ := inp[key].(string); p != "" {
			verb := "use"
			switch tool {
			case "Write":
				verb = "create"
			case "Edit", "MultiEdit", "NotebookEdit", "apply_patch":
				verb = "edit"
			case "Read":
				verb = "read"
			}
			return "Wants to " + verb + " " + cut(p)
		}
	}
	if u, _ := inp["url"].(string); u != "" {
		return "Wants to fetch " + cut(u)
	}
	// No raw tool name where a person reads it (task #25174): a plan to approve says so, an MCP tool is its own name and its server's.
	if tool == "ExitPlanMode" {
		return "Has a plan for you to approve"
	}
	if server, name, ok := strings.Cut(strings.TrimPrefix(tool, "mcp__"), "__"); ok && strings.HasPrefix(tool, "mcp__") && server != "" && name != "" {
		return "Wants to use " + hooks.Truncate(name, 60) + " from " + hooks.Truncate(server, 60)
	}
	if tool != "" {
		return "Wants to use " + hooks.Truncate(tool, 60)
	}
	return ""
}

// commandOf is a shell tool's command: a string, or a list of words (Codex's exec form).
func commandOf(inp map[string]any) string {
	switch c := inp["command"].(type) {
	case string:
		return strings.TrimSpace(c)
	case []any:
		var words []string
		for _, w := range c {
			if s, ok := w.(string); ok {
				words = append(words, s)
			}
		}
		return strings.TrimSpace(strings.Join(words, " "))
	}
	return ""
}

func makeToolDetail(tool string, inp map[string]any) map[string]any {
	detail := map[string]any{}
	switch tool {
	case "Bash":
		detail["command"], _ = inp["command"].(string)
	case "Read":
		detail["file_path"], _ = inp["file_path"].(string)
	case "Write":
		detail["file_path"], _ = inp["file_path"].(string)
	case "Edit":
		detail["file_path"], _ = inp["file_path"].(string)
	case "Grep":
		detail["pattern"], _ = inp["pattern"].(string)
	case "Glob":
		detail["pattern"], _ = inp["pattern"].(string)
	case "WebFetch":
		detail["url"], _ = inp["url"].(string)
	case "WebSearch":
		detail["query"], _ = inp["query"].(string)
	case "Agent", "Task":
		detail["description"], _ = inp["description"].(string)
		detail["subagent_type"], _ = inp["subagent_type"].(string)
	case "Artifact":
		// What Coral needs to tell a publish from a read, and one artifact from another (#6583): the action, the file it was made from, and a claude.ai
		// page's url (an update). Nothing of the page itself.
		if a, _ := inp["action"].(string); len(a) <= 16 {
			detail["action"] = a
		}
		if fp, _ := inp["file_path"].(string); len(fp) <= 1024 {
			detail["file_path"] = fp
		}
		if u, _ := inp["url"].(string); strings.HasPrefix(u, "https://claude.ai/") && len(u) <= 300 {
			detail["url"] = u
		}
	case claudeDocsBatchTool:
		// A new claude.ai doc is a batch whose container has a create (#25451); an edit of a doc is not a publish. A flag only: nothing of the doc.
		if c, _ := inp["container"].(map[string]any); c != nil {
			if _, creates := c["create"]; creates {
				detail["creates_doc"] = true
			}
		}
	default:
		if strings.HasPrefix(tool, claudeArtifactsMCPPrefix) {
			// The claude-artifacts server's writes name the artifact by its slug (#25451): a republish or an edit of the same artifact is not a second one.
			if sl, _ := inp["slug"].(string); sl != "" && len(sl) <= 64 {
				detail["slug"] = sl
			}
			return detail
		}
		return hooks.AgyToolDetail(tool, inp)
	}
	return detail
}

// claudeDocsBatchTool is the Claude Docs MCP tool that makes a new doc (with a container.create) or edits one; claudeArtifactsMCPPrefix starts the claude-artifacts server's tools.
const (
	claudeDocsBatchTool      = "mcp__claude_ai_Claude_Docs__batch"
	claudeArtifactsMCPPrefix = "mcp__claude-artifacts__"
)

// responseStringKeys are the short string fields worth keeping from a tool
// response. Free-text output (stdout, file contents, page bodies) is not.
var responseStringKeys = map[string]bool{"codeText": true, "status": true, "type": true}

// makeResponseDetail keeps the scalar metadata of a tool response: HTTP status
// and byte counts for WebFetch, search timings, interrupt flags, counters, and
// whatever numeric or boolean fields an MCP tool reports. Bulk content is dropped.
func makeResponseDetail(v any) map[string]any {
	resp, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	out := map[string]any{}
	for k, val := range resp {
		switch t := val.(type) {
		case float64, bool:
			out[k] = t
		case string:
			if responseStringKeys[k] && len(t) <= 64 {
				out[k] = t
			}
		}
		if len(out) >= 24 {
			break
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// sessionStartSummary is a SessionStart's summary, from its source ("startup", "resume", "clear",
// "compact", "fork"); Coral's own /clear marker, or no source at all, is a reset.
func sessionStartSummary(d map[string]any) string {
	if d["_coral_session_clear"] != nil {
		return "Session reset: /clear"
	}
	switch hooks.StrVal(d, "source") {
	case "startup":
		return "Session started"
	case "resume":
		return "Session resumed"
	case "compact":
		return "Session compacted"
	case "fork":
		return "Session forked"
	}
	return "Session reset: /clear"
}

// codexShellTools: the tool names Codex's hooks give a shell command (0.155.1 says "Bash"). Only those have
// an exit code, so no other tool call waits on the transcript lookup (Security's INFO on #4545).
var codexShellTools = map[string]bool{"Bash": true, "shell": true, "exec_command": true, "local_shell": true}

// codexToolResult is the exit code and status of a Codex tool call, from the item_completed record its
// transcript (the rollout file Codex names in transcript_path) holds for the call. Codex writes that record
// just before it runs PostToolUse, so a record not there yet is looked for again, briefly.
var codexToolResult = func(path, callID string) (int, string, bool) {
	if callID == "" || !strings.HasSuffix(path, ".jsonl") || !strings.HasPrefix(filepath.Base(path), "rollout-") {
		return 0, "", false
	}
	for attempt := 0; attempt < 6; attempt++ {
		if attempt > 0 {
			time.Sleep(25 * time.Millisecond)
		}
		if code, status, ok := findCodexToolResult(path, callID); ok {
			return code, status, true
		}
	}
	return 0, "", false
}

// codexTranscriptTail: how much of the transcript's end is read for a call's record.
const codexTranscriptTail = 256 << 10

// readTranscriptTail is the last codexTranscriptTail bytes of a transcript the hook payload names. The path
// comes from the payload: the file is opened through safefs (no symlink as its name, a regular file, checked
// on the handle).
func readTranscriptTail(path string) ([]byte, bool) {
	root, err := safefs.OpenRoot(filepath.Dir(path))
	if err != nil {
		return nil, false
	}
	defer root.Close()
	f, fi, err := root.Open(filepath.Base(path))
	if err != nil {
		return nil, false
	}
	defer f.Close()
	start := max(fi.Size()-codexTranscriptTail, 0)
	buf := make([]byte, fi.Size()-start)
	if _, err := f.ReadAt(buf, start); err != nil && err != io.EOF {
		return nil, false
	}
	return buf, true
}

// agyToolResult is the exit code of an Antigravity run_command, from its transcript (transcript_full.jsonl,
// named in the hook payload): agy's PostToolUse says error "" whatever the command's exit code, and the
// step's GENERIC record (step_index = the hook's stepIdx) says "The command exited with code N." (#4577,
// agy 1.4.2). A record not written yet is looked for again, briefly.
var agyToolResult = func(artifacts, path string, step int64) (int, bool) {
	// agy 1.4.2 runs PostToolUse before it appends the step to its transcript, but after it has written the step's
	// output to <conversation>/.system_generated/steps/<stepIdx>/output.txt, which starts with the same line (the
	// Antigravity CLI tester's live re-test of #4577).
	if code, ok := agyStepOutputResult(artifacts, step); ok {
		return code, true
	}
	if filepath.Base(path) != "transcript_full.jsonl" {
		return 0, false
	}
	return findAgyToolResult(path, step)
}

// agyStepOutputMax: how much of a step's output.txt is read (its exit line is near the start).
const agyStepOutputMax = 16 << 10

// agyStepOutputResult is the exit code in a run_command step's output.txt, under the conversation folder the hook
// payload names (artifactDirectoryPath): opened through safefs (the folder resolved, nothing out of it, no symlink as
// the file, a regular file), the start of it read, its first "exited with code" line, one integer out.
func agyStepOutputResult(artifacts string, step int64) (int, bool) {
	if !filepath.IsAbs(artifacts) || step < 0 {
		return 0, false
	}
	root, err := safefs.OpenRoot(artifacts)
	if err != nil {
		return 0, false
	}
	defer root.Close()
	f, _, err := root.Open(filepath.Join(".system_generated", "steps", strconv.FormatInt(step, 10), "output.txt"))
	if err != nil {
		return 0, false
	}
	defer f.Close()
	buf := make([]byte, agyStepOutputMax)
	n, err := io.ReadFull(f, buf)
	if err != nil && err != io.ErrUnexpectedEOF && err != io.EOF {
		return 0, false
	}
	m := agyExitRe.FindSubmatch(buf[:n])
	if m == nil {
		return 0, false
	}
	code, err := strconv.Atoi(string(m[1]))
	return code, err == nil
}

// agyExitRe: the line of a run_command's result that gives its exit code. Only the first such line counts:
// it comes before the command's output, which could print one of its own.
var agyExitRe = regexp.MustCompile(`(?m)^The command exited with code (-?\d{1,10})\.\r?$`)

func findAgyToolResult(path string, step int64) (int, bool) {
	buf, ok := readTranscriptTail(path)
	if !ok {
		return 0, false
	}
	marker := []byte(fmt.Sprintf(`"step_index":%d,`, step))
	lines := bytes.Split(buf, []byte("\n"))
	for i := len(lines) - 1; i >= 0; i-- {
		if !bytes.Contains(lines[i], marker) {
			continue
		}
		var rec struct {
			Step    *int64 `json:"step_index"`
			Type    string `json:"type"`
			Content string `json:"content"`
		}
		if json.Unmarshal(lines[i], &rec) != nil || rec.Step == nil || *rec.Step != step || rec.Type != "GENERIC" {
			continue
		}
		m := agyExitRe.FindStringSubmatch(rec.Content)
		if m == nil {
			return 0, false
		}
		code, err := strconv.Atoi(m[1])
		return code, err == nil
	}
	return 0, false
}

// findCodexToolResult reads the end of a Codex rollout file for the item_completed record of callID. The
// path comes from the hook payload: the file is opened through safefs (no symlink as its name, a regular
// file, checked on the handle).
func findCodexToolResult(path, callID string) (int, string, bool) {
	buf, ok := readTranscriptTail(path)
	if !ok {
		return 0, "", false
	}
	quoted, _ := json.Marshal(callID)
	lines := bytes.Split(buf, []byte("\n"))
	for i := len(lines) - 1; i >= 0; i-- {
		line := lines[i]
		if !bytes.Contains(line, []byte(`"item_completed"`)) || !bytes.Contains(line, quoted) {
			continue
		}
		var rec struct {
			Payload struct {
				Type string `json:"type"`
				Item struct {
					Type     string   `json:"type"`
					ID       string   `json:"id"`
					Status   string   `json:"status"`
					ExitCode *float64 `json:"exit_code"`
				} `json:"item"`
			} `json:"payload"`
		}
		if json.Unmarshal(line, &rec) != nil || rec.Payload.Type != "item_completed" || rec.Payload.Item.ID != callID ||
			rec.Payload.Item.Type != "CommandExecution" || rec.Payload.Item.ExitCode == nil {
			continue
		}
		return int(*rec.Payload.Item.ExitCode), rec.Payload.Item.Status, true
	}
	return 0, "", false
}

// withDetail sets a key on a detail map that may still be nil (tools with no
// input detail).
func withDetail(detail map[string]any, key string, val any) map[string]any {
	if detail == nil {
		detail = map[string]any{}
	}
	detail[key] = val
	return detail
}

func contains(list []string, want string) bool {
	for _, x := range list {
		if x == want {
			return true
		}
	}
	return false
}

// backgroundTasksOf is the Stop payload's background_tasks as a short list of {id, type, status, description, command}: at most 50 entries, each string cut. ok is false when the payload has no such list.
func backgroundTasksOf(d map[string]any) ([]map[string]any, bool) {
	raw, ok := d["background_tasks"].([]any)
	if !ok {
		return nil, false
	}
	out := []map[string]any{}
	for _, e := range raw {
		m, _ := e.(map[string]any)
		if m == nil || len(out) >= 50 {
			continue
		}
		id := hooks.StrVal(m, "id")
		if id == "" {
			continue
		}
		t := map[string]any{"id": hooks.Truncate(id, 64), "type": hooks.Truncate(hooks.StrVal(m, "type"), 24), "status": hooks.Truncate(hooks.StrVal(m, "status"), 24)}
		if v := hooks.StrVal(m, "description"); v != "" {
			t["description"] = hooks.Truncate(v, 200)
		}
		if v := hooks.StrVal(m, "command"); v != "" {
			t["command"] = hooks.Truncate(v, 500)
		}
		out = append(out, t)
	}
	return out, true
}
