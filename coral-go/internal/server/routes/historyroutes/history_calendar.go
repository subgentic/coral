package historyroutes

import (
	"net/http"
	"net/url"

	"github.com/subgentic/coral/internal/calday"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
)

// calendarWindow reads the calendar filter's own parameters (task #25812): from, to and tz for a list cut to days, or calendar and tz for a
// month's per-day counts. A bad value is answered here (400) and ok is false. The two are not mixed: a month asks for the counts of every day.
func calendarWindow(w http.ResponseWriter, q url.Values) (month *calday.Month, window *calday.Window, ok bool) {
	month, window, err := calday.Parse(q)
	if err != nil {
		routekit.WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
		return nil, nil, false
	}
	return month, window, true
}

// boardRowsInWindow keeps the group chats whose last message (the time the row shows) is in the window.
func boardRowsInWindow(rows []map[string]any, win calday.Window) []map[string]any {
	out := rows[:0:0]
	for _, row := range rows {
		s, _ := row["last_timestamp"].(string)
		if t, ok := calday.ParseStamp(s); ok && win.Contains(t) {
			out = append(out, row)
		}
	}
	return out
}

// listChatDays answers GET /api/sessions/history?calendar=YYYY-MM[&tz=]: {"calendar", "tz", "days": {"2026-12-08": 7}}, only the days with chats, under
// the filters of the list (search, tags, type, archived...), the day being the one the row shows (when the chat last spoke). The agent chats are
// one GROUP BY; the group chats of the board are counted from the same rows the list reads.
func (h *HistoryHandler) listChatDays(w http.ResponseWriter, r *http.Request, params store.SessionListParams, chatType string, month *calday.Month) {
	params.After, params.Before = month.AfterStamp(), month.BeforeStamp()
	days := map[string]int{}
	if chatType == "all" || chatType == "agent" {
		expr, args := month.SQLDay("si.last_timestamp")
		got, err := h.ss.SessionDayCounts(r.Context(), params, expr, args)
		if err != nil {
			if params.Search != "" {
				routekit.WriteError(w, http.StatusBadRequest, "search_failed", "Search failed: try other words")
				return
			}
			routekit.ErrInternalServer(w, err.Error())
			return
		}
		for d, n := range got {
			days[d] += n
		}
	}
	if (chatType == "all" || chatType == "group") && h.bs != nil {
		rows := h.boardHistoryRows(r, r.URL.Query().Get("q"), "", "")
		rows, err := h.filterBoardChatRows(r, rows, params, chatType)
		if err != nil {
			routekit.ErrInternalServer(w, "could not read chat flags")
			return
		}
		for _, row := range rows {
			s, _ := row["last_timestamp"].(string)
			month.CountDay(days, s)
		}
	}
	tz := r.URL.Query().Get("tz")
	if tz == "" {
		tz = "UTC"
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"calendar": month.Name, "tz": tz, "days": days})
}
