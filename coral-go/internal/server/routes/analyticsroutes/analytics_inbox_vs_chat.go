package analyticsroutes

import (
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
)

// GET /api/analytics/inbox-vs-chat?days=&team= (#12158, the Operator's Analytics tab): how much of what the Operator did they did in the Inbox and how much in a chat or terminal. COUNTS ONLY: day buckets, kinds,
// team ids and numbers, no text, no length and no id (board.InboxVsChat says what each number is). The Operator's alone and read only, on this computer: not in the agent census, history search or the feed.
// `days` defaults to 28 and is cut to 90 (the touches are kept 90 days); `team` is a board id.

// InboxVsChatHandler serves the read.
type InboxVsChatHandler struct {
	bs  *board.Store
	ss  *store.SessionStore // the Operator's comment counts (their own database)
	now func() time.Time
}

// NewInboxVsChatHandler creates the handler.
func NewInboxVsChatHandler(bs *board.Store, ss *store.SessionStore) *InboxVsChatHandler {
	return &InboxVsChatHandler{bs: bs, ss: ss}
}

func (h *InboxVsChatHandler) clock() time.Time {
	if h.now != nil {
		return h.now().UTC()
	}
	return time.Now().UTC()
}

// Read answers the read.
func (h *InboxVsChatHandler) Read(w http.ResponseWriter, r *http.Request) { // through Coral Hub the owner's alone (operatorOnlyRead; coral-hub #261001): numbers only, no text
	if !routekit.OperatorOnlyRead(w, r) {
		return
	}
	q := r.URL.Query()
	team := q.Get("team")
	if team != "" && !routekit.CommentBoardRe.MatchString(team) {
		routekit.ErrBadRequest(w, "invalid team")
		return
	}
	days := 28
	if v := q.Get("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			routekit.ErrBadRequest(w, "days is a positive number")
			return
		}
		days = n
	}
	if days > board.MaxActivityDays {
		days = board.MaxActivityDays
	}
	now := h.clock()
	until := now.Truncate(24 * time.Hour).Add(24 * time.Hour) // the end of today, UTC: today's day bucket is whole
	since := until.Add(-time.Duration(days) * 24 * time.Hour)
	win, err := parseAnalyticsWindow(q, now) // the Analytics page's Custom range (task #24395): from and to replace days
	if err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	lastDay := ""
	if win.Custom {
		// The counts are UTC days: the range's days are the UTC days its bounds touch, and the reply names the last, so the page's list of days ends there and not today.
		first, last := win.From.UTC().Truncate(24*time.Hour), win.To.Add(-time.Second).UTC().Truncate(24*time.Hour)
		since, until, days, lastDay = win.From, win.To, int(last.Sub(first)/(24*time.Hour))+1, last.Format("2006-01-02")
	}
	res, err := h.bs.InboxVsChatCounts(r.Context(), team, since.Format(time.RFC3339), until.Format(time.RFC3339))
	if err != nil {
		slog.Error("inbox vs chat read failed", "error", err) // the detail is the log's: a reply never carries a store's error text
		routekit.ErrInternalServer(w, "the read failed")
		return
	}
	if h.ss != nil { // a part that cannot be read is left out: the comments are one kind among the Inbox's
		if cs, err := h.ss.OwnerCommentCounts(r.Context(), since.Format(time.RFC3339), until.Format(time.RFC3339), team); err != nil {
			slog.Error("inbox vs chat comment counts failed", "error", err)
		} else {
			for _, c := range cs {
				res.AddComments(c.Day, c.Board, c.N)
			}
			sort.Slice(res.Teams, func(i, j int) bool {
				a, b := res.Teams[i], res.Teams[j]
				if a.Inbox+a.Chat != b.Inbox+b.Chat {
					return a.Inbox+a.Chat > b.Inbox+b.Chat
				}
				return a.Team < b.Team
			})
		}
	}
	reply := map[string]any{"days_asked": days, "generated_at": now.Format(time.RFC3339), "counts": res}
	if lastDay != "" {
		reply["last_day"] = lastDay // a Custom range's last UTC day: its days end there (task #24395)
	}
	routekit.WriteJSON(w, http.StatusOK, reply)
}

// Register mounts the Inbox-versus-chat read.
func (h *InboxVsChatHandler) Register(r chi.Router) {
	r.Get("/api/analytics/inbox-vs-chat", h.Read) // the Operator's Inbox-versus-chat counts (#12158): counts only, theirs alone, this computer only
}
