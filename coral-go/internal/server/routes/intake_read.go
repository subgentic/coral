package routes

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
)

// The read side of Automations > Asks (task #24794, goal #382): GET /api/intakes lists the asks, GET /api/intakes/{id} is one ask's page, and POST /api/intakes/{id}/callback/retry is its "Send again".
// The asks are this computer's own: none is offered through Coral Hub. No reply carries the callback's secret, its query or a folder path; every text is data the page draws as text.

const askListMax = 300

// AskRow is a row of the list with the team's name.
type AskRow struct {
	board.AskSummary
	Team string `json:"team,omitempty"`
}

func (h *IntakeHandler) refuseRead(w http.ResponseWriter, r *http.Request) bool {
	if cloud.Tunneled(r) {
		intakeRefuse(w, http.StatusForbidden, "not_offered_through_hub", "asks are not offered through Coral Hub")
		return true
	}
	if h.bs == nil || h.sess == nil {
		intakeRefuse(w, http.StatusServiceUnavailable, "unavailable", "the message board is not running")
		return true
	}
	return false
}

// List answers GET /api/intakes: {asks: [...], running: n}, newest first. With ?board=<team>&goal=<n> it is the one ask that started that goal (none, or one row): the goal page's "From the ask" line.
func (h *IntakeHandler) List(w http.ResponseWriter, r *http.Request) {
	if h.refuseRead(w, r) {
		return
	}
	if q := r.URL.Query(); q.Get("board") != "" || q.Get("goal") != "" {
		goal, err := strconv.ParseInt(q.Get("goal"), 10, 64)
		if err != nil || goal <= 0 || q.Get("board") == "" {
			intakeRefuse(w, http.StatusBadRequest, "invalid_query", "board and goal go together: ?board=<team>&goal=<number>")
			return
		}
		board := q.Get("board")
		if id, _, rerr := h.bs.ResolveBoard(r.Context(), board); rerr == nil {
			board = id // the goal page names its team (feature-eng-812), the asks keep the board id: either is read; an unknown or ambiguous name finds no ask
		}
		a, err := h.bs.AskForGoal(r.Context(), board, goal)
		if err != nil {
			intakeRefuse(w, http.StatusInternalServerError, "store_failed", "the asks could not be read")
			return
		}
		out := []AskRow{}
		if a != nil {
			out = append(out, AskRow{AskSummary: *a, Team: h.teamName(a.BoardID)})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "asks": out})
		return
	}
	name, file := r.URL.Query().Get("playbook"), r.URL.Query().Get("file")
	if len(name) > 40 || len(file) > 512 || (name == "") != (file == "") {
		intakeRefuse(w, 400, "invalid_query", "playbook and file go together")
		return
	}
	var rows []board.AskSummary
	var err error
	if name != "" {
		rows, err = h.bs.AskSummariesForPlaybook(r.Context(), name, file, askListMax)
	} else {
		rows, err = h.bs.AskSummaries(r.Context(), askListMax)
	}
	if err != nil {
		intakeRefuse(w, http.StatusInternalServerError, "store_failed", "the asks could not be read")
		return
	}
	out, running := make([]AskRow, 0, len(rows)), 0
	for _, a := range rows {
		if a.Status == board.AskRunning {
			running++
		}
		out = append(out, AskRow{AskSummary: a, Team: h.teamName(a.BoardID)})
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "asks": out, "running": running})
}

func (h *IntakeHandler) teamName(boardID string) string {
	if boardID == "" {
		return ""
	}
	return h.sess.boardLabel(boardID)
}

// Get answers GET /api/intakes/{id}: the ask, its team, its goal's tasks with their evidence, the rule warnings and the close-out.
func (h *IntakeHandler) Get(w http.ResponseWriter, r *http.Request) {
	if h.refuseRead(w, r) {
		return
	}
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	ctx := r.Context()
	d, err := h.bs.AskDetailOf(ctx, id)
	if err != nil {
		intakeRefuse(w, http.StatusInternalServerError, "store_failed", "the ask could not be read")
		return
	}
	if d == nil {
		intakeRefuse(w, http.StatusNotFound, "not_found", "no such ask")
		return
	}
	resp := map[string]any{"ok": true, "ask": d, "team": h.teamName(d.BoardID)}
	if d.BoardID != "" {
		if subs, err := h.bs.ListSubscribers(ctx, d.BoardID); err == nil {
			resp["team_members"] = len(subs)
		}
	}
	// The playbook as it is now: "changed" when its file was edited since the ask came (the ask keeps the version it started with), "gone" when no playbook has that name any more.
	if d.Playbook != "" {
		now := "gone"
		pbs, _ := h.loadPlaybooks(ctx)
		for _, pb := range pbs {
			if pb.Name == d.Playbook {
				now = "same"
				resp["team_template"] = pb.Team.Template // what the team was made from ("coding-team" is the one slice 1 starts)
				if pb.Hash != d.PlaybookHash {
					now = "changed"
				}
				break
			}
		}
		resp["playbook_now"] = now
	}
	writeJSON(w, http.StatusOK, resp)
}

// RetryCallback answers POST /api/intakes/{id}/callback/retry: the Operator's "Send again" for a callback that failed. Only the Operator, at this computer; a second press changes nothing.
func (h *IntakeHandler) RetryCallback(w http.ResponseWriter, r *http.Request) {
	if h.refuseRead(w, r) {
		return
	}
	if refuseNonOperator(w, r, "send an ask's callback again") {
		return
	}
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	ctx := r.Context()
	in, err := h.bs.GetIntake(ctx, id)
	if err != nil {
		intakeRefuse(w, http.StatusInternalServerError, "store_failed", "the ask could not be read")
		return
	}
	if in == nil || in.State == board.IntakeStarting {
		intakeRefuse(w, http.StatusNotFound, "not_found", "no such ask")
		return
	}
	if in.CallbackURL == "" {
		intakeRefuse(w, http.StatusConflict, "no_callback", "this ask named no callback")
		return
	}
	changed, err := h.bs.RetryIntakeCallback(ctx, id)
	if err != nil {
		intakeRefuse(w, http.StatusInternalServerError, "store_failed", "the callback could not be queued")
		return
	}
	state := in.CallbackState
	if changed {
		state = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "queued": changed, "callback_state": state})
}
