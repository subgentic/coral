package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tmux"
	"github.com/subgentic/coral/internal/tracking"
)

// "Record as agent" (#391). An agent that was already running when Coral updated has no record of its agent process, so its board notices are paused until it is restarted, woken or
// recorded. These Operator-only routes (operatorOnlyRoutes: an agent's token cannot use them) let the Operator say that the one program in the foreground of the agent's terminal IS
// the agent: one agent (the dashboard shows the pid and the program first, and the request carries what was shown, so a program that changed in between is refused), or, after an
// update, every paused agent whose foreground program is its resolved CLI. Anything ambiguous is left paused and listed. Each record is logged.

// agentTarget is the live session and its terminal name, or writes the answer and returns false.
func (h *SessionsHandler) agentTarget(w http.ResponseWriter, r *http.Request) (*store.LiveSession, string, bool) {
	ls, err := h.ss.GetLiveSession(r.Context(), chi.URLParam(r, "sessionID"))
	if err != nil || ls == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "code": "not_found", "error": "Session not found"})
		return nil, "", false
	}
	return ls, naming.SessionName(ls.AgentType, ls.SessionID), true
}

// resolvedCLI is the session's resolved CLI path ("" when it cannot be resolved).
func (h *SessionsHandler) resolvedCLI(ctx context.Context, agentType string) string {
	settings, err := h.launchSettings(ctx)
	if err != nil {
		return ""
	}
	cli, err := agent.LaunchCLI(settings, agentType)
	if err != nil {
		return ""
	}
	return cli
}

// withLaunchCLI marks a launch with the CLI path it is made with, so the terminal keeps it with the session (the Windows launcher cmd is compared with it later, not with the setting as it then is).
func (h *SessionsHandler) withLaunchCLI(ctx context.Context, agentType string) context.Context {
	if cli := h.resolvedCLI(ctx, agentType); cli != "" {
		return ptymanager.WithLaunchCLI(ctx, cli)
	}
	return ctx
}

// noticesPaused is whether board notices are withheld from the terminal now, and why. A terminal that cannot say is not "paused" here: a record cannot fix it.
func (h *SessionsHandler) noticesPaused(ctx context.Context, ls *store.LiveSession, name string) (paused bool, reason string) {
	if h.terminal == nil || ls.AgentType == at.Terminal {
		return false, ""
	}
	ok, wait, why, known := ptymanager.NoticeState(ctx, h.terminal, name, ls.AgentType, ls.SessionID)
	if !known || ok || wait {
		return false, ""
	}
	return true, why
}

// AgentCandidate: GET /api/sessions/live/{sessionID}/agent-candidate (Operator only). Are this agent's notices paused, and which single program could be recorded as the agent.
func (h *SessionsHandler) AgentCandidate(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // the owner's alone through Coral Hub (#20257)
		return
	}
	ls, name, ok := h.agentTarget(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	paused, reason := h.noticesPaused(ctx, ls, name)
	out := map[string]any{"ok": true, "paused": paused, "reason": reason, "candidate": nil, "why_not": ""}
	if paused {
		if rec, can := h.terminal.(ptymanager.AgentRecorder); can {
			cand, why, err := rec.AgentCandidate(ctx, name, ls.AgentType, ls.SessionID, h.resolvedCLI(ctx, ls.AgentType))
			switch {
			case err != nil:
				out["why_not"] = "the terminal could not be read"
			case why != "":
				out["why_not"] = why
			default:
				out["candidate"] = cand
			}
		} else {
			out["why_not"] = "this terminal cannot record an agent"
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// RecordAgent: POST /api/sessions/live/{sessionID}/record-agent {"pid":123,"start":"..."} (Operator only). Records the program that was shown as this agent's, if it is still the one
// foreground program.
func (h *SessionsHandler) RecordAgent(w http.ResponseWriter, r *http.Request) {
	ls, name, ok := h.agentTarget(w, r)
	if !ok {
		return
	}
	var body struct {
		PID   int    `json:"pid"`
		Start string `json:"start"`
		// AcknowledgeNested: the Operator ticked "I know this is the agent, not something I started by hand" for a program running inside a nested shell.
		AcknowledgeNested bool `json:"acknowledge_nested"`
	}
	if err := decodeJSON(r, &body); err != nil || body.PID <= 0 || body.Start == "" {
		errBadRequest(w, "pid and start (as the agent-candidate answer gave them) are required")
		return
	}
	rec, can := h.terminal.(ptymanager.AgentRecorder)
	if !can || ls.AgentType == at.Terminal {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "not_supported", "error": "this terminal cannot record an agent"})
		return
	}
	// A program running inside a nested shell is what the notice check exists to stop: it is recorded only on the Operator's explicit acknowledgement. The check is part of the record itself
	// (the table read that also checks pid and start), so a program that moved under a nested shell after the Operator was shown it is refused, and a read that fails records nothing.
	cliPath := h.resolvedCLI(r.Context(), ls.AgentType)
	got, err := rec.RecordAgent(r.Context(), name, ls.AgentType, ls.SessionID, ptymanager.AgentCandidate{PID: body.PID, Start: body.Start, CLIPath: cliPath, AcknowledgeNested: body.AcknowledgeNested})
	switch {
	case err == nil:
		slog.Info("the Operator recorded an agent's process", "session", name, "pid", got.PID, "program", got.Program, "under_nested_shell", got.Under, "acknowledged", body.AcknowledgeNested)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "pid": got.PID, "program": got.Program})
	case errors.Is(err, ptymanager.ErrNeedsAcknowledgement):
		var need *ptymanager.NeedsAcknowledgementError
		under, unidentified := "", false
		if errors.As(err, &need) {
			under, unidentified = need.Under, need.Unidentified
		}
		msg := "this program is running inside " + under + ", a shell started in the terminal, not directly in the agent's terminal: acknowledge it to record it"
		if under == "" {
			msg = "this program could not be identified (its image cannot be read): acknowledge it to record it"
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "acknowledge_nested", "under": under, "unidentified": unidentified, "error": msg})
	case errors.Is(err, ptymanager.ErrCandidateChanged), errors.Is(err, ptymanager.ErrNoCandidate):
		slog.Warn("the Operator's record of an agent's process was refused: the foreground changed", "session", name, "pid", body.PID, "error", err)
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "code": "changed", "error": "the foreground program is no longer that process"})
	case errors.Is(err, ptymanager.ErrTerminalGone):
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "code": "terminal_gone", "error": "this agent's terminal is gone"})
	default:
		slog.Error("recording an agent's process failed", "session", name, "error", err)
		errInternalServer(w, "recording the agent's process failed")
	}
}

// EventAgentRecorded is the history entry of a record Coral made by itself (task #23887).
const EventAgentRecorded = "agent_recorded"

// AutoRecorder is what Coral records an agent's new process with, by itself, when it is the same agent CLI (ptymanager.AutoRecorder): the CLI the launch settings resolve, and a log line
// plus an entry in the agent's history for each record. There is no Inbox item: the person has nothing to decide.
func (h *SessionsHandler) AutoRecorder() *ptymanager.AutoRecorder {
	return &ptymanager.AutoRecorder{Terminal: h.terminal, CLI: h.resolvedCLI, Recorded: h.noteAutoRecord}
}

func (h *SessionsHandler) noteAutoRecord(ctx context.Context, r ptymanager.AutoRecord) {
	ls, err := h.ss.GetLiveSession(ctx, r.SessionID)
	if err != nil || ls == nil {
		slog.Warn("auto-record: the agent's history entry was not written: no such session", "session", r.Name, "error", err)
		return
	}
	old, why := r.OldProgram, "its program restarted or updated"
	if old == "" {
		old = "none recorded"
	}
	if r.Why == tmux.ReasonNotRecorded {
		why = "Coral had no record of its program"
	}
	detail, _ := json.Marshal(map[string]any{"old_program": old, "program": r.Program, "pid": r.PID, "why": r.Why})
	dj, sid := string(detail), r.SessionID
	ev := &store.AgentEvent{AgentName: ls.AgentName, SessionID: &sid, EventType: EventAgentRecorded, DetailJSON: &dj,
		Summary: fmt.Sprintf("Coral recorded this agent's new program and keeps delivering messages: %s (was: %s); %s", r.Program, old, why)}
	if _, err := h.ts.InsertAgentEvent(context.WithoutCancel(ctx), ev); err != nil {
		slog.Warn("auto-record: writing the agent's history entry failed", "session", r.Name, "error", err)
	}
}

type recordedAgent struct {
	Session string `json:"session"`
	PID     int    `json:"pid"`
	Program string `json:"program"`
}

type leftAgent struct {
	Session string `json:"session"`
	Reason  string `json:"reason"`
}

// RecordAgents: POST /api/sessions/record-agents (Operator only), after an update. Every agent whose notices are paused and whose single foreground program is its resolved CLI is
// recorded. The match is the program's image path against the resolved CLI path, or (Windows) that it ran behind the recognised launcher cmd of the CLI (a shim's node), or an interpreter (node, bun, deno) running exactly the CLI file (the npm bin: for the one-time update of already-running agents); anything else (a script run by node, a wrapper, two programs, an unreadable image) is left paused
// and listed. With ?dry_run=1 nothing is recorded: the answer lists what each agent WOULD be recorded as (its program and pid) and what would be left, so the Operator checks each one before confirming (#11415).
func (h *SessionsHandler) RecordAgents(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if refuseNonOwner(w, r) { // through Coral Hub the machine's owner alone (#13834)
		return
	}
	dryRun := r.URL.Query().Get("dry_run") == "1"
	// Through a Hub (Coral Hub's tunnel, or the self-hosted Hub's genuine owner stamp) a request is always the pairs the owner was shown: ?all=1, which records every match with no list, is refused here for both ways in,
	// whatever the Hub's own query table lets through (#13834, Security MUST B). A request with no list answers 400 read_first below, and records nothing.
	if kind, _ := r.Context().Value(callerKindKey{}).(string); (cloud.Tunneled(r) || kind == callerHubOwner) && r.URL.Query().Get("all") == "1" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "all_not_from_hub", "error": "through the Hub, record the agents the dry run listed (send them), not every match"})
		return
	}
	// The pairs the Operator was shown (session and pid, from a preview): with them, an agent is recorded only if its current candidate still has exactly that pid, and one not shown is not recorded (#11415, Security). No list: refused unless ?all=1 asks for every match.
	var shown struct {
		Agents []struct {
			Session string `json:"session"`
			PID     int    `json:"pid"`
		} `json:"agents"`
	}
	var confirmed map[string]int
	if !dryRun {
		if err := decodeJSONMax(w, r, &shown, 1<<16); err != nil && !errors.Is(err, io.EOF) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "the list of agents shown could not be read"})
			return
		}
		if shown.Agents == nil && r.URL.Query().Get("all") != "1" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "read_first", "error": "read the dry run first (POST this route with ?dry_run=1), then send the agents it listed; to record every match without a list, send ?all=1"})
			return
		}
		if shown.Agents != nil {
			confirmed = make(map[string]int, len(shown.Agents))
			for _, a := range shown.Agents {
				confirmed[a.Session] = a.PID
			}
		}
	}
	rec, can := h.terminal.(ptymanager.AgentRecorder)
	if !can {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "not_supported", "error": "this terminal cannot record an agent"})
		return
	}
	settings, serr := h.launchSettings(ctx)
	if serr != nil {
		errInternalServer(w, serr.Error())
		return
	}
	all, err := h.ss.GetAllLiveSessions(ctx)
	if err != nil {
		errInternalServer(w, "reading the agents failed")
		return
	}
	recorded, left := []recordedAgent{}, []leftAgent{}
	for i := range all {
		ls := &all[i]
		name := naming.SessionName(ls.AgentType, ls.SessionID)
		if paused, _ := h.noticesPaused(ctx, ls, name); !paused || ls.IsSleeping == 1 {
			continue // notices already go (or the agent sleeps): nothing to record
		}
		cli, lerr := agent.LaunchCLI(settings, ls.AgentType)
		if lerr != nil {
			cli = ""
		}
		cand, why, cerr := rec.AgentCandidate(ctx, name, ls.AgentType, ls.SessionID, cli)
		switch {
		case cerr != nil:
			left = append(left, leftAgent{name, "the terminal could not be read"})
			continue
		case why != "":
			left = append(left, leftAgent{name, why})
			continue
		}
		if confirmed != nil {
			want, ok := confirmed[name]
			if !ok {
				left = append(left, leftAgent{name, "not in the list you confirmed (its notices paused after you looked): record it with the button"})
				continue
			}
			if want != cand.PID {
				left = append(left, leftAgent{name, "changed since you looked: the program in its terminal is no longer the one you were shown"})
				continue
			}
		}
		if cand.Unidentified || cand.Image == "" {
			left = append(left, leftAgent{name, "needs the button: the program could not be identified (its image cannot be read)"})
			continue
		}
		if cand.Under != "" {
			// A hand-started copy of the real CLI is still not this session's agent: a program under a nested shell is never recorded in bulk.
			left = append(left, leftAgent{name, "needs the button: the program runs inside " + cand.Under + ", a shell started in the terminal"})
			continue
		}
		if cli == "" {
			left = append(left, leftAgent{name, "the agent's CLI could not be resolved"})
			continue
		}
		if !cand.Launched && !sameImage(cand.Image, cli) && !ptymanager.ScriptIsCLI(cand.Image, cand.Script, cli) {
			left = append(left, leftAgent{name, "ambiguous: the program is " + programName(cand) + ", not the resolved CLI (a script run by an interpreter, or a wrapper): record it with the button"})
			continue
		}
		cand.CLIPath = cli
		if dryRun {
			recorded = append(recorded, recordedAgent{name, cand.PID, programName(cand)})
			continue
		}
		got, rerr := rec.RecordAgent(ctx, name, ls.AgentType, ls.SessionID, cand)
		if errors.Is(rerr, ptymanager.ErrNeedsAcknowledgement) {
			left = append(left, leftAgent{name, "needs the button: the program moved inside a nested shell"})
			continue
		}
		if rerr != nil {
			left = append(left, leftAgent{name, "the foreground changed while recording"})
			continue
		}
		recorded = append(recorded, recordedAgent{name, got.PID, got.Program})
	}
	if dryRun {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "dry_run": true, "recorded": recorded, "left": left})
		return
	}
	slog.Info("the Operator recorded the agents' processes after an update", "recorded", len(recorded), "left", len(left))
	inboxActioned(r, tracking.InboxUnrecorded, "", "record", time.Time{}) // the Inbox's numbers (#7512)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "recorded": recorded, "left": left})
}

func programName(c ptymanager.AgentCandidate) string {
	if c.Program != "" {
		return filepath.Base(strings.ReplaceAll(c.Program, "\\", "/"))
	}
	return "unknown"
}

// sameImage is whether the program's image path is the resolved CLI's, symlinks resolved on both sides (Windows paths compare without case). An unreadable image is never the same.
func sameImage(image, cli string) bool {
	if image == "" || cli == "" {
		return false
	}
	a, b := resolvedPath(image), resolvedPath(cli)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b) || isSelfUpdatedImage(image, cli)
	}
	return a == b
}

// isSelfUpdatedImage is whether image is the resolved CLI after the CLI updated itself while running: Claude Code renames its running binary to "<name>.old.<n>.<pid>" in its own install folder
// and puts the new one at the old path. Security's conditions (#6886): the folders are the same after links are resolved on BOTH sides (a link into another folder does not match); the name is the
// CLI's exact file name (extension included) + ".old." + 1 to 20 digits + "." + 1 to 20 digits and nothing after, case-insensitive; the image is a regular file (no link, no reparse point); and
// anything that cannot be read or resolved is no match. The caller has already found the process by today's checks (below the terminal's root, not older than its parent): this only decides
// whether its image is the CLI.
func isSelfUpdatedImage(image, cli string) bool {
	ri, err := safefs.Resolve(image)
	if err != nil {
		return false
	}
	rc, err := safefs.Resolve(cli)
	if err != nil {
		return false
	}
	if !strings.EqualFold(filepath.Dir(filepath.Clean(ri)), filepath.Dir(filepath.Clean(rc))) {
		return false
	}
	name, base := strings.ToLower(filepath.Base(ri)), strings.ToLower(filepath.Base(rc))
	rest, ok := strings.CutPrefix(name, base+".old.")
	if !ok {
		return false
	}
	n, pid, ok := strings.Cut(rest, ".")
	if !ok || !digitsUpTo(n, 20) || !digitsUpTo(pid, 20) {
		return false
	}
	for _, p := range []string{image, ri} { // the path the process reports, and where it resolves: both a regular file
		if fi, err := os.Lstat(p); err != nil || !fi.Mode().IsRegular() {
			return false
		}
	}
	return true
}

// digitsUpTo is whether s is 1 to max ASCII digits.
func digitsUpTo(s string, max int) bool {
	if s == "" || len(s) > max {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func resolvedPath(p string) string {
	if r, err := safefs.Resolve(p); err == nil { // the route census asks for safefs.Resolve, not a bare EvalSymlinks
		p = r
	}
	return filepath.Clean(p)
}
