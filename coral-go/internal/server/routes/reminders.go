package routes

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
)

// Reminders for any agent (#19162, goal #249): Chief's checks (chief_checks.go) opened to every agent. A reminder is a check row with an origin (who set it) that is delivered to one agent, once or on a schedule, and stays open until
// the agent (or the person) resolves it. Chief's own checks are not reminders: their origin is "chief" and only the person at this computer sees or changes them.
//
// Who may set one: the person at this computer, for any live member of a team on it; an agent, for itself; the team's Orchestrator, for a member of its own team and only while the Orchestrator access grant is on. Never
// across teams, and never through the Hub (chiefLocal).

const (
	maxAgentReminders        = 20  // active reminders one agent may have set for itself
	maxOrchestratorReminders = 50  // active reminders an Orchestrator may have set on one team
	minSelfReminderMinutes   = 15  // an agent's own recurring reminder runs no faster than this
	maxReminderHorizonDays   = 364 // a one-time reminder is at most this far ahead: its yearly cron line (minute, day, month) then first matches on its own date, never earlier (365 and 366 days ahead match this year first, #19264)
)

func (h *ChiefChecksHandler) registerReminders(r chi.Router) {
	r.Get("/api/reminders", h.remindersList)
	r.Post("/api/reminders", h.remindersAdd)
	r.Get("/api/reminders/{reminderID}", h.remindersGet)
	r.Patch("/api/reminders/{reminderID}", h.remindersEdit)
	r.Delete("/api/reminders/{reminderID}", h.remindersCancel)
	r.Post("/api/reminders/{reminderID}/done", h.remindersDone)
	r.Get("/api/reminders/agents", h.reminderAgents)
	r.Post("/api/reminders/agents/{sessionID}/switch", h.reminderAgentSwitch)
}

// reminderCaller is who is asking: the person, or an agent's verified session.
type reminderCaller struct {
	person    bool
	sessionID string
	board     string // the agent's own board
	title     string // the agent's own name on it
}

func (h *ChiefChecksHandler) reminderCaller(w http.ResponseWriter, r *http.Request) (reminderCaller, bool) {
	if !chiefLocal(w, r) {
		return reminderCaller{}, false
	}
	owner, agent := VerifiedSession(r.Context())
	if !agent {
		if !humanInputCaller(r) {
			commentRefuse(w, 403, "forbidden", "only the person at this computer or an agent in its own session can use reminders")
			return reminderCaller{}, false
		}
		return reminderCaller{person: true}, true
	}
	ls, err := h.sessions.ss.GetLiveSession(r.Context(), owner.SessionID)
	if err != nil || ls == nil || ls.IsArchived != 0 || ls.AgentType == "terminal" {
		commentRefuse(w, 403, "not_an_agent", "reminders are for a live agent")
		return reminderCaller{}, false
	}
	c := reminderCaller{sessionID: owner.SessionID}
	if ls.BoardName != nil {
		c.board = *ls.BoardName // empty: an agent on no team (#19531) may set its own, and nothing else
	}
	if _, sub, err := h.targetOrSolo(r.Context(), c.board, c.sessionID); err == nil {
		c.title = clitext.Clean(sub.JobTitle)
	}
	return c, true
}

// isSeat is whether the caller is the Orchestrator seat of the board while the Orchestrator access grant is on: the one case where an agent may set or manage a reminder for another member.
func (h *ChiefChecksHandler) isSeat(ctx context.Context, c reminderCaller, boardName string) bool {
	if c.person || boardName == "" || c.board != boardName {
		return false
	}
	g, err := h.sessions.bs.GetOrchGrant(ctx, boardName)
	return err == nil && g.Enabled && g.SeatSession == c.sessionID
}

// mayManage is whether the caller may see, resolve or cancel this reminder: the person (any), the agent it is for, or the team's seat.
func (h *ChiefChecksHandler) mayManage(ctx context.Context, c reminderCaller, ch *store.ChiefCheck) bool {
	if !ch.IsReminder() {
		return c.person // Chief's own checks are the person's alone
	}
	return c.person || c.sessionID == ch.TargetSession || h.isSeat(ctx, c, ch.TargetBoard)
}

// mayCancel is who may remove a reminder: the person, the team's seat, or the agent that set it for itself (origin agent). An agent may mark done any reminder for it, but cancels only its own (#19245).
func (h *ChiefChecksHandler) mayCancel(ctx context.Context, c reminderCaller, ch *store.ChiefCheck) bool {
	if c.person || h.isSeat(ctx, c, ch.TargetBoard) {
		return true
	}
	return ch.Origin == "agent" && c.sessionID == ch.TargetSession
}

type reminderBody struct {
	Text         string `json:"text"`
	Name         string `json:"name"`
	Kind         string `json:"kind"`          // once, every, daily, weekdays, weekly or cron
	At           string `json:"at"`            // once: YYYY-MM-DDTHH:mm in timezone; daily and weekdays: HH:mm; weekly: "Mon 09:00", the day and the time; cron: a five-field line like "0 9 * * 1-5" (never more often than every 5 minutes), in timezone
	EveryMinutes int    `json:"every_minutes"` // every: 5, 15, 30 or 60
	Timezone     string `json:"timezone"`      // an IANA zone name
	To           string `json:"to"`            // a member's name; empty: the caller (an agent)
	Board        string `json:"board"`         // the target's team; empty: the caller's own
	SessionID    string `json:"session_id"`    // the person's reminder for a live agent on no team (#19531): instead of board and to
	NoWake       bool   `json:"no_wake"`       // do not wake the agent if it is asleep
}

// reminderView is a reminder as the API says it: the check and where its latest trigger stands.
type reminderView struct {
	store.ChiefCheck
	TargetName string  `json:"target_name"`
	State      string  `json:"state"` // "open" (delivered or waiting to be, not yet resolved), "done", "none" (no trigger yet) or "off" (a one-time reminder that has fired and was resolved, or a cancelled one)
	TriggerID  int64   `json:"trigger_id,omitempty"`
	Delivery   string  `json:"delivery,omitempty"`
	NextAt     *string `json:"next_at"` // when it is next due (UTC, RFC 3339); null when it is off, cancelled, paused or has already fired
}

// nextDue is when the reminder next comes due, nil when nothing is coming: a cancelled, switched-off, paused or fired reminder has no next time.
func nextDue(ch store.ChiefCheck, state string, now time.Time) *string {
	if ch.Deleted || !ch.Enabled || ch.Paused || state == "off" || state == "done" {
		return nil
	}
	cron, err := store.ChiefCron(ch)
	if err != nil {
		return nil
	}
	var next time.Time
	if ch.ScheduleKind == "once" {
		loc, lerr := time.LoadLocation(ch.Timezone)
		if lerr != nil {
			return nil
		}
		at, perr := time.ParseInLocation("2006-01-02T15:04", ch.At, loc)
		if perr != nil {
			return nil
		}
		next = at.UTC()
	} else if next, err = background.NextFireTime(cron, ch.Timezone, now); err != nil {
		return nil
	}
	out := next.UTC().Format(time.RFC3339)
	return &out
}

func (h *ChiefChecksHandler) viewOf(ctx context.Context, ch store.ChiefCheck) reminderView {
	v := reminderView{ChiefCheck: ch, State: "none"}
	if _, sub, err := h.targetOrSolo(ctx, ch.TargetBoard, ch.TargetSession); err == nil {
		v.TargetName = clitext.Clean(sub.JobTitle)
	}
	if ts, err := h.sched.ChiefTriggers(ctx, ch.ID, 0, ""); err == nil && len(ts) > 0 {
		v.State, v.TriggerID, v.Delivery = ts[0].State, ts[0].ID, ts[0].Delivery
		if v.State == "routed" || v.State == "waiting_on_operator" {
			v.State = "open"
		}
	}
	v.NextAt = nextDue(ch, v.State, time.Now())
	return v
}

func (h *ChiefChecksHandler) remindersList(w http.ResponseWriter, r *http.Request) {
	c, ok := h.reminderCaller(w, r)
	if !ok {
		return
	}
	checks, err := h.sched.ChiefChecks(r.Context())
	if err != nil {
		errInternalServer(w, "could not read the reminders")
		return
	}
	team := r.URL.Query().Get("team") == "1"
	out := []reminderView{}
	for i := range checks {
		ch := checks[i]
		if !ch.IsReminder() || !h.mayManage(r.Context(), c, &ch) {
			continue
		}
		if !c.person && !team && ch.TargetSession != c.sessionID {
			continue // an agent's list is its own unless it asks for its team's (a seat only)
		}
		out = append(out, h.viewOf(r.Context(), ch))
	}
	writeJSON(w, 200, map[string]any{"reminders": out})
}

func (h *ChiefChecksHandler) remindersGet(w http.ResponseWriter, r *http.Request) {
	c, ok := h.reminderCaller(w, r)
	if !ok {
		return
	}
	id, ok := chiefID(w, r, "reminderID")
	if !ok {
		return
	}
	ch, err := h.sched.ChiefCheck(r.Context(), id)
	if err != nil || ch.Deleted || !ch.IsReminder() || !h.mayManage(r.Context(), c, ch) {
		errNotFound(w, "reminder not found") // one answer for a missing one and one that is not the caller's
		return
	}
	writeJSON(w, 200, h.viewOf(r.Context(), *ch))
}

// targetOf resolves who the reminder is for and the origin it carries; a refusal is written and ok is false.
func (h *ChiefChecksHandler) targetOf(w http.ResponseWriter, r *http.Request, c reminderCaller, b reminderBody) (boardName, sessionID, origin, by string, ok bool) {
	ctx := r.Context()
	if sid := strings.TrimSpace(b.SessionID); sid != "" || (!c.person && c.board == "") {
		return h.soloTargetOf(w, r, c, b)
	}
	if c.person {
		boardName = strings.TrimSpace(b.Board)
		if boardName == "" || strings.TrimSpace(b.To) == "" {
			errBadRequest(w, "name the team (board) and the member (to) the reminder is for")
			return
		}
		origin, by = "operator", "the Operator"
	} else {
		boardName = c.board
		if b.Board != "" && b.Board != c.board {
			commentRefuse(w, 403, "other_team", "a reminder can only be set on your own team")
			return
		}
		origin, by = "agent", c.title
	}
	to := strings.TrimSpace(b.To)
	if to == "" { // an agent's own
		sessionID = c.sessionID
		if sessionID == "" {
			errBadRequest(w, "name the member (to) the reminder is for")
			return
		}
	} else {
		subs, err := h.sessions.bs.ListSubscribers(ctx, boardName)
		if err != nil {
			errInternalServer(w, "could not read the team")
			return
		}
		for _, s := range subs {
			if s.IsActive != 0 && (strings.EqualFold(s.SubscriberID, to) || strings.EqualFold(strings.TrimSpace(s.JobTitle), to)) {
				sessionID = naming.SessionIDFromName(s.SessionName)
				break
			}
		}
		if sessionID == "" {
			commentRefuse(w, 400, "invalid_target", "choose a live member of that team; the reminder was not saved")
			return
		}
		if !c.person && sessionID != c.sessionID {
			if !h.isSeat(ctx, c, boardName) {
				commentRefuse(w, 403, "not_the_orchestrator", "an agent can set a reminder for itself; only the team's Orchestrator, while the Orchestrator access setting is on, can set one for another member")
				return
			}
			origin = "orchestrator"
		}
	}
	if _, _, err := h.target(ctx, boardName, sessionID); err != nil {
		commentRefuse(w, 400, "invalid_target", "choose a live member of that team; the reminder was not saved")
		return
	}
	by = strings.TrimSpace(clitext.Clean(by)) // a name is cleaned once, at write, so no row carries control characters (#19245)
	if by == "" {
		by = "an agent"
	}
	ok = true
	return
}

func (h *ChiefChecksHandler) remindersAdd(w http.ResponseWriter, r *http.Request) {
	c, ok := h.reminderCaller(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 14<<10)
	var b reminderBody
	if err := decodeJSONStrict(r, &b); err != nil {
		errBadRequest(w, "send the reminder as JSON: text, kind, at or every_minutes, timezone, to")
		return
	}
	b.Text = strings.TrimSpace(clitext.Clean(b.Text))
	if b.Text == "" {
		errBadRequest(w, "text is required")
		return
	}
	if hasSignInLink(b.Text + "\n" + b.Name) {
		writeError(w, 400, "sign_in_link", signInLinkRefusal)
		return
	}
	safe, ok := redactChiefText(b.Text + "\n" + b.Name)
	if !ok {
		commentRefuse(w, 503, "secret_check_unavailable", "the text could not be checked; nothing was saved")
		return
	}
	if safe != b.Text+"\n"+b.Name {
		commentRefuse(w, 400, "secret_not_saved", "remove the secret from the reminder; it was not saved")
		return
	}
	boardName, sessionID, origin, by, ok := h.targetOf(w, r, c, b)
	if !ok {
		return
	}
	name := strings.TrimSpace(clitext.Clean(b.Name))
	if name == "" {
		name = strings.Join(strings.Fields(b.Text), " ")
		if utf8.RuneCountInString(name) > 60 {
			name = string([]rune(name)[:60])
		}
	}
	check := store.ChiefCheck{Name: name, Instruction: b.Text, TargetBoard: boardName, TargetSession: sessionID, NotifyMode: "every_time",
		WakeIfAsleep: !b.NoWake, Enabled: true, Timezone: strings.TrimSpace(b.Timezone), Origin: origin, CreatedBy: by}
	if !h.applyReminderSchedule(w, &check, b.Kind, b.At, b.EveryMinutes, origin) {
		return
	}
	h.mu.Lock() // the limit check and the save are one step, so two requests at once cannot both pass the cap (#19245)
	defer h.mu.Unlock()
	if msg := h.overLimit(r.Context(), origin, boardName, sessionID); msg != "" {
		commentRefuse(w, 409, "too_many_reminders", msg)
		return
	}
	saved, err := h.sched.SaveChiefCheck(r.Context(), check)
	if err != nil {
		chiefError(w, err)
		return
	}
	writeJSON(w, 201, h.viewOf(r.Context(), *saved))
}

// applyReminderSchedule sets the schedule a reminder asks for on check and checks it the same way for a new reminder and an edited one: a refusal is written and ok is false.
func (h *ChiefChecksHandler) applyReminderSchedule(w http.ResponseWriter, check *store.ChiefCheck, kind, at string, everyMinutes int, origin string) bool {
	now := h.now()
	check.ScheduleKind, check.At, check.EveryMinutes = "", "", 0
	switch kind {
	case "once":
		check.ScheduleKind, check.At = "once", at
	case "every":
		check.ScheduleKind, check.EveryMinutes = "interval", everyMinutes
	case "daily", "weekdays", "weekly", "cron":
		check.ScheduleKind, check.At = kind, at
	default:
		errBadRequest(w, "kind must be once, every, daily, weekdays, weekly or cron")
		return false
	}
	line, err := store.ChiefCron(*check)
	if err != nil {
		errBadRequest(w, err.Error())
		return false
	}
	if check.ScheduleKind == "cron" {
		check.At = line // kept as the scheduler has it: one space between the fields
	}
	if check.ScheduleKind == "once" {
		loc, _ := time.LoadLocation(check.Timezone)
		when, _ := time.ParseInLocation("2006-01-02T15:04", check.At, loc)
		if when.Before(now.Truncate(time.Minute)) {
			errBadRequest(w, "that time has passed")
			return false
		}
		if when.After(now.AddDate(0, 0, maxReminderHorizonDays)) {
			errBadRequest(w, "a reminder can be at most 364 days ahead")
			return false
		}
	}
	if origin != "operator" && check.ScheduleKind == "interval" && check.EveryMinutes < minSelfReminderMinutes {
		errBadRequest(w, "an agent's reminder can repeat at most every 15 minutes")
		return false
	}
	if origin != "operator" && check.ScheduleKind == "cron" && store.CronLeastGap(line) < minSelfReminderMinutes*time.Minute {
		errBadRequest(w, "an agent's reminder can repeat at most every 15 minutes")
		return false
	}
	return true
}

// overLimit says why one more reminder is refused ("" when it is not): an agent's own are capped, and so are an Orchestrator's on one team.
func (h *ChiefChecksHandler) overLimit(ctx context.Context, origin, boardName, sessionID string) string {
	checks, err := h.sched.ChiefChecks(ctx)
	if err != nil {
		return ""
	}
	own, team := 0, 0
	for _, ch := range checks {
		if !ch.Enabled || ch.Origin != origin {
			continue
		}
		if origin == "agent" && ch.TargetSession == sessionID {
			own++
		}
		if origin == "orchestrator" && ch.TargetBoard == boardName {
			team++
		}
	}
	if origin == "agent" && own >= maxAgentReminders {
		return "you already have 20 active reminders; cancel one first"
	}
	if origin == "orchestrator" && team >= maxOrchestratorReminders {
		return "this team already has 50 active reminders set by its Orchestrator; cancel one first"
	}
	return ""
}

// reminderEdit is what PATCH /api/reminders/{id} changes: only the fields sent. A new time is sent whole (kind with its at or every_minutes), and the target is not editable: cancel and set a new one for someone else.
type reminderEdit struct {
	Text         *string `json:"text"`
	Name         *string `json:"name"`
	Kind         string  `json:"kind"`
	At           string  `json:"at"`
	EveryMinutes int     `json:"every_minutes"`
	Timezone     *string `json:"timezone"`
	NoWake       *bool   `json:"no_wake"`
}

// remindersEdit changes a reminder's text, name, schedule or wake setting in place: its id and history stay, and it is checked as a new one is. Who may edit is who may cancel it.
func (h *ChiefChecksHandler) remindersEdit(w http.ResponseWriter, r *http.Request) {
	c, ok := h.reminderCaller(w, r)
	if !ok {
		return
	}
	id, ok := chiefID(w, r, "reminderID")
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 14<<10)
	var b reminderEdit
	if err := decodeJSONStrict(r, &b); err != nil {
		errBadRequest(w, "send the changes as JSON: text, name, kind with at or every_minutes, timezone, no_wake")
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	cur, err := h.sched.ChiefCheck(r.Context(), id)
	if err != nil || cur.Deleted || !cur.IsReminder() || !h.mayManage(r.Context(), c, cur) {
		errNotFound(w, "reminder not found")
		return
	}
	if !h.mayCancel(r.Context(), c, cur) {
		commentRefuse(w, 403, "not_yours_to_edit", "this reminder was set by the Operator or the team's Orchestrator: they edit it")
		return
	}
	check := *cur
	if b.Text != nil {
		check.Instruction = strings.TrimSpace(clitext.Clean(*b.Text))
		if check.Instruction == "" {
			errBadRequest(w, "text is required")
			return
		}
	}
	if b.Name != nil {
		check.Name = strings.TrimSpace(clitext.Clean(*b.Name))
	}
	if b.Text != nil || b.Name != nil {
		if check.Name == "" || (b.Text != nil && b.Name == nil) { // the name follows the text unless it was named
			check.Name = strings.Join(strings.Fields(check.Instruction), " ")
			if utf8.RuneCountInString(check.Name) > 60 {
				check.Name = string([]rune(check.Name)[:60])
			}
		}
		if hasSignInLink(check.Instruction + "\n" + check.Name) {
			writeError(w, 400, "sign_in_link", signInLinkRefusal)
			return
		}
		safe, ok := redactChiefText(check.Instruction + "\n" + check.Name)
		if !ok {
			commentRefuse(w, 503, "secret_check_unavailable", "the text could not be checked; nothing was saved")
			return
		}
		if safe != check.Instruction+"\n"+check.Name {
			commentRefuse(w, 400, "secret_not_saved", "remove the secret from the reminder; it was not saved")
			return
		}
	}
	if b.NoWake != nil {
		check.WakeIfAsleep = !*b.NoWake
	}
	if b.Timezone != nil {
		check.Timezone = strings.TrimSpace(*b.Timezone)
	}
	if b.Kind != "" {
		if !h.applyReminderSchedule(w, &check, b.Kind, b.At, b.EveryMinutes, cur.Origin) {
			return
		}
	} else if b.At != "" || b.EveryMinutes != 0 || b.Timezone != nil {
		errBadRequest(w, "send the new time with its kind: once, every, daily, weekdays, weekly or cron")
		return
	}
	if !cur.Enabled {
		commentRefuse(w, 409, "reminder_finished", "this reminder has already fired or is switched off; set a new one")
		return
	}
	saved, err := h.sched.SaveChiefCheck(r.Context(), check)
	if err != nil {
		chiefError(w, err)
		return
	}
	writeJSON(w, 200, h.viewOf(r.Context(), *saved))
}

func (h *ChiefChecksHandler) remindersCancel(w http.ResponseWriter, r *http.Request) {
	c, ok := h.reminderCaller(w, r)
	if !ok {
		return
	}
	id, ok := chiefID(w, r, "reminderID")
	if !ok {
		return
	}
	ch, err := h.sched.ChiefCheck(r.Context(), id)
	if err != nil || ch.Deleted || !ch.IsReminder() || !h.mayManage(r.Context(), c, ch) {
		errNotFound(w, "reminder not found")
		return
	}
	if !h.mayCancel(r.Context(), c, ch) {
		commentRefuse(w, 403, "not_yours_to_cancel", "this reminder was set by the Operator or the team's Orchestrator: mark it done with 'remind done', and they cancel it")
		return
	}
	if err := h.sched.DeleteChiefCheck(r.Context(), id, ch.Revision); err != nil {
		chiefError(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// remindersDone resolves a reminder's open trigger: the agent says it is done (or the person, or the team's seat, does). A reminder with nothing open is a plain answer, not an error.
func (h *ChiefChecksHandler) remindersDone(w http.ResponseWriter, r *http.Request) {
	c, ok := h.reminderCaller(w, r)
	if !ok {
		return
	}
	id, ok := chiefID(w, r, "reminderID")
	if !ok {
		return
	}
	ch, err := h.sched.ChiefCheck(r.Context(), id)
	if err != nil || ch.Deleted || !ch.IsReminder() || !h.mayManage(r.Context(), c, ch) {
		errNotFound(w, "reminder not found")
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	open, err := h.sched.ChiefTriggers(r.Context(), id, 0, "open")
	if err != nil {
		errInternalServer(w, "could not read the reminder")
		return
	}
	if len(open) == 0 {
		writeJSON(w, 200, map[string]any{"ok": true, "resolved": false, "note": "nothing is open for this reminder"})
		return
	}
	if err := h.sched.SetChiefTriggerResolution(r.Context(), open[0].ID, "done", h.now()); err != nil {
		chiefStateError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "resolved": true, "trigger_id": open[0].ID})
}

// reminderTextOwner is "whose text it is" for the notice's last line: the setter's possessive, and "your own" for a reminder the agent set for itself (reminderSetter says "you"; "you's" is not a word, #19428).
func reminderTextOwner(by string) string {
	if by == "you" {
		return "your own"
	}
	return by + "'s"
}

// reminderSetter is how a reminder's notice names who set it, for the agent that gets it: its own, the Operator's, or its Orchestrator's.
func reminderSetter(ch *store.ChiefCheck, names []string) string {
	switch ch.Origin {
	case "agent":
		return "you"
	case "task":
		return "a task's reminder time"
	case "orchestrator":
		who := board.DefuseMentions(strings.Join(strings.Fields(clitext.Clean(ch.CreatedBy)), " "), names)
		if who == "" {
			who = "the Orchestrator"
		}
		return "the team's Orchestrator (" + who + ")"
	default:
		return "the Operator"
	}
}

// soloTargetOf resolves a reminder for a live agent on no team (#19531): the person names it by session id (and no team or member); an agent on no team can only name itself. The same rules as a team's otherwise: the origin says who set it, and an agent never sets one for another.
func (h *ChiefChecksHandler) soloTargetOf(w http.ResponseWriter, r *http.Request, c reminderCaller, b reminderBody) (boardName, sessionID, origin, by string, ok bool) {
	ctx := r.Context()
	sid := strings.TrimSpace(b.SessionID)
	if strings.TrimSpace(b.Board) != "" || strings.TrimSpace(b.To) != "" {
		if c.person {
			errBadRequest(w, "name the agent by its session id alone, or by a team and a member, not both")
		} else {
			commentRefuse(w, 403, "not_on_a_team", "an agent on no team can set a reminder for itself only")
		}
		return
	}
	if c.person {
		origin, by = "operator", "the Operator"
	} else {
		if sid != "" {
			errBadRequest(w, "an agent sets a reminder for itself: leave session_id out")
			return
		}
		sid, origin, by = c.sessionID, "agent", c.title
	}
	if sid == "" {
		errBadRequest(w, "name the team (board) and the member (to) the reminder is for, or the agent's session_id if it is on no team")
		return
	}
	ls, _, err := h.soloTarget(ctx, sid)
	if err != nil {
		commentRefuse(w, 400, "invalid_target", "choose a live agent; the reminder was not saved")
		return
	}
	if ls.BoardName != nil && *ls.BoardName != "" {
		commentRefuse(w, 400, "on_a_team", "that agent is on a team: set its reminder with the team (board) and its name (to)")
		return
	}
	by = strings.TrimSpace(clitext.Clean(by))
	if by == "" {
		by = "an agent"
	}
	return "", sid, origin, by, true
}

// deliverSolo types a reminder into the terminal of an agent on no team (#19531), where a team's reminder is a board message: through the automated-input gate (not into a prompt, a person's draft or an exited agent's shell), with the same holds as a team's (reminders switched off, a sleeping agent without the wake consent) and the same text, minus the board.
func (h *ChiefChecksHandler) deliverSolo(ctx context.Context, t *store.ChiefTrigger, ls *store.LiveSession, sub *board.Subscriber, kind string, finish func(state, code string, msg int64) error) error {
	if cur, e := h.sched.ChiefCheck(ctx, t.CheckID); e == nil && cur.Paused {
		return finish("held", "reminders_off", 0)
	}
	if ls.IsSleeping != 0 {
		current, e := h.sched.ChiefCheck(ctx, t.CheckID)
		if !t.WakeIfAsleep || e != nil || !current.WakeIfAsleep {
			return finish("held", "wake_consent_required", 0)
		}
		release, ok := paceWake(ctx)
		if !ok {
			return finish("failed", "wake_failed_or_capped", 0)
		}
		err := h.sessions.wakeSession(ctx, ls, true)
		release()
		if err != nil {
			return finish("failed", "wake_failed_or_capped", 0)
		}
		fresh, _, err := h.soloTarget(ctx, t.TargetSession)
		if err != nil || fresh.IsSleeping != 0 {
			return finish("failed", "wake_failed", 0)
		}
		ls = fresh
	}
	cur, err := h.sched.ChiefCheck(ctx, t.CheckID)
	if err != nil || !cur.IsReminder() {
		return finish("failed", "not_a_reminder", 0)
	}
	text := clitext.Clean(t.Instruction)
	if red, ok := redactChiefText(text); !ok || red != text {
		return finish("failed", "instruction_secret_refused", 0)
	}
	if hasSignInLink(text) {
		return finish("failed", "sign_in_link_refused", 0)
	}
	text = board.DefuseMentions(sendDashes.ReplaceAllString(text, "- - -"), nil)
	by := reminderSetter(cur, nil)
	head := "Reminder"
	if kind == "reminder" {
		head = "Reminder (still open)"
	}
	msg := typedSoloReminder(head, cur.ID, by, text, reminderTextOwner(by))
	name := naming.SessionName(ls.AgentType, ls.SessionID)
	delivery, err := deliverAutomatedOutcome(ctx, h.sessions.terminal, name, ls.AgentType, ls.SessionID, msg, "reminder", nil)
	if err != nil {
		return finish("failed", "terminal_delivery_failed", 0)
	}
	if delivery == ptymanager.Skipped {
		return finish("held", "agent_busy", 0) // a prompt is open or a person is typing: nothing was typed, and the next poll asks again
	}
	return finish("delivered", "", 0)
}
