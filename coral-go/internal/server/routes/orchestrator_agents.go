package routes

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/terminalinput"
)

// The Operator's grant to a board's Orchestrator (#11432): a switch, off by default, that lets ONE session, the seat the Operator names, wake and sleep the agents seated on its own board and launch onto it,
// within caps, with every action logged and said on the board. Wake and sleep are two narrow routes of their own (the session routes stay the Operator's: every audit relies on that); they take no body at all.
//
//	GET|PUT /api/board/{project}/orchestrator-grant   the switch, the seat and the caps: the Operator's alone, the owner's through the Hub
//	GET     /api/board/{project}/lifecycle-log        what agents did to the board's agents
//	POST    /api/board/{project}/agents/{subscriber}/wake|sleep   the seat's, agent-only and local (refused through the Hub and for a sign-in link)
//
// The seat is a session the Operator picked, checked on EVERY request against the verified token's session and its live row; never a member whose job title says "orchestrator" (a title is chosen by whoever
// subscribes), never a name or session a caller supplies.

// operatorWrites: the Operator, as the identity layer verified it (the dashboard, the signed command line, an API key, or the Hub operator the tunnel's guard admitted); never a token, never a claim in a body.
func operatorWrites(w http.ResponseWriter, r *http.Request, what string) bool {
	if callerActor(r).IsOperator() {
		return true
	}
	writeError(w, http.StatusForbidden, "operator_only", "only the Operator can "+what)
	return false
}

type orchGrantBody struct {
	Enabled bool `json:"enabled"`
	// AutoWakeOnAssign is a pointer so a client that does not know the setting keeps what is saved instead of turning it off (#28366).
	AutoWakeOnAssign *bool `json:"auto_wake_on_assign"`
	StopEnabled      bool  `json:"stop_enabled"`
	// TeamsEnabled and MaxTeams (#27311): a save that leaves them out keeps what the team has (an older page or script does not know them).
	TeamsEnabled *bool `json:"teams_enabled"`
	MaxTeams     int   `json:"max_teams"`
	// ResourcesEnabled is a pointer so a client that does not know the setting (an older page) keeps what is saved instead of turning it off (task #27682).
	ResourcesEnabled *bool `json:"resources_enabled"`
	// AutomationsEnabled is a pointer: a caller that does not send it (an older page) leaves the setting as it is, where a plain false would switch it off (#27679).
	AutomationsEnabled *bool `json:"automations_enabled"`
	// The guardrails of the automations switch (#27679), pointers for the same reason: how many (0: no limit), the least minutes between runs (0: none), and whether a shell step waits for approval.
	AutomationsMax                *int   `json:"automations_max"`
	AutomationsMinInterval        *int   `json:"automations_min_interval"`
	AutomationsShellNeedsApproval *bool  `json:"automations_shell_needs_approval"`
	SeatSession                   string `json:"seat_session"`
	MaxPerHour                    int    `json:"max_per_hour"`
	MaxLive                       int    `json:"max_live"`
	IdleMinutes                   int    `json:"idle_minutes"`
}

// OrchestratorGrant answers GET and PUT /api/board/{project}/orchestrator-grant.
func (h *SessionsHandler) OrchestratorGrant(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	project := chi.URLParam(r, "project")
	if r.Method == http.MethodGet {
		if _, _, ok := manageTeam(w, r, h.bs, h.ss.GetLiveSession, project, "read what a board's orchestrator may do", true); !ok {
			return
		}
		g, err := h.bs.GetOrchGrant(r.Context(), project)
		if err != nil {
			errInternalServer(w, "could not read the grant")
			return
		}
		parent, _, err := h.bs.TeamParent(r.Context(), project)
		if err != nil {
			errInternalServer(w, "could not read who started the team")
			return
		}
		if parent != "" {
			parent = h.bs.BoardLabel(r.Context(), parent)
		}
		writeJSON(w, http.StatusOK, struct {
			board.OrchGrant
			StartedBy string `json:"started_by,omitempty"` // the team whose Orchestrator started this one (#27315)
		}{g, parent})
		return
	}
	r, launcherOf, ok := manageTeam(w, r, h.bs, h.ss.GetLiveSession, project, "change what a board's orchestrator may do", true) // the Operator, or the Orchestrator of the team that started this one (task #30721)
	if !ok {
		return
	}
	setBy := "Operator"
	if launcherOf != "" {
		setBy = launcherLabel(r)
	}
	var body orchGrantBody
	if !readJSON(w, r, &body) {
		return
	}
	cur, err := h.bs.GetOrchGrant(r.Context(), project)
	if err != nil {
		errInternalServer(w, "could not read the grant")
		return
	}
	g := board.OrchGrant{Project: project, Enabled: body.Enabled, StopEnabled: body.StopEnabled, SeatSession: strings.TrimSpace(body.SeatSession), MaxPerHour: body.MaxPerHour, MaxLive: body.MaxLive, IdleMin: body.IdleMinutes}
	g.AutoWakeOnAssign = cur.AutoWakeOnAssign
	if body.AutoWakeOnAssign != nil {
		g.AutoWakeOnAssign = *body.AutoWakeOnAssign
	}
	g.ResourcesEnabled = cur.ResourcesEnabled
	if body.ResourcesEnabled != nil {
		g.ResourcesEnabled = *body.ResourcesEnabled
	}
	g.TeamsEnabled, g.MaxTeams = cur.TeamsEnabled, body.MaxTeams
	if body.TeamsEnabled != nil {
		g.TeamsEnabled = *body.TeamsEnabled
	} else if !g.Enabled {
		g.TeamsEnabled = false // a save that turns the main switch off and says nothing of this one turns it off too
	}
	if g.MaxTeams == 0 {
		g.MaxTeams = cur.MaxTeams
	}
	if g.TeamsEnabled && !g.Enabled {
		errBadRequest(w, "turn on the main switch before the Orchestrator may start new teams")
		return
	}
	g.AutomationsEnabled = cur.AutomationsEnabled
	if body.AutomationsEnabled != nil {
		g.AutomationsEnabled = *body.AutomationsEnabled
	}
	g.AutomationsMax, g.AutomationsMinIntervalMin, g.AutomationsShellNeedsApproval = cur.AutomationsMax, cur.AutomationsMinIntervalMin, cur.AutomationsShellNeedsApproval
	if body.AutomationsMax != nil {
		g.AutomationsMax = *body.AutomationsMax
	}
	if body.AutomationsMinInterval != nil {
		g.AutomationsMinIntervalMin = *body.AutomationsMinInterval
	}
	if body.AutomationsShellNeedsApproval != nil {
		g.AutomationsShellNeedsApproval = *body.AutomationsShellNeedsApproval
	}
	if g.MaxPerHour == 0 {
		g.MaxPerHour = cur.MaxPerHour
	}
	if g.MaxLive == 0 {
		g.MaxLive = cur.MaxLive
	}
	if g.IdleMin == 0 {
		g.IdleMin = cur.IdleMin
	}
	if g.Enabled {
		// the seat must be a live session of THIS board that is not a terminal and not archived: the Operator picks it from the board's own agents
		sess, err := h.ss.GetLiveSession(r.Context(), g.SeatSession)
		if err != nil || sess == nil || ptr.Value(sess.BoardName) != project || sess.IsArchived == 1 || sess.AgentType == at.Terminal {
			errBadRequest(w, "seat_session must be a live agent seated on this board")
			return
		}
	}
	if launcherOf != "" { // never more than the launching team's own grant
		p, err := h.bs.GetOrchGrant(r.Context(), launcherOf)
		if err != nil {
			errInternalServer(w, "could not read the launching team's grant")
			return
		}
		if why := launcherGrantRaise(p, cur, g); why != "" {
			orchRefusal(w, http.StatusForbidden, "beyond_launcher", why)
			return
		}
	}
	if err := h.bs.SetOrchGrant(r.Context(), g, setBy); err != nil {
		if errors.Is(err, board.ErrOrchGrantInvalid) {
			errBadRequest(w, err.Error())
			return
		}
		errInternalServer(w, "could not save the grant")
		return
	}
	h.recordSeatIdentity(r.Context(), project, g.SeatSession)                    // who the seat is, from the Operator's own save (task #28698)
	noteSettingsChange(h.bs, r, project, orchGrantShown(cur), orchGrantShown(g)) // what the Orchestrator is told changed (#13173)
	if cur.Enabled != g.Enabled || cur.AutoWakeOnAssign != g.AutoWakeOnAssign || cur.StopEnabled != g.StopEnabled || cur.ResourcesEnabled != g.ResourcesEnabled || cur.AutomationsEnabled != g.AutomationsEnabled || cur.AutomationsMax != g.AutomationsMax || cur.AutomationsMinIntervalMin != g.AutomationsMinIntervalMin || cur.AutomationsShellNeedsApproval != g.AutomationsShellNeedsApproval || cur.TeamsEnabled != g.TeamsEnabled || cur.MaxTeams != g.MaxTeams || cur.SeatSession != g.SeatSession || cur.MaxPerHour != g.MaxPerHour || cur.MaxLive != g.MaxLive || cur.IdleMin != g.IdleMin {
		if id, err := h.bs.ReserveLifecycle(r.Context(), project, "grant", setBy, h.orchGrantWords(r.Context(), g), nil); err == nil {
			_ = h.bs.FinishLifecycle(r.Context(), id, "ok", "")
		}
	}
	if cur.Enabled != g.Enabled { // the running Orchestrator is told at once, once per change and only the seat: turned on, how to launch; turned off, to ask the Operator (#17622)
		seat := g.SeatSession
		if !g.Enabled {
			seat = cur.SeatSession
		}
		h.tellSeatOfChange(r.Context(), project, seat, launchAbility, func(a *teamAbilities) { a.MayLaunch, a.MayTeams = g.Enabled, g.TeamsEnabled })
		if g.Enabled && g.TeamsEnabled {
			h.tellSeatOfChange(r.Context(), project, seat, teamsAbility, func(a *teamAbilities) { a.MayLaunch, a.MayTeams, a.MaxTeams = true, true, g.MaxTeams })
		}
	} else if g.Enabled && cur.StopEnabled != g.StopEnabled { // the stop switch flipped while the main one stays on: the seat is told its stop line (#17710)
		h.tellSeatOfChange(r.Context(), project, g.SeatSession, stopAbility, func(a *teamAbilities) { a.MayLaunch, a.MayStop = true, g.StopEnabled })
	}
	if cur.Enabled && g.Enabled && (cur.TeamsEnabled != g.TeamsEnabled || (g.TeamsEnabled && cur.MaxTeams != g.MaxTeams)) { // "Start new teams" changed while the main switch stays on (#27314)
		h.tellSeatOfChange(r.Context(), project, g.SeatSession, teamsChangedLine, func(a *teamAbilities) { a.MayLaunch, a.MayTeams, a.MaxTeams = true, g.TeamsEnabled, g.MaxTeams })
	}
	if g.Enabled && cur.Enabled == g.Enabled && (cur.AutomationsEnabled != g.AutomationsEnabled || g.AutomationsEnabled && automationsLimitsChanged(cur, g)) { // the automations switch or its limits changed while the main one stays on (#27679)
		h.tellSeatOfChange(r.Context(), project, g.SeatSession, automationsAbility, func(a *teamAbilities) { a.MayLaunch = true; a.setAutomations(g) })
	}
	saved, _ := h.bs.GetOrchGrant(r.Context(), project)
	writeJSON(w, http.StatusOK, saved)
}

// orchGrantWords is what the log row says of a change: the switch, the seat's name on the board (cleaned) and the caps, so the log shows who could act and how far.
func (h *SessionsHandler) orchGrantWords(ctx context.Context, g board.OrchGrant) string {
	words := "switch off"
	if g.Enabled {
		words = "switch on"
	}
	if !g.AutoWakeOnAssign {
		words += ", auto-wake on assign off"
	}
	if g.StopEnabled {
		words += ", stop on"
	}
	if g.TeamsEnabled {
		words += fmt.Sprintf(", new teams on (%d at once)", g.MaxTeams)
	}
	if g.AutomationsEnabled {
		words += fmt.Sprintf(", automations on (max %s, every %s, shell approval %s)", limitWords(g.AutomationsMax, ""), limitWords(g.AutomationsMinIntervalMin, " min"), onOff(g.AutomationsShellNeedsApproval))
	}
	if g.ResourcesEnabled {
		words += ", resources on"
	} else {
		words += ", resources off"
	}
	if g.SeatSession != "" {
		seat := "a session that is gone"
		if sess, err := h.ss.GetLiveSession(ctx, g.SeatSession); err == nil && sess != nil {
			seat = h.orchActor(sess)
		}
		words += ", seat " + seat
	}
	return words + fmt.Sprintf(", %d an hour, %d live, idle %d min", g.MaxPerHour, g.MaxLive, g.IdleMin)
}

// LifecycleLog answers GET /api/board/{project}/lifecycle-log.
func (h *SessionsHandler) LifecycleLog(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	if !operatorWrites(w, r, "read what agents did to a board's agents") {
		return
	}
	// A server collaborator reads the log too ("server_collab_governance/1", task #29428), less what is not theirs to read (lifecycle_log_collab.go).
	collabID, collab := collabCaller(r)
	chief := ""
	if collab {
		settings, serr := h.ss.GetSettings(r.Context())
		var refused bool
		if chief, refused = collabLifecycleScope(settings, serr, chi.URLParam(r, "project"), func(id string) (string, error) {
			b, err := h.bs.GetBoard(r.Context(), id)
			if errors.Is(err, board.ErrBoardNotFound) || (err == nil && b == nil) {
				return "", nil // a team with no label of its own: its id is its name
			}
			if err != nil {
				return "", err
			}
			return b.Label, nil
		}); refused {
			writeError(w, http.StatusForbidden, "owner_only", "only the owner of this computer reads this team's log")
			return
		}
	}
	rows, err := h.bs.LifecycleLog(r.Context(), chi.URLParam(r, "project"), 100)
	if err != nil {
		errInternalServer(w, "could not read the log")
		return
	}
	if rows == nil {
		rows = []board.LifecycleEntry{}
	}
	if collab {
		rows = collabLifecycleRows(rows, chief)
		slog.Info("[cloud] a server collaborator read a team's lifecycle log", "board", chi.URLParam(r, "project"), "by", "collab:"+collabID, "rows", len(rows))
	}
	for i := range rows { // the session id a finished launch row keeps for the live cap is bookkeeping, never a sentence for a person (#13903)
		if strings.HasPrefix(rows[i].Note, board.LaunchedSessionNotePrefix) {
			rows[i].Note = ""
		}
	}
	writeJSON(w, http.StatusOK, rows)
}

// orchRefusal writes a refusal with a code a caller can match on.
func orchRefusal(w http.ResponseWriter, status int, code, msg string) {
	if status == http.StatusTooManyRequests { // a per-action cap (restarts an hour): marked, so the dashboard's pollers do not take it for an overloaded server
		httputil.WriteActionLimitBody(w, 0, map[string]string{"error": msg, "message": msg, "code": code})
		return
	}
	writeErrorWith(w, status, msg, map[string]any{"message": msg, "code": code})
}

// orchSeat is who the request is as the board's orchestrator, re-resolved from the records on every request: the verified token's session must be the session the Operator named, its live row must be on
// this board, and the grant must be on. It answers the refusal itself.
func (h *SessionsHandler) orchSeat(w http.ResponseWriter, r *http.Request, project string) (board.OrchGrant, *store.LiveSession, bool) {
	owner, ok := VerifiedSession(r.Context())
	if !ok {
		orchRefusal(w, http.StatusForbidden, "agent_only", "this is an agent's request: it needs an agent session's token")
		return board.OrchGrant{}, nil, false
	}
	g, err := h.bs.GetOrchGrant(r.Context(), project)
	if err != nil {
		errInternalServer(w, "could not read the grant")
		return g, nil, false
	}
	if !g.Enabled {
		orchRefusal(w, http.StatusForbidden, "orchestrator_switch_off", "the Operator has not allowed this board's orchestrator to wake, sleep, stop or start agents")
		return g, nil, false
	}
	if g.SeatSession == "" || owner.SessionID != g.SeatSession {
		orchRefusal(w, http.StatusForbidden, "not_the_seat", "only the orchestrator seat the Operator named may do this")
		return g, nil, false
	}
	sess, err := h.ss.GetLiveSession(r.Context(), owner.SessionID)
	if err != nil || sess == nil || ptr.Value(sess.BoardName) != project || sess.IsArchived == 1 {
		orchRefusal(w, http.StatusForbidden, "not_the_seat", "the seat's session is not on this board")
		return g, nil, false
	}
	if h.boardHandler != nil && h.boardHandler.IsPaused(project) {
		orchRefusal(w, http.StatusConflict, "board_paused", "the board is paused: nothing is woken, put to sleep or started until it is resumed")
		return g, nil, false
	}
	return g, sess, true
}

// orchTarget resolves the agent to act on from the BOARD'S OWN seats, by member, never from a session name the caller supplies, and refuses what is not a plain agent of this board.
func (h *SessionsHandler) orchTarget(w http.ResponseWriter, r *http.Request, project string, seat *store.LiveSession) (*store.LiveSession, string, bool) {
	return h.orchTargetFor(w, r, project, seat, false)
}

// orchTargetFor is orchTarget; allowArchived lets an archived member through (wake and sleep bring it back, #19673).
func (h *SessionsHandler) orchTargetFor(w http.ResponseWriter, r *http.Request, project string, seat *store.LiveSession, allowArchived bool) (*store.LiveSession, string, bool) {
	member := chi.URLParam(r, "subscriber")
	if un, err := url.PathUnescape(member); err == nil { // chi routes on the escaped path, so a name with a slash or a space (UX%2FUX%20Engineer) arrives escaped (#13415)
		member = un
	}
	member = strings.TrimSpace(member)
	if member == "" || strings.EqualFold(member, "Operator") {
		orchRefusal(w, http.StatusBadRequest, "bad_target", "name an agent of this board")
		return nil, "", false
	}
	sub, err := h.bs.GetProjectSubscription(r.Context(), project, member)
	if err != nil || sub == nil || sub.SessionName == "" {
		orchRefusal(w, http.StatusNotFound, "no_such_agent", "no agent of this board has that name")
		return nil, "", false
	}
	sid := naming.SessionIDFromName(sub.SessionName)
	target, err := h.ss.GetLiveSession(r.Context(), sid)
	switch {
	case err != nil || target == nil || ptr.Value(target.BoardName) != project:
		orchRefusal(w, http.StatusNotFound, "no_such_agent", "that agent is not seated on this board")
	case target.SessionID == seat.SessionID:
		orchRefusal(w, http.StatusForbidden, "not_itself", "the orchestrator seat cannot wake, sleep, stop or interrupt itself")
	case target.AgentType == at.Terminal:
		orchRefusal(w, http.StatusForbidden, "not_an_agent", "a terminal is not an agent")
	case target.IsArchived == 1 && !allowArchived:
		orchRefusal(w, http.StatusConflict, "archived", "that agent is archived")
	default:
		return target, sub.SubscriberID, true
	}
	return nil, "", false
}

// orchName is a member name as the log and the board line carry it: data, cleaned and cut.
func orchName(s string) string {
	s = strings.ReplaceAll(clitext.CleanName(s), "@", "") // a name in the log or on the board can never mention anyone
	if r := []rune(s); len(r) > 60 {
		s = string(r[:60])
	}
	return s
}

// OrchestratorWake: POST /api/board/{project}/agents/{subscriber}/wake. No body is read.
func (h *SessionsHandler) OrchestratorWake(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	g, seat, ok := h.orchSeat(w, r, project)
	if !ok {
		return
	}
	target, member, ok := h.orchTargetFor(w, r, project, seat, true)
	if !ok {
		return
	}
	target = h.startable(r.Context(), target) // an ended agent is Archived: Start brings it back (#19696)
	if target.IsSleeping != 1 {
		// A row still awake whose CLI has ended and left a plain shell (a killed process the reconciler has not marked yet, #13413) is Ended: it is put to sleep as the reconciler would and woken now,
		// instead of refused as awake. A running CLI, or a terminal that cannot be read, is still awake.
		name := naming.SessionName(target.AgentType, target.SessionID)
		if !h.markEndedAfterFailedSend(r.Context(), name, target.AgentType, target.SessionID) {
			orchRefusal(w, http.StatusConflict, "not_asleep", "that agent is not asleep")
			return
		}
		ended := *target
		ended.IsSleeping = 1
		target = &ended
	}
	actor, who := h.orchActor(seat), orchName(member)
	id, err := h.reserveForBoard(r.Context(), project, board.LifecycleWake, actor, who, g)
	if errors.Is(err, board.ErrLifecycleCapLive) {
		// At the live limit: name who has been idle longest, and with ?swap=1 put the idlest to sleep first and try again (#18114).
		idlest := h.idlestSleepers(r.Context(), project, g, target, 3)
		if r.URL.Query().Get("swap") == "1" && len(idlest) > 0 {
			if sid, serr := h.bs.ReserveLifecycle(r.Context(), project, board.LifecycleSleep, actor, orchName(idlest[0].Member), nil); serr == nil {
				h.sleepNow(r.Context(), idlest[0].Session)
				_ = h.bs.FinishLifecycle(r.Context(), sid, "ok", "")
				h.sayLifecycle(r.Context(), project, actor+" put "+orchName(idlest[0].Member)+" to sleep to make room for "+who)
				id, err = h.reserveForBoard(r.Context(), project, board.LifecycleWake, actor, who, g)
			}
		}
		if err != nil {
			code, msg := capRefusal(err, g)
			body := map[string]string{"error": msg, "message": msg, "code": code}
			if code == "board_live_limit" && len(idlest) > 0 {
				names := make([]string, len(idlest))
				for i, c := range idlest {
					names[i] = orchName(c.Member)
				}
				body["idlest"] = strings.Join(names, ", ")
				body["message"] = msg + fmt.Sprintf(". Idle longest (no task, no activity): %s. To put %s to sleep and wake %s in one step: coral-board wake %s --swap", strings.Join(names, ", "), names[0], who, who)
				body["error"] = body["message"]
			}
			httputil.WriteActionLimitBody(w, 0, body)
			return
		}
	}
	if err != nil {
		h.refuseCap(w, err, g)
		return
	}
	ctx, cancel := lifecycleCtx(r.Context())
	defer cancel()
	if err := h.wakeExistingSession(ctx, target); err != nil {
		slog.Warn("orchestrator wake failed", "board", project, "error", err)
		_ = h.bs.FinishLifecycle(r.Context(), id, "failed", "the wake failed")
		orchRefusal(w, http.StatusBadGateway, "wake_failed", "Coral could not wake that agent")
		return
	}
	_ = h.bs.FinishLifecycle(r.Context(), id, "ok", "")
	h.sayLifecycle(r.Context(), project, actor+" woke "+who)
	h.tellWoken(r.Context(), project, member)
	h.kickWS()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "woke": who})
}

// AutoWakeAssigneeForTask wakes a sleeping board member when the board's Orchestrator seat assigns or reassigns a task to it (#28366).
// It honors the same wake grant, seat, board-pause, archive, terminal, and cap checks as OrchestratorWake and never runs through Coral Hub.
// Returns (cleanedName, true) only when this call woke the agent; fails closed so the task write still succeeds with its normal warning.
func (h *SessionsHandler) AutoWakeAssigneeForTask(r *http.Request, project, assignee string) (string, bool) {
	assignee = strings.TrimSpace(assignee)
	if r == nil || h.bs == nil || h.ss == nil || project == "" || assignee == "" || board.IsOperatorName(assignee) {
		return "", false
	}
	if cloud.Tunneled(r) {
		return "", false
	}
	ctx := r.Context()
	owner, ok := VerifiedSession(ctx)
	if !ok {
		return "", false
	}
	g, err := h.bs.GetOrchGrant(ctx, project)
	if err != nil || !g.Enabled || !g.AutoWakeOnAssign || g.SeatSession == "" || owner.SessionID != g.SeatSession {
		return "", false
	}
	seat, err := h.ss.GetLiveSession(ctx, owner.SessionID)
	if err != nil || seat == nil || ptr.Value(seat.BoardName) != project || seat.IsArchived == 1 {
		return "", false
	}
	if h.boardHandler != nil && h.boardHandler.IsPaused(project) {
		return "", false
	}
	sub, err := h.bs.GetProjectSubscription(ctx, project, assignee)
	if err != nil || sub == nil || sub.SessionName == "" {
		return "", false
	}
	sid := naming.SessionIDFromName(sub.SessionName)
	target, err := h.ss.GetLiveSession(ctx, sid)
	if err != nil || target == nil || ptr.Value(target.BoardName) != project || target.SessionID == seat.SessionID || target.AgentType == at.Terminal || target.IsArchived == 1 || target.IsSleeping != 1 {
		return "", false
	}
	mu, _ := autoWakeLocks.LoadOrStore(sid, &sync.Mutex{})
	mu.(*sync.Mutex).Lock()
	defer mu.(*sync.Mutex).Unlock()
	target, err = h.ss.GetLiveSession(ctx, sid)
	if err != nil || target == nil || ptr.Value(target.BoardName) != project || target.IsArchived == 1 || target.IsSleeping != 1 {
		return "", false
	}
	if reason := sleepReason(*target); reason != "" && reason != store.SleepReasonIdle && reason != store.SleepReasonCoralStopped {
		return "", false
	}
	actor, who := h.orchActor(seat), orchName(sub.SubscriberID)
	id, err := h.reserveForBoard(ctx, project, board.LifecycleWake, actor, who, g)
	if err != nil {
		return "", false
	}
	wctx, cancel := lifecycleCtx(ctx)
	defer cancel()
	if err := h.wakeExistingSession(wctx, target); err != nil {
		slog.Warn("auto-wake on task assign failed", "board", project, "assignee", who, "error", err)
		_ = h.bs.FinishLifecycle(ctx, id, "failed", "the wake failed")
		return "", false
	}
	_ = h.bs.FinishLifecycle(ctx, id, "ok", "")
	h.sayLifecycle(ctx, project, actor+" woke "+who)
	h.tellWoken(ctx, project, sub.SubscriberID)
	h.kickWS()
	return who, true
}

// OrchestratorWakeNotice is the ONE line a woken agent is given by Coral, never any text of the caller's: a resumed agent re-ran its last step (a runaway test) twice, so it is told to read the board first.
const OrchestratorWakeNotice = "[Coral] Woken by the Orchestrator: read the board before resuming any earlier command."

// tellWoken addresses the fixed wake line to the woken agent on the board; the notifier delivers it through the normal notice gate (held while a prompt is open, never typed over a draft).
func (h *SessionsHandler) tellWoken(ctx context.Context, project, member string) {
	if _, err := h.bs.PostSystemMessage(ctx, project, board.CoralSender, "@"+orchName(member)+" "+OrchestratorWakeNotice, nil); err != nil {
		slog.Warn("wake line not posted", "board", project, "error", err)
	}
}

// OrchestratorSleep: POST /api/board/{project}/agents/{subscriber}/sleep. No body is read.
func (h *SessionsHandler) OrchestratorSleep(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	g, seat, ok := h.orchSeat(w, r, project)
	if !ok {
		return
	}
	target, member, ok := h.orchTargetFor(w, r, project, seat, true)
	if !ok {
		return
	}
	if target.IsArchived == 1 { // Archived -> Sleep -> Sleeping (#19673): its session is already ended, only the flag goes
		if err := h.ss.SetSessionArchived(r.Context(), target.SessionID, false); err != nil {
			errInternalServer(w, "could not move the agent to sleeping")
			return
		}
		actor, who := h.orchActor(seat), orchName(member)
		h.sayLifecycle(r.Context(), project, actor+" moved "+who+" from archived to asleep")
		h.kickWS()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "slept": who})
		return
	}
	if target.IsSleeping == 1 {
		orchRefusal(w, http.StatusConflict, "already_asleep", "that agent is already asleep")
		return
	}
	if code, why := h.refuseSleepNow(r.Context(), project, target, member, g); code != "" {
		orchRefusal(w, http.StatusConflict, code, why)
		return
	}
	actor, who := h.orchActor(seat), orchName(member)
	id, err := h.bs.ReserveLifecycle(r.Context(), project, board.LifecycleSleep, actor, who, nil)
	if err != nil {
		errInternalServer(w, "could not write the log")
		return
	}
	h.sleepNow(r.Context(), target)
	_ = h.bs.FinishLifecycle(r.Context(), id, "ok", "")
	h.sayLifecycle(r.Context(), project, actor+" put "+who+" to sleep")
	h.kickWS()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "slept": who})
}

// OrchestratorInterrupt: POST /api/board/{project}/agents/{subscriber}/interrupt (#19673: it was /stop). Interrupt the agent's current turn (the same as the composer's Stop button: Escape for Claude/Codex, Ctrl-C for Hermes). An agent that is
// idle or asleep gets a plain sentence, not an error; one at a prompt or a dialog is refused (a stop there can answer it by accident). No body is read.
func (h *SessionsHandler) OrchestratorInterrupt(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	g, seat, ok := h.orchSeat(w, r, project)
	if !ok {
		return
	}
	if !g.StopEnabled {
		orchRefusal(w, http.StatusForbidden, "stop_not_enabled", "the Operator has not enabled the stop setting for this board's orchestrator (orchestrator-grant stop_enabled)")
		return
	}
	target, member, ok := h.orchTarget(w, r, project, seat)
	if !ok {
		return
	}
	actor, who := h.orchActor(seat), orchName(member)
	if target.IsSleeping == 1 {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "stopped": false, "name": who, "note": who + " is asleep; nothing to stop"})
		return
	}
	st := h.deriveSingleSessionState(r.Context(), target.SessionID, 0)
	if st.NeedsInput {
		orchRefusal(w, http.StatusConflict, "waiting_for_the_person", "that agent waits for the person's answer (a permission prompt or a question): stopping it could answer the dialog by accident")
		return
	}
	if skip, ok := ptymanager.SkippedOf(naming.SessionName(target.AgentType, target.SessionID)); ok && strings.HasPrefix(skip.Why, ptymanager.SkipPrompt) {
		orchRefusal(w, http.StatusConflict, "at_a_dialog", "that agent is at a dialog at its terminal: stopping it could answer the dialog by accident")
		return
	}
	if !st.InTurn && !st.Working {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "stopped": false, "name": who, "note": who + " is not working; nothing to stop"})
		return
	}
	pane := naming.SessionName(target.AgentType, target.SessionID)
	// The Escape is Coral's own key, not a person's: it asks the automated-input gate first, as every automated key does (a CLI that has exited is a shell, a person typing or a draft in the box would take the key), and before the hourly cap is spent on it.
	if automatedInputBlocked(r.Context(), h.terminal, pane, target.AgentType, target.SessionID, "orchestrator stop") {
		orchRefusal(w, http.StatusConflict, "input_held", "that agent's terminal is not taking automated keys right now (its CLI has exited, or a person is typing or has a draft there): nothing was sent")
		return
	}
	id, err := h.reserveForBoard(r.Context(), project, board.LifecycleStop, actor, who, g)
	if err != nil {
		h.refuseCap(w, err, g)
		return
	}
	keys := []string{"Escape"}
	if target.AgentType == at.Hermes {
		keys = []string{"C-c"}
	}
	if err := h.terminal.SendRawInput(r.Context(), terminalinput.Internal, pane, keys, target.AgentType, target.SessionID); err != nil {
		slog.Warn("orchestrator stop failed", "board", project, "error", err)
		_ = h.bs.FinishLifecycle(r.Context(), id, "failed", err.Error())
		orchRefusal(w, http.StatusBadGateway, "stop_failed", "Coral could not send the stop to that agent's terminal")
		return
	}
	_ = h.bs.FinishLifecycle(r.Context(), id, "ok", "")
	if h.touches != nil {
		h.touches.Touch(r.Context(), target.SessionID, board.TouchStop, board.TouchLocal)
	}
	h.sayLifecycle(r.Context(), project, actor+" stopped "+who+"'s turn")
	h.kickWS()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "stopped": true, "name": who})
}

// OrchestratorStop: POST /api/board/{project}/agents/{subscriber}/stop. Stop archives (#19673): the agent's session ends (a working agent is cut off with it), the seat stays with the team, and the agent shows as
// Archived until it is started again. Behind the grant's stop switch. The Orchestrator seat and the team's last Orchestrator are refused; an agent that waits for the person's answer or sits at a dialog is refused
// too (archiving it would hide the question). An agent already archived gets a plain sentence. The body is optional: {"remove_worktree": true} also removes the worker's own worktree (#21468), only one it was started
// with, only when clean, and the branch is kept; the answer says what happened in "worktree".
func (h *SessionsHandler) OrchestratorStop(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	g, seat, ok := h.orchSeat(w, r, project)
	if !ok {
		return
	}
	if !g.StopEnabled {
		orchRefusal(w, http.StatusForbidden, "stop_not_enabled", "the Operator has not enabled the stop setting for this board's orchestrator (orchestrator-grant stop_enabled)")
		return
	}
	target, member, ok := h.orchTargetFor(w, r, project, seat, true)
	if !ok {
		return
	}
	var ask struct {
		RemoveWorktree bool `json:"remove_worktree"`
	}
	_ = decodeJSON(r, &ask) // no body is a plain stop
	actor, who := h.orchActor(seat), orchName(member)
	if target.IsArchived == 1 {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "stopped": false, "name": who, "note": who + " is already archived"})
		return
	}
	if code, why := h.refuseSleepNowPrompt(r.Context(), project, target, member); code != "" {
		orchRefusal(w, http.StatusConflict, code, why)
		return
	}
	if h.refuseArchive(w, r.Context(), target) {
		return
	}
	id, err := h.reserveForBoard(r.Context(), project, board.LifecycleStop, actor, who, g)
	if err != nil {
		h.refuseCap(w, err, g)
		return
	}
	if target.IsSleeping != 1 {
		h.sleepNow(r.Context(), target)
	}
	if err := h.ss.SetSessionArchived(r.Context(), target.SessionID, true); err != nil {
		_ = h.bs.FinishLifecycle(r.Context(), id, "failed", "the archive failed")
		errInternalServer(w, "could not archive the agent")
		return
	}
	_ = h.bs.FinishLifecycle(r.Context(), id, "ok", "")
	h.sayLifecycle(r.Context(), project, actor+" stopped and archived "+who)
	h.kickWS()
	resp := map[string]any{"ok": true, "stopped": true, "archived": true, "name": who}
	if ask.RemoveWorktree { // the seat is this board's Orchestrator and the target is on this board (orchTargetFor): the flag is theirs to ask
		ans := h.removeTaskWorktree(r.Context(), target)
		if ans.State == "kept" {
			h.recordWorktreeKept(r, target, ans, actor)
		}
		resp["worktree"] = ans
	}
	writeJSON(w, http.StatusOK, resp)
}

// refuseSleepNowPrompt is the part of that refusal about the person: the agent waits on a permission prompt, a question, a dialog or an answer from the Operator (hiding it, by sleep or archive, would lose it).
func (h *SessionsHandler) refuseSleepNowPrompt(ctx context.Context, project string, target *store.LiveSession, member string) (code, why string) {
	st := h.deriveSingleSessionState(ctx, target.SessionID, 0)
	if st.NeedsInput {
		return "waiting_for_the_person", "that agent waits for the person's answer (a permission prompt or a question): leave it"
	}
	if skip, ok := ptymanager.SkippedOf(naming.SessionName(target.AgentType, target.SessionID)); ok && strings.HasPrefix(skip.Why, ptymanager.SkipPrompt) {
		return "at_a_dialog", "that agent is at a dialog at its terminal: sleeping it would hide a stuck prompt, so answer it or leave it where the Operator can see it"
	}
	if qs, err := h.bs.ListOperatorQuestions(ctx, project); err == nil {
		for _, q := range qs {
			if strings.EqualFold(q.SubscriberID, member) {
				return "waiting_for_the_person", "that agent waits for the Operator's reply: leave it"
			}
		}
	}
	if asks, err := h.bs.OpenAsks(ctx, project, time.Now()); err == nil {
		for _, a := range asks {
			if strings.EqualFold(a.Member, "Operator") && strings.EqualFold(a.Asker, member) {
				return "waiting_for_the_person", "that agent has asked the Operator a question that is not answered yet: leave it"
			}
		}
	}
	return "", ""
}

// refuseSleepNow says why an agent must not be put to sleep now: it waits on the person (a permission prompt, a question, an ask to the Operator: that is theirs to answer), or it is working and has not been
// idle for the grant's minutes. "" when it may be.
func (h *SessionsHandler) refuseSleepNow(ctx context.Context, project string, target *store.LiveSession, member string, g board.OrchGrant) (code, why string) {
	if code, why := h.refuseSleepNowPrompt(ctx, project, target, member); code != "" {
		return code, why
	}
	st := h.deriveSingleSessionState(ctx, target.SessionID, 0)
	if st.InTurn || st.Working {
		idle := time.Duration(g.IdleMin) * time.Minute
		if st.LastEvent.IsZero() || time.Since(st.LastEvent) < idle {
			slog.Info("sleep refused: the agent reads as working", "session", target.SessionID, "in_turn", st.InTurn, "working", st.Working, "last_event", st.LastEvent, "last_stop", st.LastStop)
			return "working", fmt.Sprintf("that agent is working: it may be put to sleep after %d minutes without activity (%s)", g.IdleMin, sleepRefusalEvidence(st)) // the evidence: a refusal for an agent that looks idle can be traced (#19529)
		}
	}
	return "", ""
}

// sleepRefusalEvidence says which signals held a sleep: whether the agent reads as in a turn and as working, and how long ago its last event and its last stop were.
func sleepRefusalEvidence(st SessionState) string {
	ago := func(t time.Time) string {
		if t.IsZero() {
			return "none"
		}
		return fmt.Sprintf("%ds ago", int(time.Since(t).Seconds()))
	}
	yn := func(b bool) string {
		if b {
			return "yes"
		}
		return "no"
	}
	return fmt.Sprintf("in a turn: %s, working: %s, last event %s, last stop %s", yn(st.InTurn), yn(st.Working), ago(st.LastEvent), ago(st.LastStop))
}

// sleeper is an awake agent that may be put to sleep to make room: who, its session, and how long it has been without activity.
type sleeper struct {
	Member  string
	Session *store.LiveSession
	Idle    time.Duration
}

// idlestSleepers are up to n awake agents of the board that could be put to sleep now (the sleep rules pass: not waiting on the person, not working, not at a dialog) and hold no task in progress, the one idle
// longest first (#18114). The seat, the agent being woken and terminals are never named.
func (h *SessionsHandler) idlestSleepers(ctx context.Context, project string, g board.OrchGrant, target *store.LiveSession, n int) []sleeper {
	rows, err := h.ss.GetBoardSessions(ctx, project)
	if err != nil {
		return nil
	}
	subs, err := h.bs.ListSubscribers(ctx, project)
	if err != nil {
		return nil
	}
	memberOf := map[string]string{}
	for _, sub := range subs {
		if sub.SessionName != "" {
			memberOf[naming.SessionIDFromName(sub.SessionName)] = sub.SubscriberID
		}
	}
	var out []sleeper
	for _, row := range rows {
		member := memberOf[row.SessionID]
		if member == "" || row.IsSleeping != 0 || row.IsArchived != 0 || row.SessionID == g.SeatSession || row.SessionID == target.SessionID || row.AgentType == at.Terminal {
			continue
		}
		live, err := h.ss.GetLiveSession(ctx, row.SessionID)
		if err != nil || live == nil {
			continue
		}
		if code, _ := h.refuseSleepNow(ctx, project, live, member, g); code != "" {
			continue
		}
		if ids, err := h.bs.InProgressTaskIDsOf(ctx, project, member); err != nil || len(ids) > 0 {
			continue
		}
		idle := time.Duration(1<<62 - 1) // no event on record: idle as long as can be told
		if st := h.deriveSingleSessionState(ctx, live.SessionID, 0); !st.LastEvent.IsZero() {
			idle = time.Since(st.LastEvent)
		}
		out = append(out, sleeper{Member: member, Session: live, Idle: idle})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Idle > out[j].Idle })
	if len(out) > n {
		out = out[:n]
	}
	return out
}

// reserveForBoard writes a launch or wake into the log, within the grant's caps when the switch is on (the caps and the write are one statement).
func (h *SessionsHandler) reserveForBoard(ctx context.Context, project, kind, actor, target string, g board.OrchGrant) (int64, error) {
	if !g.Enabled {
		return h.bs.ReserveLifecycle(ctx, project, kind, actor, target, nil)
	}
	live := 0
	onBoard := map[string]bool{}
	if rows, err := h.ss.GetBoardSessions(ctx, project); err == nil {
		for _, s := range rows {
			onBoard[s.SessionID] = true
			if s.IsSleeping == 0 && s.IsArchived == 0 && s.SessionID != g.SeatSession { // the seat is not counted: "five" means five helpers besides the Orchestrator (#13891)
				live++
			}
		}
	}
	// The agents the team's members started somewhere else (another board, no board, another computer's) count too: placement is only placement (#13903).
	if ids, err := h.bs.LaunchedSessionIDs(ctx, project, 500); err == nil {
		for _, id := range ids {
			if onBoard[id] || id == g.SeatSession {
				continue
			}
			onBoard[id] = true
			if ls, err := h.ss.GetLiveSession(ctx, id); err == nil && ls != nil && ls.IsSleeping == 0 && ls.IsArchived == 0 {
				live++
			}
		}
	}
	return h.bs.ReserveLifecycle(ctx, project, kind, actor, target, &board.LifecycleCaps{MaxPerHour: g.MaxPerHour, MaxLive: g.MaxLive, Live: live})
}

// refuseCap answers 429 with which cap was reached and how to raise it; any other error is a 500.
func (h *SessionsHandler) refuseCap(w http.ResponseWriter, err error, g board.OrchGrant) {
	code, msg := capRefusal(err, g)
	if code == "lifecycle_log_failed" {
		errInternalServer(w, msg)
		return
	}
	httputil.WriteActionLimitBody(w, 0, map[string]string{"error": msg, "message": msg, "code": code}) // a limit on this board's agents, not an overloaded Coral (the same body orchRefusal writes)
}

// orchActor is the name the log and the board line carry for the seat: its member name on the board, cleaned.
func (h *SessionsHandler) orchActor(seat *store.LiveSession) string {
	name := seat.AgentName
	if seat.DisplayName != nil && *seat.DisplayName != "" {
		name = *seat.DisplayName
	}
	return orchName(name)
}

// sayLifecycle puts one line on the board, from Coral, so the board shows what was done to its agents.
func (h *SessionsHandler) sayLifecycle(ctx context.Context, project, text string) {
	if _, err := h.bs.PostSystemMessage(ctx, project, "Coral", "[Coral] "+text, nil); err != nil {
		slog.Warn("lifecycle line not posted", "board", project, "error", err)
	}
}

// sleepNow puts a session to sleep: its terminal is killed to free resources and the row says it sleeps (what the session's own sleep route does).
func (h *SessionsHandler) sleepNow(ctx context.Context, sess *store.LiveSession) {
	h.modelSwitches.end(sess.SessionID, "The agent was put to sleep before the change was confirmed.") // #6219
	h.ss.SetSessionSleeping(ctx, sess.SessionID, true)
	if err := h.terminal.KillSessionOnly(ctx, sess.AgentName, sess.AgentType, sess.SessionID); err != nil {
		slog.Warn("failed to kill the terminal while putting an agent to sleep", "session", sess.SessionID[:min(8, len(sess.SessionID))], "error", err)
	}
}

// beginAgentLaunch writes an agent's launch onto a board into the board's log (whether or not the switch is on: today's helper launches become visible) and, when the Operator's switch is on, holds it to the
// board's caps in the same statement. It answers the refusal itself and returns the log row to finish; 0 means nothing was logged (not an agent's launch, or no board to log it on).
func (h *SessionsHandler) beginAgentLaunch(w http.ResponseWriter, r *http.Request, project, target string) (int64, bool) {
	id, g, err := h.reserveAgentLaunch(r, project, target)
	if err != nil {
		h.refuseCap(w, err, g)
		return 0, false
	}
	return id, true
}

// reserveAgentLaunch is the log row and cap check of one agent launch; a team launch calls it once per member, so a team cannot start more than the caps allow. The id is 0 when nothing is logged (not an agent's
// launch, or no board). The error is a cap (refuseCap says it) or a failure to read or write.
func (h *SessionsHandler) reserveAgentLaunch(r *http.Request, project, target string) (int64, board.OrchGrant, error) {
	owner, hasSession := VerifiedSession(r.Context())
	isAgent := hasSession || callerActor(r).Kind == ActorToken
	if !isAgent || h.bs == nil || project == "" {
		return 0, board.OrchGrant{}, nil
	}
	g, err := h.bs.GetOrchGrant(r.Context(), project)
	if err != nil {
		return 0, g, err
	}
	actor := ""
	if hasSession {
		if sess, err := h.ss.GetLiveSession(r.Context(), owner.SessionID); err == nil && sess != nil {
			actor = h.orchActor(sess)
		}
		if actor == "" {
			actor = orchName(owner.SessionName)
		}
	}
	if actor == "" {
		actor = orchName(callerActor(r).Name)
	}
	id, err := h.reserveForBoard(r.Context(), project, board.LifecycleLaunch, actor, orchName(target), g)
	return id, g, err
}

// capRefusal is refuseCap's answer as a team member's entry: the member is not started and says which cap.
func capRefusal(err error, g board.OrchGrant) (code, msg string) {
	switch {
	case errors.Is(err, board.ErrLifecycleCapHour):
		return "board_hourly_limit", fmt.Sprintf("this board's limit of %d launches and wakes an hour is used up: wait, or ask the Operator to raise it in the team's settings (Orchestrator access)", g.MaxPerHour)
	case errors.Is(err, board.ErrLifecycleCapLive):
		return "board_live_limit", fmt.Sprintf("this board already has %d live agents: put some to sleep, or ask the Operator to raise the limit in the team's settings (Orchestrator access)", g.MaxLive)
	}
	return "lifecycle_log_failed", "could not write the log"
}

// endAgentLaunch records how an agent's launch went and, when the switch is on, says it on the board.
func (h *SessionsHandler) endAgentLaunch(ctx context.Context, project string, id int64, started bool, actorTarget, sessionID string) {
	if id == 0 {
		return
	}
	status, note := "ok", ""
	if started && sessionID != "" {
		note = board.LaunchedSessionNotePrefix + sessionID // what the team's live cap counts wherever the agent was placed (#13903)
	}
	if !started {
		status, note = "failed", "the launch failed"
	}
	_ = h.bs.FinishLifecycle(ctx, id, status, note)
	if started {
		if g, err := h.bs.GetOrchGrant(ctx, project); err == nil && g.Enabled {
			h.sayLifecycle(ctx, project, actorTarget)
		}
	}
}

// launchTargetName is what the log calls a launched agent before it has a name of its own: the display name asked for, else its type.
func launchTargetName(display, agentType string) string {
	if strings.TrimSpace(display) != "" {
		return display
	}
	return agentType
}

// orchActorOf is the launching agent's name for the board line.
func (h *SessionsHandler) orchActorOf(r *http.Request) string {
	if owner, ok := VerifiedSession(r.Context()); ok {
		if sess, err := h.ss.GetLiveSession(r.Context(), owner.SessionID); err == nil && sess != nil {
			return h.orchActor(sess)
		}
		return orchName(owner.SessionName)
	}
	return ""
}

func launcherWords(name string) string {
	if name == "" {
		return "An agent"
	}
	return name
}

// orchGrantShown is a grant as the settings notice compares it: its settings, not who set it or when.
func orchGrantShown(g board.OrchGrant) map[string]any {
	return map[string]any{"orchestrator_grant.enabled": g.Enabled, "orchestrator_grant.auto_wake_on_assign": g.AutoWakeOnAssign, "orchestrator_grant.stop_enabled": g.StopEnabled, "orchestrator_grant.resources_enabled": g.ResourcesEnabled, "orchestrator_grant.automations_enabled": g.AutomationsEnabled, "orchestrator_grant.automations_max": g.AutomationsMax, "orchestrator_grant.automations_min_interval": g.AutomationsMinIntervalMin, "orchestrator_grant.automations_shell_needs_approval": g.AutomationsShellNeedsApproval, "orchestrator_grant.teams_enabled": g.TeamsEnabled, "orchestrator_grant.max_teams": g.MaxTeams, "orchestrator_grant.seat_session": g.SeatSession, "orchestrator_grant.max_per_hour": g.MaxPerHour, "orchestrator_grant.max_live": g.MaxLive, "orchestrator_grant.idle_minutes": g.IdleMin}
}

// launchedByOperator says a launch is the Operator's own (#13891): a person at the dashboard, the command line or an API key, or the Coral Hub owner. Never an agent's token or session, and never a Hub
// user who only holds the Launch tier: a team an agent makes does not start with a grant for its Orchestrator.
func launchedByOperator(r *http.Request) bool {
	if agentCaller(r) || callerActor(r).Kind == ActorToken {
		return false
	}
	if callerActor(r).IsOperator() {
		return true
	}
	return cloud.TunneledAuthentic(r) && hubOwnerRequest(r).Owner
}

// seedTeamGrant writes the grant a NEW team starts with, when the Operator launched it and the member just started is its Orchestrator: the switch on, that session the seat, five helpers (#13891). It is
// a single insert-if-absent, so a board that has any row keeps it; it is said on the board and in the log like a change the Operator makes.
func (h *SessionsHandler) seedTeamGrant(ctx context.Context, project, seatSession string) {
	if h.bs == nil {
		return
	}
	wrote, err := h.bs.SeedOrchGrant(ctx, project, seatSession)
	if err != nil {
		slog.Warn("the team's Orchestrator grant was not written", "board", project, "error", err)
		return
	}
	if !wrote {
		return
	}
	h.recordSeatIdentity(ctx, project, seatSession) // the Operator's own launch seeded it (task #28698)
	g, err := h.bs.GetOrchGrant(ctx, project)
	if err != nil {
		return
	}
	if id, err := h.bs.ReserveLifecycle(ctx, project, "grant", "Operator", h.orchGrantWords(ctx, g), nil); err == nil {
		_ = h.bs.FinishLifecycle(ctx, id, "ok", "")
	}
	h.sayLifecycle(ctx, project, fmt.Sprintf("this team's Orchestrator may start, wake, stop and put to sleep agents here, up to %d at a time besides itself. The Operator can change or turn it off in the team's settings (Orchestrator access).", g.MaxLive))
}

// accountingBoard is the board an agent's launch is logged and held to the caps of (#13903): the team the calling session is seated on when that team's grant is on, wherever the agent is placed (another
// board, none, another computer's), else the board the launch names on this computer, else "" (nothing is logged). The Operator and a caller with no session are never asked.
func (h *SessionsHandler) accountingBoard(r *http.Request, named, server string) string {
	if team := h.callersBoardWithGrant(r); team != "" {
		return team
	}
	if named != "" && (server == "" || server == "local") {
		return named
	}
	return ""
}

// automationsLimitsChanged says whether a guardrail of the automations switch changed.
func automationsLimitsChanged(a, b board.OrchGrant) bool {
	return a.AutomationsMax != b.AutomationsMax || a.AutomationsMinIntervalMin != b.AutomationsMinIntervalMin || a.AutomationsShellNeedsApproval != b.AutomationsShellNeedsApproval
}

// limitWords is a limit in a log line: its number and unit, or "no limit" for 0.
func limitWords(n int, unit string) string {
	if n == 0 {
		return "no limit"
	}
	return strconv.Itoa(n) + unit
}

func onOff(b bool) string {
	if b {
		return "on"
	}
	return "off"
}
