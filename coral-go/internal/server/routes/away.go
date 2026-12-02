package routes

import (
	"net/http"
	"time"
)

// maxAway is how far back "while you were away" looks: a person who has been gone for longer than a day gets the day.
const maxAway = 24 * time.Hour

// Away returns exact completion counts and up to 20 finished tasks and goals combined, including titles.
// The person can read them locally or through their owned Hub computer.
func (h *BoardHandler) Away(w http.ResponseWriter, r *http.Request) {
	if !operatorOnlyRead(w, r) {
		return
	}
	now := time.Now()
	since, err := time.Parse(time.RFC3339Nano, r.URL.Query().Get("since"))
	if err != nil || since.After(now) {
		errBadRequest(w, "since is a time in the past, like 2026-11-15T10:00:00Z")
		return
	}
	if now.Sub(since) > maxAway {
		since = now.Add(-maxAway)
	}
	a, err := h.bs.AwayCounts(r.Context(), since)
	if err != nil {
		errInternalServer(w, "could not read what happened")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"since": since.UTC().Format(time.RFC3339), "tasks_done": a.TasksDone, "goals_done": a.GoalsDone, "tasks": a.Tasks, "goals": a.Goals})
}
