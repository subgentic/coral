package routes

import (
	"context"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"log"
	"log/slog"
	"net/http"
	"os"
	"strings"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/agentmodels"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
)

// ── Team Sleep/Wake ──────────────────────────────────────────────────────

// SleepStatus returns whether a team board is sleeping.
// GET /api/sessions/live/team/{boardName}/sleep-status
func (h *SessionsHandler) SleepStatus(w http.ResponseWriter, r *http.Request) {
	boardName := urlParam(r, "boardName")
	boards, err := h.ss.GetSleepingBoardNames(r.Context())
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"sleeping": false})
		return
	}
	sleeping := false
	for _, b := range boards {
		if b == boardName {
			sleeping = true
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sleeping": sleeping})
}

// Sleep puts a team to sleep: sets is_sleeping, kills tmux sessions, pauses board.
// POST /api/sessions/live/team/{boardName}/sleep
func (h *SessionsHandler) Sleep(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	status, out := h.sleepTeam(r.Context(), urlParam(r, "boardName"))
	if status != http.StatusOK {
		if _, isErr := out["error"].(string); isErr && status == http.StatusInternalServerError {
			errInternalServer(w, out["error"].(string))
			return
		}
	}
	writeJSON(w, status, out)
}

// sleepTeam is what Sleep does, for a caller that is not a request (an ask's close-out puts its team to sleep). The status is 200, 404 (no session on the board) or 500.
func (h *SessionsHandler) sleepTeam(ctx context.Context, boardName string) (int, map[string]any) {
	// Check if any sessions exist on this board
	allLive, _ := h.ss.GetAllLiveSessions(ctx)
	var boardSessions []store.LiveSession
	for _, ls := range allLive {
		if ls.BoardName != nil && *ls.BoardName == boardName {
			boardSessions = append(boardSessions, ls)
		}
	}
	if len(boardSessions) == 0 {
		return http.StatusNotFound, map[string]any{"ok": false, "error": "No sessions found on that board"}
	}

	// Update team status to sleeping (if a team exists for this board)
	if h.teamStore != nil {
		if team, err := h.teamStore.GetTeam(ctx, boardName); err == nil && team != nil && team.Status == "running" {
			h.teamStore.SetAllMembersStatus(ctx, team.ID, "active", "sleeping")
			h.teamStore.UpdateTeamStatus(ctx, team.ID, "sleeping")
		}
	}

	// Set all board sessions to sleeping
	affected, err := h.ss.SetBoardSleeping(ctx, boardName, true)
	if err != nil {
		return http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()}
	}

	// Pause the message board
	boardPaused := false
	if h.boardHandler != nil {
		h.boardHandler.PauseForSleep(boardName) // auto-wake may lift it; a person's own Pause is kept (#286)
		boardPaused = true
	}

	// Kill tmux sessions for agents on this board (not a plain terminal's: it is never put to sleep, #25710)
	killed := 0
	for _, ls := range boardSessions {
		if ls.AgentType == "terminal" {
			continue
		}
		err := h.terminal.KillSessionOnly(ctx, ls.AgentName, ls.AgentType, ls.SessionID)
		if err == nil {
			killed++
		}
	}

	return http.StatusOK, map[string]any{
		"ok":                true,
		"sleeping":          true,
		"sessions_affected": affected,
		"sessions_killed":   killed,
		"board_paused":      boardPaused,
	}
}

// Wake wakes a sleeping team: relaunches sessions, clears sleeping, unpauses board.
// POST /api/sessions/live/team/{boardName}/wake
func (h *SessionsHandler) Wake(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	boardName := urlParam(r, "boardName")
	ctx, cancel := lifecycleCtx(r.Context()) // a team wake runs to its end whatever the request does (#5171)
	defer func() { cancel() }()

	// Find sleeping sessions on this board and relaunch
	allLive, _ := h.ss.GetAllLiveSessions(ctx)
	sleepingHere := 0
	for _, ls := range allLive {
		if ls.IsSleeping == 1 && ls.IsArchived != 1 && ls.BoardName != nil && *ls.BoardName == boardName {
			sleepingHere++
		}
	}
	cancel()
	ctx, cancel = lifecycleCtxN(r.Context(), sleepingHere) // the bound grows with the team (#5213)

	relaunched := 0
	var failed []map[string]string // each member whose terminal did not start: the person is told which and why (#14172: Wake Team said the team was awake while its spawns failed)
	for _, ls := range allLive {
		if ls.IsSleeping != 1 || ls.IsArchived == 1 || ls.BoardName == nil || *ls.BoardName != boardName {
			continue // archived agents stay asleep on team wake; they wake only one at a time
		}

		if words := h.spendHeldWords(r, &ls); words != "" { // its budget is used up (task #24845): an agent's team wake leaves it asleep and says why
			failed = append(failed, map[string]string{"name": wakeFailureName(ls), "session_id": ls.SessionID, "error": words})
			continue
		}
		// Relaunch the session
		if err := h.wakeExistingSession(ctx, &ls); err != nil {
			log.Printf("Failed to wake session %s — keeping asleep: %v", ls.SessionID[:8], err)
			failed = append(failed, map[string]string{"name": wakeFailureName(ls), "session_id": ls.SessionID, "error": err.Error()})
			continue
		}
		if humanInputCaller(r) {
			h.resetAutoResume(ls.SessionID) // a person's wake (#3613, Security's SHOULD 1)
		}
		h.touch(r, ls.SessionID, board.TouchWake)
		relaunched++
	}

	// Clean up orphaned sleeping rows (duplicates where an awake version exists)
	if cleaned, err := h.ss.CleanupOrphanedSleeping(ctx); err == nil && cleaned > 0 {
		log.Printf("[wake] cleaned %d orphaned sleeping rows", cleaned)
	}

	// Update team status to running
	if relaunched > 0 && h.teamStore != nil {
		if team, err := h.teamStore.GetTeam(ctx, boardName); err == nil && team != nil && team.Status == "sleeping" {
			h.teamStore.WakeTeamMembers(ctx, team.ID)
			h.teamStore.UpdateTeamStatus(ctx, team.ID, "running")
		}
	}

	// Unpause board if at least one agent was woken
	boardPaused := true
	if relaunched > 0 && h.boardHandler != nil {
		h.boardHandler.SetPaused(boardName, false)
		boardPaused = false
	}

	// Members Kill All (or their own exit) ended are not asleep: Wake finds nothing to wake in them. They are named so the dashboard can offer to resume each one (#14208).
	ended, _ := h.ss.EndedSessionsOnBoard(ctx, boardName)
	if relaunched == 0 && len(failed) > 0 { // nobody started: not a team that is awake
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "sleeping": true, "sessions_relaunched": 0, "failed": failed, "ended": ended, "board_paused": boardPaused,
			"error": "No one in this team could be started. " + wakeFailureWords(failed)})
		return
	}
	if relaunched == 0 { // nothing was asleep: the team is not "awake" because of this call
		awakeHere := 0
		for _, ls := range allLive {
			if ls.IsArchived != 1 && ls.IsSleeping != 1 && ls.BoardName != nil && *ls.BoardName == boardName {
				awakeHere++
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "sleeping": false, "sessions_relaunched": 0, "failed": failed, "ended": ended, "board_paused": boardPaused,
			"error": nobodyAsleepWords(awakeHere, ended)})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                  true,
		"sleeping":            false,
		"sessions_relaunched": relaunched,
		"failed":              failed,
		"ended":               ended,
		"board_paused":        boardPaused,
	})
}

// nobodyAsleepWords is what Wake Team says when it woke no one and no start failed: that no one is asleep (some are running), or that the agents were ended and can be resumed, or that Coral has nothing
// to wake on this board at all.
func nobodyAsleepWords(awake int, ended []store.EndedSession) string {
	var parts []string
	if awake > 0 {
		parts = append(parts, "No one in this team is asleep.")
	}
	if len(ended) > 0 {
		names := make([]string, 0, len(ended))
		for _, e := range ended {
			names = append(names, e.Name)
		}
		one := len(names) == 1
		parts = append(parts, joinNames(names)+" "+map[bool]string{true: "was", false: "were"}[one]+" ended, not asleep, so Wake does not apply. Resume "+map[bool]string{true: "it", false: "them"}[one]+" to bring the team back.")
	}
	if len(parts) == 0 {
		return "This team has no agents Coral can wake: none are running, asleep or ended."
	}
	return strings.Join(parts, " ")
}

// joinNames is "A", "A and B", "A, B and C".
func joinNames(names []string) string {
	switch len(names) {
	case 0:
		return ""
	case 1:
		return names[0]
	}
	return strings.Join(names[:len(names)-1], ", ") + " and " + names[len(names)-1]
}

// wakeFailureName is the name a person knows the agent by.
func wakeFailureName(ls store.LiveSession) string {
	if n := ptr.Value(ls.DisplayName); n != "" {
		return n
	}
	return ls.AgentName
}

// wakeFailureWords says, for the toast, which members did not start and why (the first reason in full, the rest by name).
func wakeFailureWords(failed []map[string]string) string {
	if len(failed) == 0 {
		return ""
	}
	out := failed[0]["name"] + ": " + failed[0]["error"]
	for _, f := range failed[1:] {
		out += "; " + f["name"]
	}
	return out + "."
}

// codexSessionSaved is agent.CodexSessionSaved (a variable so a test can say).
var codexSessionSaved = agent.CodexSessionSaved

// wakeExistingSession recreates the tmux/pty session for a sleeping agent
// using the EXISTING session ID. Preserves display name, board subscriptions, and history.
// wakeFlags is the agent's stored flags with the model and thinking level it runs now: a live switch (#4969) changes the stored model and level, not the flags the agent was started with, so a wake that
// used the stored flags as they were started the agent again at the old level (#6219). The model's and the level's own flags are replaced, never doubled.
func wakeFlags(ls *store.LiveSession) []string {
	flags := store.UnmarshalFlags(ls.Flags)
	if m := strings.TrimSpace(ptr.Value(ls.Model)); m != "" {
		if modelArgs, err := agentmodels.ModelArgs(m); err == nil {
			var kept []string
			for i := 0; i < len(flags); i++ {
				f := flags[i]
				if f == "--model" || f == "-m" {
					i++ // its value
					continue
				}
				if strings.HasPrefix(f, "--model=") || strings.HasPrefix(f, "-m=") {
					continue
				}
				kept = append(kept, f)
			}
			flags = append(kept, modelArgs...)
		}
	}
	if level := ptr.Value(ls.Thinking); level != "" && agentmodels.ValidThinking(ls.AgentType, level) {
		flags = append(agentmodels.StripThinkingFlags(flags), agentmodels.ThinkingArgs(ls.AgentType, level)...)
	}
	return flags
}

// ── Individual Session Sleep/Wake ────────────────────────────────────────

// SleepSession puts a single agent to sleep.
// POST /api/sessions/live/{sessionID}/sleep
func (h *SessionsHandler) SleepSession(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	sessionID := chi.URLParam(r, "sessionID")
	ctx := r.Context()

	sess, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || sess == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Session not found"})
		return
	}
	if sess.AgentType == "terminal" { // a plain terminal has no conversation to resume, so it is never put to sleep (#25710): it is closed, or removed once its shell is gone
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "terminal_no_sleep", "error": terminalNoSleepWords})
		return
	}

	if sess.IsArchived == 1 { // Archived -> Sleep -> Sleeping (#19673): the session is already ended, only the flag goes
		if err := h.ss.SetSessionArchived(ctx, sessionID, false); err != nil {
			errInternalServer(w, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sleeping": true, "archived": false})
		return
	}
	h.modelSwitches.end(sessionID, "The agent was put to sleep before the change was confirmed.") // #6219
	h.ss.SetSessionSleeping(ctx, sessionID, true)                                                 // for an agent whose terminal is gone this also clears that reason: it is filed under plain sleeping, resume info kept (#13171)
	h.stopOpencode(sessionID)

	// Kill tmux session to free resources
	if err := h.terminal.KillSessionOnly(ctx, sess.AgentName, sess.AgentType, sessionID); err != nil {
		log.Printf("Failed to kill tmux for session %s during sleep: %v", sessionID[:8], err)
	}

	noteActivity(r, board.ActAgentSleep, "agent", sess.AgentName, "", "", "") // only a sleep that happened is a row: the failures above answer 200 too (#16972)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sleeping": true})
}

// terminalNoSleepWords is the answer to a Sleep of a plain terminal (#25710).
const terminalNoSleepWords = "A terminal is not put to sleep: close it, or remove it when its shell is gone"

// SleepGone files agents whose terminal is gone, or whose CLI ended (#15068), under plain sleeping (#13171): "Sleep all terminal-gone" of the sidebar. They are asleep already, so nothing is stopped and nothing is killed: the reason
// "terminal_gone" is cleared, their resume info stays, and a later wake resumes them like any sleeper. The body may name the agents ({"session_ids": [...]}, the ones the person sees); without it every such agent moves.
// POST /api/sessions/live/sleep-gone
func (h *SessionsHandler) SleepGone(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	var body struct {
		SessionIDs []string `json:"session_ids"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &body); err != nil {
			errBadRequest(w, "invalid JSON")
			return
		}
	}
	if len(body.SessionIDs) > 500 {
		errBadRequest(w, "at most 500 agents at once")
		return
	}
	n, err := h.ss.SleepTerminalGone(r.Context(), body.SessionIDs)
	if err != nil {
		errInternalServer(w, "could not move the agents to sleeping")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sessions_affected": n})
}

// WakeSession wakes a single sleeping agent. Waking an archived agent also
// unarchives it: it is an explicit request for that one agent.
// POST /api/sessions/live/{sessionID}/wake
func (h *SessionsHandler) WakeSession(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	sessionID := chi.URLParam(r, "sessionID")
	ctx, cancel := lifecycleCtx(r.Context()) // a wake runs to its end whatever the request does (#5171)
	defer cancel()

	sess, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || sess == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Session not found"})
		return
	}
	sess = h.startable(ctx, sess) // an ended agent is Archived: Start brings it back (#19696)
	if sess.IsSleeping != 1 {
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "Session is not sleeping"})
		return
	}
	if words := h.spendHeldWords(r, sess); words != "" { // an Orchestrator's wake of an agent whose budget is used up (task #24845); the Operator's own wake is never refused
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": words, "code": "budget_used_up"})
		return
	}

	// The folder the wake will use: the team's home folder when one applies, else the row's. The home folder itself is asked about once (#13425).
	wakeDir := sess.WorkingDir
	if dir := h.teamHomeFolder(ctx, sess); dir != "" {
		wakeDir = dir
	}
	// Asked and confirmed in the POST body, as a launch does (the Hub's tunnel refuses a query it does not list): an empty or other body is an older page, which is never asked.
	var ask struct {
		HomeFolderAsk     bool `json:"home_folder_ask"`
		ConfirmHomeFolder bool `json:"confirm_home_folder"`
	}
	_ = decodeJSONLimit(r, &ask, 4096)
	if askAboutHomeFolder(w, r, wakeDir, ask.HomeFolderAsk, ask.ConfirmHomeFolder) {
		return
	}
	if err := h.wakeExistingSession(ctx, sess); err != nil {
		log.Printf("Failed to wake session %s: %v", sessionID[:8], err)
		if errors.Is(err, ErrStillInOldTmux) {
			writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": err.Error(), "code": "still_in_old_tmux"})
			return
		}
		if refuse, ok := cliPathRefusal(viaHub(ctx, r), err); ok { // the setting to fix, not a bare "failed" (#115)
			refuse(w)
			return
		}
		h.personWakeFailed(ctx, w, sess, wakeDir, err)
		return
	}
	// A person's wake (never an agent's) lets Coral auto-resume it again (#3613, Security's SHOULD 1).
	if humanInputCaller(r) {
		h.resetAutoResume(sess.SessionID)
	}
	h.touch(r, sess.SessionID, board.TouchWake)
	noteActivity(r, board.ActAgentWake, "agent", sess.AgentName, "", "", "") // after the wake worked: every failure above answers 200 too (#16972)
	// One the Operator chose to wake from the over-the-cap list (#3636) gets Coral's notice.
	if h.takePendingAutoWake(sess.SessionID) {
		h.sendAutoWakeNotice(ctx, *sess)
	}

	// Unpause the board if this agent was on one
	bn := ptr.Value(sess.BoardName)
	if bn != "" && h.boardHandler != nil {
		h.boardHandler.SetPaused(bn, false)
	}

	reply := map[string]any{"ok": true, "sleeping": false}
	if note := takeWakeNote(sess.SessionID); note != "" {
		reply["note"] = note // its launch line was not typed into a shell of unknown contents (Security on #216)
	}
	writeJSON(w, http.StatusOK, reply)
}

// ArchiveSession archives an agent: a running agent is put to sleep first
// (its terminal is killed), then marked archived. Archived agents are left out
// of Wake All, team wake and task assignment until unarchived or woken.
// POST /api/sessions/live/{sessionID}/archive
func (h *SessionsHandler) ArchiveSession(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	sessionID := chi.URLParam(r, "sessionID")
	ctx := r.Context()

	sess, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || sess == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Session not found"})
		return
	}
	var ask struct {
		RemoveWorktree bool `json:"remove_worktree"` // #21468: also remove the worker's own worktree (only one it was started with; the branch is kept)
	}
	_ = decodeJSON(r, &ask) // no body, or a body of another shape, is a plain archive
	remove := ask.RemoveWorktree
	if h.refuseArchive(w, ctx, sess) { // a team keeps its last Orchestrator (#19673)
		return
	}
	if sess.IsSleeping != 1 {
		if err := h.ss.SetSessionSleeping(ctx, sessionID, true); err != nil {
			errInternalServer(w, err.Error())
			return
		}
		h.stopOpencode(sessionID)
		if err := h.terminal.KillSessionOnly(ctx, sess.AgentName, sess.AgentType, sessionID); err != nil {
			log.Printf("Failed to kill tmux for session %s during archive: %v", sessionID[:min(8, len(sessionID))], err)
		}
	}
	if err := h.ss.SetSessionArchived(ctx, sessionID, true); err != nil {
		errInternalServer(w, err.Error())
		return
	}
	resp := map[string]any{"ok": true, "sleeping": true, "archived": true}
	if remove {
		ans := h.removeTaskWorktree(ctx, sess) // the route is the person's alone (operator-only): the Orchestrator's own stop is OrchestratorStop
		if ans.State == "kept" {
			h.recordWorktreeKept(r, sess, ans, "")
		}
		resp["worktree"] = ans
	}
	writeJSON(w, http.StatusOK, resp)
}

// UnarchiveSession returns an archived agent to plain sleeping. It does not
// start the agent; wake does that.
// POST /api/sessions/live/{sessionID}/unarchive
func (h *SessionsHandler) UnarchiveSession(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	sessionID := chi.URLParam(r, "sessionID")
	ctx := r.Context()

	sess, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || sess == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Session not found"})
		return
	}
	if err := h.ss.SetSessionArchived(ctx, sessionID, false); err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sleeping": sess.IsSleeping == 1, "archived": false})
}

// ── Bulk Sleep/Wake All ─────────────────────────────────────────────────

// SleepAll puts all active agents to sleep.
// POST /api/sessions/live/sleep-all
func (h *SessionsHandler) SleepAll(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	ctx := r.Context()
	allLive, _ := h.ss.GetAllLiveSessions(ctx)

	var active []store.LiveSession
	for _, ls := range allLive {
		if ls.IsSleeping != 1 && ls.AgentType != "terminal" { // a plain terminal is never put to sleep (#25710): its shell is left as it is
			active = append(active, ls)
		}
	}
	if len(active) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sessions_affected": 0})
		return
	}

	boards := map[string]bool{}
	killed := 0
	for _, ls := range active {
		h.ss.SetSessionSleeping(ctx, ls.SessionID, true)
		h.stopOpencode(ls.SessionID)
		if ls.BoardName != nil && *ls.BoardName != "" {
			boards[*ls.BoardName] = true
		}
		err := h.terminal.KillSessionOnly(ctx, ls.AgentName, ls.AgentType, ls.SessionID)
		if err == nil {
			killed++
		} else {
			log.Printf("Failed to kill tmux for session %s during sleep-all: %v", ls.SessionID[:8], err)
		}
	}

	// Pause all affected boards
	if h.boardHandler != nil {
		for b := range boards {
			h.boardHandler.PauseForSleep(b)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"sessions_affected": len(active),
		"sessions_killed":   killed,
	})
}

// WakeAll wakes all sleeping agents except archived ones.
// POST /api/sessions/live/wake-all
func (h *SessionsHandler) WakeAll(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS()                         // the feed shows the change now, not on the next tick
	ctx, cancel := lifecycleCtx(r.Context()) // a wake of all runs to its end whatever the request does (#5171)
	defer func() { cancel() }()
	allLive, _ := h.ss.GetAllLiveSessions(ctx)

	var sleeping []store.LiveSession
	for _, ls := range allLive {
		if ls.IsSleeping == 1 && ls.IsArchived == 0 { // archived agents are left asleep
			sleeping = append(sleeping, ls)
		}
	}
	cancel()
	ctx, cancel = lifecycleCtxN(r.Context(), len(sleeping)) // 2 minutes and 5 s a session: the last of many is not cut off (#5213)
	if len(sleeping) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sessions_relaunched": 0})
		return
	}

	boards := map[string]bool{}
	relaunched := 0
	for _, ls := range sleeping {
		if err := h.wakeExistingSession(ctx, &ls); err != nil {
			log.Printf("Failed to wake session %s — keeping asleep: %v", ls.SessionID[:8], err)
			continue
		}
		if humanInputCaller(r) {
			h.resetAutoResume(ls.SessionID) // a person's wake (#3613, Security's SHOULD 1)
		}
		h.touch(r, ls.SessionID, board.TouchWake)
		relaunched++
		if bn := ptr.Value(ls.BoardName); bn != "" {
			boards[bn] = true
		}
	}

	// Unpause affected boards
	if h.boardHandler != nil {
		for b := range boards {
			h.boardHandler.SetPaused(b, false)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sessions_relaunched": relaunched})
}

// sleepReason is why Coral put a sleeping agent to sleep (#3344): "terminal_gone" when its
// terminal session no longer exists, "" when the user (or a team action) did.
func sleepReason(ls store.LiveSession) string {
	if ls.SleepReason == nil {
		return ""
	}
	return *ls.SleepReason
}

// personWakeFailed answers a person's Wake that did not start the agent (task #25300). Before, it said only "Failed to relaunch session" and the card still said "This agent is sleeping", so a new
// user's Orchestrator looked as though it would never start. Now the failure is marked on the row (start_failure, which the card shows until a start succeeds) and the reply carries the same
// sentence, with a next step: the folder is gone (restore it, or restart elsewhere), or Coral could not start the CLI (Restart). The log line "Failed to wake session" above it names the cause.
func (h *SessionsHandler) personWakeFailed(ctx context.Context, w http.ResponseWriter, sess *store.LiveSession, wakeDir string, cause error) {
	code := store.StartFailureWakeError
	if info, serr := os.Stat(wakeDir); serr != nil || !info.IsDir() {
		code = store.StartFailureFolderGone
	}
	slog.Warn("wake failed", "session_id", sess.SessionID, "agent_type", sess.AgentType, "reason", code, "error", cause)
	if err := h.ss.SetStartFailure(ctx, sess.SessionID, code); err != nil {
		slog.Warn("could not mark an agent whose wake failed", "session_id", sess.SessionID, "error", err)
	}
	who := strings.TrimSpace(ptr.Value(sess.DisplayName))
	if who == "" {
		who = "The agent"
	}
	writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "code": code, "error": who + " " + startFailureSentence(sess.AgentType, code)})
}
