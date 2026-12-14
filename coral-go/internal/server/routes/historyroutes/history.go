package historyroutes

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/calday"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/server/routes/chatkit"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
)

// HistoryHandler handles session history / search endpoints.
type HistoryHandler struct {
	// indexKick asks the history indexer for a pass soon (set by SetIndexKick): the list is empty, and a new conversation may not be indexed yet (#6198).
	indexKick   func()
	ss          *store.SessionStore
	ts          *store.TaskStore
	gs          *store.GitStore
	bs          *board.Store
	cfg         *config.Config
	summarizeFn func(ctx context.Context, sessionID string) error
	indexReady  func() bool

	presenceOnce sync.Once
	presence     *savedPresence // the Saved list's kept answers (#5802)
}

// SetSummarizeFn sets the function used for synchronous summarization.
func (h *HistoryHandler) SetSummarizeFn(fn func(ctx context.Context, sessionID string) error) {
	h.summarizeFn = fn
}

func NewHistoryHandler(db *store.DB, cfg *config.Config, bs *board.Store) *HistoryHandler {
	return &HistoryHandler{
		ss:  store.NewSessionStore(db),
		ts:  store.NewTaskStore(db),
		gs:  store.NewGitStore(db),
		bs:  bs,
		cfg: cfg,
	}
}

// maxMergedWindow is the most agent chats one page of the merged All chats list reads (its page times its size).
const maxMergedWindow = 20000

// ListSessions returns paginated, filtered history sessions.
// GET /api/sessions/history
func (h *HistoryHandler) ListSessions(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	params, chatType := parseHistoryListQuery(q)
	page, pageSize := params.Page, params.PageSize
	month, window, ok := calendarWindow(w, q)
	if !ok {
		return
	}
	if month != nil { // calendar=YYYY-MM: how many chats each day of that month holds, under the list's own filters (task #25812)
		h.listChatDays(w, r, params, chatType, month)
		return
	}
	var win *calday.Window
	if window != nil {
		win = window
		params.After, params.Before = window.AfterStamp(), window.BeforeStamp()
	}

	// ── Agent sessions ──
	agentSessions := make([]map[string]any, 0)
	agentTotal := 0
	automatedHidden := 0
	if chatType == "all" || chatType == "agent" {
		agentParams := params
		// The merged list is cut into pages after board chats or untracked job runs are put among the agent chats by time, so the agent chats
		// must be read from the first to the end of the page asked for (#17557). Capped, a page deeper than that is not served.
		agentParams.Page, agentParams.PageSize = 1, min(page*pageSize, maxMergedWindow)
		result, err := h.ss.ListSessionsPaged(r.Context(), agentParams)
		if err != nil {
			if agentParams.Search != "" { // a search that failed is said so, in words the page shows (#10137): the page used to wait for ever on the 500
				routekit.WriteError(w, http.StatusBadRequest, "search_failed", "Search failed: try other words")
				return
			}
			routekit.ErrInternalServer(w, err.Error())
			return
		}

		// Cold-start fast path: when DB is empty and no filters active,
		// match Python's file-scan fallback response shape (page_size=0).
		if result.Total == 0 && !historyFiltered(params) && (chatType == "agent" || h.noBoardChats(r)) && !h.hasAutomated(r.Context(), params) {
			if h.indexKick != nil {
				h.indexKick() // an empty, unfiltered History: a first conversation may just not be indexed yet. On a machine with no history at all each opening of Chats kicks, at most one pass per kickGap (#6198)
			}
			cold := map[string]any{
				"sessions":  agentSessions,
				"total":     0,
				"page":      1,
				"page_size": 0,
			}
			if h.indexing() {
				cold["indexing"] = true
			}
			routekit.WriteJSON(w, http.StatusOK, cold)
			return
		}

		agentTotal = result.Total
		agentSessions = append(agentSessions, agentHistoryRows(result.Sessions)...)
		h.addCurrentTasks(r.Context(), agentSessions)
		runs := h.untrackedRunRows(r.Context(), params) // a job run whose agent never wrote a line is listed too (#17447)
		if params.ExcludeAutomated {
			// Automated runs are left out by default (task #26579): the runs with no chat yet are automated by what they are, and the indexed ones by their recorded origin. The page
			// says how many it left out, so the person can show them.
			automatedHidden = len(runs)
			runs = nil
			if n, err := h.ss.CountAutomatedSessions(r.Context(), params); err == nil {
				automatedHidden += n
			}
		}
		agentTotal += len(runs)
		if len(runs) > 0 {
			agentSessions = mergeByLastTimestamp(agentSessions, runs)
		}
	}

	// ── Group chats (board projects) ──
	var boardSessions []map[string]any
	if (chatType == "all" || chatType == "group") && h.bs != nil {
		boardSessions = h.boardHistoryRows(r, q.Get("q"), q.Get("date_from"), q.Get("date_to"))
		var err error
		boardSessions, err = h.filterBoardChatRows(r, boardSessions, params, chatType)
		if err != nil {
			routekit.ErrInternalServer(w, "could not read chat flags")
			return
		}
		if win != nil {
			boardSessions = boardRowsInWindow(boardSessions, *win)
		}
	}

	// ── Merge and return ──
	var rows []map[string]any
	total := 0
	switch chatType {
	case "agent":
		out := map[string]any{
			"sessions":  pageRows(agentSessions, page, pageSize),
			"total":     agentTotal,
			"page":      page,
			"page_size": pageSize,
		}
		if page*pageSize > maxMergedWindow {
			out["window_capped"] = true
			out["max_page"] = maxMergedWindow / pageSize
		}
		if h.indexing() {
			out["indexing"] = true
		}
		if params.ExcludeAutomated {
			out["automated_hidden"] = automatedHidden
		}
		routekit.WriteJSON(w, http.StatusOK, out)
		return
	case "group":
		rows, total = boardSessions, len(boardSessions)
	default:
		// type == "all": merge agent + board, sorted by last_timestamp desc
		rows, total = mergeByLastTimestamp(agentSessions, boardSessions), agentTotal+len(boardSessions)
	}
	out := map[string]any{
		"sessions":  pageRows(rows, page, pageSize),
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	}
	if page*pageSize > maxMergedWindow {
		out["window_capped"] = true
		out["max_page"] = maxMergedWindow / pageSize
	}
	if h.indexing() {
		out["indexing"] = true
	}
	if params.ExcludeAutomated {
		out["automated_hidden"] = automatedHidden
	}
	routekit.WriteJSON(w, http.StatusOK, out)
}

// hasAutomated is whether a list with nothing shown is empty only because automated runs are hidden: then it is not a first start, and Chats does not kick the indexer.
func (h *HistoryHandler) hasAutomated(ctx context.Context, params store.SessionListParams) bool {
	if !params.ExcludeAutomated {
		return false
	}
	n, err := h.ss.CountAutomatedSessions(ctx, params)
	return err == nil && n > 0
}

// indexing is whether the first index pass after start is still going: what the list shows is then what has been read so far (#10291).
func (h *HistoryHandler) indexing() bool { return h.indexReady != nil && !h.indexReady() }

// parseHistoryListQuery reads the history list's query: the page (from 1) and its size (1 to 200, else 50), the
// filters, and the chat type (agent, group, or all). A tag id that isn't a number is skipped; agy and Gemini share
// their history, so either source type brings the other.
func parseHistoryListQuery(q url.Values) (store.SessionListParams, string) {
	page, _ := strconv.Atoi(q.Get("page"))
	if page < 1 {
		page = 1
	}
	pageSize, _ := strconv.Atoi(q.Get("page_size"))
	if pageSize < 1 || pageSize > 200 {
		pageSize = 50
	}

	var tagIDs []int64
	if raw := q.Get("tag_ids"); raw != "" {
		for _, s := range strings.Split(raw, ",") {
			if id, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64); err == nil {
				tagIDs = append(tagIDs, id)
			}
		}
	}

	var sourceTypes []string
	if raw := q.Get("source_types"); raw != "" {
		seen := make(map[string]bool)
		for _, s := range strings.Split(raw, ",") {
			st := strings.TrimSpace(s)
			if st == "" || seen[st] {
				continue
			}
			seen[st] = true
			sourceTypes = append(sourceTypes, st)
			if (st == "agy" || st == "antigravity") && !seen["gemini"] {
				seen["gemini"] = true
				sourceTypes = append(sourceTypes, "gemini")
			} else if st == "gemini" && !seen["agy"] {
				seen["agy"] = true
				sourceTypes = append(sourceTypes, "agy")
			}
		}
	}

	params := store.SessionListParams{
		ExcludeAutomated: q.Get("show_automated") != "1", // automated runs are left out unless asked for (task #26579)
		Page:             page,
		PageSize:         pageSize,
		Search:           q.Get("q"),
		FTSMode:          q.Get("fts_mode"),
		TagIDs:           tagIDs,
		TagLogic:         q.Get("tag_logic"),
		SourceTypes:      sourceTypes,
		DateFrom:         q.Get("date_from"),
		DateTo:           q.Get("date_to"),
		MinDurationSec:   optionalInt(q.Get("min_duration_sec")),
		MaxDurationSec:   optionalInt(q.Get("max_duration_sec")),
		AgentName:        q.Get("agent_name"),
		Starred:          q.Get("starred") == "1",
		Archived:         q.Get("archived") == "1",
		Active:           q.Get("active") == "1",
		WithNotes:        q.Get("with_notes") == "1",
	}

	// Chat type filter: all, agent, group
	chatType := q.Get("type")
	if chatType != "agent" && chatType != "group" {
		chatType = "all"
	}
	return params, chatType
}

// optionalInt is v as a number, or nil when it is empty or not one.
func optionalInt(v string) *int {
	if v == "" {
		return nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return nil
	}
	return &n
}

// historyFiltered reports whether any filter is active (used for the cold-start fast path).
func historyFiltered(params store.SessionListParams) bool {
	return params.Search != "" || len(params.TagIDs) > 0 ||
		len(params.SourceTypes) > 0 || params.DateFrom != "" || params.DateTo != "" || params.After != "" || params.Before != "" ||
		params.MinDurationSec != nil || params.MaxDurationSec != nil ||
		params.AgentName != "" || params.Starred || params.Archived || params.Active || params.WithNotes
}

// snippetMarks are the markdown marks of a chat's text (bold, strike, code, a heading's #): the search's hit line is the chat's words, not its markup (#17801, walk 78). A double underscore is
// emphasis only around words: "__two words__" loses its marks, snake_case and __init__ keep theirs (#17912).
var snippetMarks = regexp.MustCompile("(?m)\\*\\*|~~|`+|^#{1,6}[ \\t]+")
var underEmphasis = regexp.MustCompile(`__([^\s_](?:(?:[^_\n]|_[^_\n])*?[^\s_])?)__`)

func isWordByte(c byte) bool {
	return c == '_' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= 0x80
}

func plainSnippet(s string) string {
	s = snippetMarks.ReplaceAllString(s, "")
	var out strings.Builder
	last := 0
	for _, m := range underEmphasis.FindAllStringSubmatchIndex(s, -1) {
		start, end := m[0], m[1]
		if start > 0 && isWordByte(s[start-1]) || end < len(s) && isWordByte(s[end]) || !strings.ContainsAny(s[m[2]:m[3]], " \t") {
			continue // snake__case, __init__, or one word: not emphasis around words
		}
		out.WriteString(s[last:start])
		out.WriteString(s[m[2]:m[3]])
		last = end
	}
	out.WriteString(s[last:])
	return out.String()
}

// agentHistoryRows are the agent sessions' rows.
func agentHistoryRows(sessions []store.SessionListItem) []map[string]any {
	rows := make([]map[string]any, 0, len(sessions))
	for _, s := range sessions {
		row := map[string]any{
			"session_id":         s.SessionID,
			"starred":            s.Starred,
			"archived":           s.Archived,
			"active":             s.Active,
			"source_type":        s.SourceType,
			"first_timestamp":    ptr.Value(s.FirstTimestamp),
			"last_timestamp":     ptr.Value(s.LastTimestamp),
			"message_count":      s.MessageCount,
			"summary":            s.Summary,
			"first_user_message": s.FirstUserMessage,
			"summary_title":      s.SummaryTitle,
			"title":              chatkit.ChatTitle(s.SummaryTitle, s.FirstUserMessage, s.DisplayName, s.AgentName),
			"has_notes":          s.HasNotes,
			"tags":               s.Tags,
			"branch":             s.Branch,
			"duration_sec":       s.DurationSec,
			"agent_name":         s.AgentName,
			"display_name":       s.DisplayName,
			"type":               "agent",
		}
		if s.BoardName != "" {
			row["board_name"] = s.BoardName // the team of a live agent's chat (#10592)
		}
		if s.Snippet != "" { // a search's hit: one line of the chat's text around the matched words (#10137)
			row["snippet"] = plainSnippet(s.Snippet)
		}
		rows = append(rows, row)
	}
	return rows
}

// addCurrentTasks gives each chat whose agent is on the board the task it is on, as the live list does (board_task): {id, title, status, goal_id, goal_title}, under current_task, absent when there is none (#24621).
// Two reads for the whole page; unreadable, no row says it.
func (h *HistoryHandler) addCurrentTasks(ctx context.Context, rows []map[string]any) {
	if h.bs == nil || len(rows) == 0 {
		return
	}
	tasks, err := h.bs.CurrentTasks(ctx)
	if err != nil || len(tasks) == 0 {
		return
	}
	subs, err := h.bs.GetAllSubscriptions(ctx)
	if err != nil {
		return
	}
	bySession := make(map[string]*board.Subscriber, len(subs))
	for name, sub := range subs {
		bySession[naming.SessionIDFromName(name)] = sub
	}
	for _, row := range rows {
		sid, _ := row["session_id"].(string)
		if t := hooks.CurrentTaskFor(tasks, bySession[sid]); t != nil {
			row["current_task"] = t
		}
	}
}

// boardHistoryRows are the group chats (board projects): those whose messages or name match the search, with a
// message on or after dateFrom, and one on or before the end of dateTo. None when the boards can't be read.
func (h *HistoryHandler) boardHistoryRows(r *http.Request, searchQ, dateFrom, dateTo string) []map[string]any {
	projects, err := h.bs.ListProjectsEnriched(r.Context())
	if err != nil {
		return nil
	}
	// Filter by text search
	if searchQ != "" {
		matchingProjects, _ := h.bs.SearchMessages(r.Context(), searchQ)
		matchSet := make(map[string]bool, len(matchingProjects))
		for _, p := range matchingProjects {
			matchSet[p] = true
		}
		qLower := strings.ToLower(searchQ)
		filtered := projects[:0]
		for _, p := range projects {
			if matchSet[p.Project] || strings.Contains(strings.ToLower(p.Project), qLower) {
				filtered = append(filtered, p)
			}
		}
		projects = filtered
	}

	// Filter by date
	if dateFrom != "" {
		filtered := projects[:0]
		for _, p := range projects {
			if p.LastMessageAt != nil && *p.LastMessageAt >= dateFrom {
				filtered = append(filtered, p)
			}
		}
		projects = filtered
	}
	if dateTo != "" {
		// Every timestamp that begins with the date_to date is inside the day, whatever follows the seconds (a message at
		// 23:59:59.5Z is not after "T23:59:59"): "~" sorts after every character of a timestamp, so this is the date's prefix.
		cutoff := dateTo + "~"
		filtered := projects[:0]
		for _, p := range projects {
			if p.FirstMessageAt != nil && *p.FirstMessageAt < cutoff {
				filtered = append(filtered, p)
			}
		}
		projects = filtered
	}

	var rows []map[string]any
	for _, p := range projects {
		participants := ""
		if p.ParticipantNames != nil {
			participants = *p.ParticipantNames
		}
		rows = append(rows, map[string]any{
			"session_id":        fmt.Sprintf("board:%s", p.Project),
			"title":             p.Project,
			"board_label":       p.BoardLabel, // the board's display name: the title is its key, which for a team-launched board is an id (#11070)
			"type":              "group",
			"source_type":       "board",
			"summary":           fmt.Sprintf("%d messages, %d participants", p.MessageCount, p.SubscriberCount),
			"first_timestamp":   ptr.Value(p.FirstMessageAt),
			"last_timestamp":    ptr.Value(p.LastMessageAt),
			"updated_at":        ptr.Value(p.LastMessageAt), // the time and day group a group chat row shows
			"message_count":     p.MessageCount,
			"subscriber_count":  p.SubscriberCount,
			"participant_names": participants,
			"tags":              []any{},
			"has_notes":         false,
		})
	}
	return rows
}

// mergeByLastTimestamp is the agent and board rows together, newest last_timestamp first.
func mergeByLastTimestamp(agentRows, boardRows []map[string]any) []map[string]any {
	merged := append(agentRows, boardRows...)
	sort.Slice(merged, func(i, j int) bool {
		ti, _ := merged[i]["last_timestamp"].(string)
		tj, _ := merged[j]["last_timestamp"].(string)
		// Normalize Z → +00:00 for consistent string comparison
		ti = strings.Replace(ti, "Z", "+00:00", 1)
		tj = strings.Replace(tj, "Z", "+00:00", 1)
		return ti > tj
	})
	return merged
}

// pageRows is page (from 1) of rows, pageSize to a page.
func pageRows(rows []map[string]any, page, pageSize int) []map[string]any {
	start := (page - 1) * pageSize
	end := start + pageSize
	if start > len(rows) {
		start = len(rows)
	}
	if end > len(rows) {
		end = len(rows)
	}
	return rows[start:end]
}

// GetSessionNotes returns notes for a historical session.
// GET /api/sessions/history/{sessionID}/notes
func (h *HistoryHandler) GetSessionNotes(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	meta, err := h.ss.GetSessionNotes(r.Context(), sid)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	// Match Python response shape: include summarizing field, omit session_id
	resp := map[string]any{
		"notes_md":       meta.NotesMD,
		"auto_summary":   meta.AutoSummary,
		"is_user_edited": meta.IsUserEdited,
	}
	if meta.NotesMD == "" && meta.AutoSummary == "" {
		resp["summarizing"] = true
	}
	routekit.WriteJSON(w, http.StatusOK, resp)
}

// SaveSessionNotes saves notes for a historical session.
// PUT /api/sessions/history/{sessionID}/notes
func (h *HistoryHandler) SaveSessionNotes(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	var body struct {
		NotesMD string `json:"notes_md"`
	}
	if !routekit.ReadJSON(w, r, &body) {
		return
	}
	if err := h.ss.SaveSessionNotes(r.Context(), sid, body.NotesMD); err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// Resummarize runs synchronous summarization for a session.
// POST /api/sessions/history/{sessionID}/resummarize
func (h *HistoryHandler) Resummarize(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")

	if h.summarizeFn != nil {
		if err := h.summarizeFn(r.Context(), sid); err != nil {
			routekit.ErrInternalServer(w, err.Error())
			return
		}
	}

	// Return the (now-populated) auto_summary, falling back to notes_md
	// when user has edited notes (matches Python: returns notes_md as summary)
	meta, _ := h.ss.GetSessionNotes(r.Context(), sid)
	autoSummary := ""
	if meta != nil {
		autoSummary = meta.AutoSummary
		if autoSummary == "" && meta.NotesMD != "" {
			autoSummary = meta.NotesMD
		}
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "auto_summary": autoSummary})
}

// GetSessionTags returns tags for a session.
// GET /api/sessions/history/{sessionID}/tags
func (h *HistoryHandler) GetSessionTags(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	tags, err := h.ss.GetSessionTags(r.Context(), sid)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, routekit.EmptyIfNil(tags))
}

// GetSessionGit returns git snapshots for a historical session.
// GET /api/sessions/history/{sessionID}/git
func (h *HistoryHandler) GetSessionGit(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	limit := routekit.ClampLimit(routekit.QueryInt(r, "limit", 20), 20, 200)
	snaps, err := h.gs.GetGitSnapshotsForSession(r.Context(), sid, limit+1) // one more than asked says whether the rest are cut
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	hasMore := len(snaps) > limit
	if hasMore {
		snaps = snaps[:limit]
	}
	total := len(snaps)
	if hasMore {
		if n, cerr := h.gs.CountGitSnapshotsForSession(r.Context(), sid); cerr == nil {
			total = n
		}
	}
	// total and has_more beside commits (#13289): oldest first, the first `limit` as always; there is no cursor (the list has a time-range fallback)
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"session_id": sid, "commits": routekit.EmptyIfNil(snaps), "total": total, "has_more": hasMore})
}

// GetSessionEvents returns events for a historical session, newest first; with type, q, since, until, sort or cursor it is a search, with
// the reply and rules of the live events route (total, next_cursor; a Coral Hub viewer matches on what it sees).
// GET /api/sessions/history/{sessionID}/events
func (h *HistoryHandler) GetSessionEvents(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	vals, perr := url.ParseQuery(r.URL.RawQuery)
	if perr != nil {
		routekit.ErrBadRequest(w, "the query string is not valid (no ';', and %-escapes must be two hex digits)")
		return
	}
	if store.QueriesEvents(vals) { // type, q, since, until, sort or cursor: a search, as on the live route (#4779)
		hooks.EventsQuery(w, r, h.ts, &sid, vals)
		return
	}
	limit := routekit.ClampLimit(routekit.QueryInt(r, "limit", 200), 200, 200)
	events, err := h.ts.ListAgentEvents(r.Context(), "", limit, &sid)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, routekit.EmptyIfNil(events))
}

// GetSessionTasks returns tasks for a historical session.
// GET /api/sessions/history/{sessionID}/tasks
func (h *HistoryHandler) GetSessionTasks(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	tasks, err := h.ts.ListTasksBySession(r.Context(), sid)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, routekit.EmptyIfNil(tasks))
}

// sessionIdentity is the agent type and working directory the history index and the live row give for a session id (a Codex or Agy transcript is found by its Coral marker).
func (h *HistoryHandler) sessionIdentity(ctx context.Context, sid string) (agentType, workingDir string) {
	agentType = "claude"
	workingDir = ""

	// The history index is authoritative for provider identity. A session ID
	// can be a Coral marker (Codex/Antigravity) rather than the native file ID;
	// defaulting to Claude first can pin the wrong reader cache and hide the
	// transcript from the history view.
	if h.ss != nil {
		if idx, err := h.ss.GetIndexedSession(ctx, sid); err == nil && idx != nil && idx.SourceType != "" {
			agentType = idx.SourceType
		}
	}

	if h.ss != nil {
		if ls, err := h.ss.GetLiveSession(ctx, sid); err == nil && ls != nil {
			if ls.AgentType != "" {
				agentType = ls.AgentType
			}
			if ls.WorkingDir != "" {
				workingDir = ls.WorkingDir
			}
		}
	}
	return agentType, workingDir
}

// sessionTranscript reads the whole transcript of a session by its id, live or ended, from this machine: the messages (nil when there is none) and the agent
// type the history index or the live row says (a Codex or Agy transcript is found by its Coral marker). The history view and the saved-message read use it.
func (h *HistoryHandler) sessionTranscript(ctx context.Context, sid string) (messages []map[string]any, agentType string) {
	messages, agentType, _ = h.sessionTranscriptFile(ctx, sid)
	return messages, agentType
}

// sessionTranscriptFile is sessionTranscript and the transcript file the messages were read from ("" when there are none).
func (h *HistoryHandler) sessionTranscriptFile(ctx context.Context, sid string) (messages []map[string]any, agentType, path string) {
	agentType, workingDir := h.sessionIdentity(ctx, sid)

	// Each request reads through its own reader (#3651). The reader is incremental: one shared
	// by concurrent requests hands the transcript to whichever reads first, and the others find
	// no new messages and answered 404 (or cleared the cache under each other's fallbacks).
	// A history view needs the whole transcript once, so nothing is worth caching between
	// requests here.
	rd := jsonl.NewSessionReader()
	messages, _ = rd.ReadNewMessages(sid, workingDir, agentType)
	if len(messages) == 0 && agentType != "claude" {
		// Fallback to claude
		rd.ClearSession(sid)
		messages, _ = rd.ReadNewMessages(sid, workingDir, "claude")
	}
	if len(messages) == 0 {
		// Try Codex, whose transcript filename uses its native session ID and
		// therefore may need the embedded Coral session marker for lookup.
		rd.ClearSession(sid)
		messages, _ = rd.ReadNewMessages(sid, workingDir, "codex")
		if len(messages) > 0 {
			agentType = "codex"
		}
	}
	if len(messages) == 0 {
		// Try Agy / Antigravity as fallback.
		rd.ClearSession(sid)
		messages, _ = rd.ReadNewMessages(sid, workingDir, "agy")
		if len(messages) > 0 {
			agentType = "agy"
		}
	}
	return messages, agentType, rd.SessionPath(sid)
}

// GetSessionDetail returns all messages for a historical session.
// GET /api/sessions/history/{sessionID}
func (h *HistoryHandler) GetSessionDetail(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	messages, agentType := h.sessionTranscript(r.Context(), sid)
	if messages == nil {
		routekit.ErrNotFound(w, "Session '"+sid+"' not found")
		return
	}

	if key := r.URL.Query().Get("find_key"); key != "" {
		chatkit.WriteKeyLookup(w, r.Context(), chatkit.MessageKeySecretFor(h.cfg), &jsonl.Transcript{Window: messages, Total: len(messages)}, key) // Save for Later: is that message still in the transcript, and where (#4510)
		return
	}

	// A page (#3718): ?limit=N&offset=M is the N messages ending M before the newest, as the
	// live chat pages, with the total and the page's first index. Through Coral Hub a JSON reply
	// is held whole to be checked for secrets, and one over 2 MiB is refused, so the dashboard
	// asks for pages; without a limit the whole transcript, as before.
	total, start := len(messages), 0
	if limit, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && limit > 0 {
		limit = min(limit, 500) // a page is at most 500 messages (#4602)
		offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
		end := max(total-max(offset, 0), 0)
		start = max(end-limit, 0)
		messages = messages[start:end]
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{
		"session_id": sid,
		"agent_type": agentType,
		"messages":   chatkit.WithKeys(chatkit.MessageKeySecretFor(h.cfg), messages), // each message's stable key, for Save for Later (#4510)
		"total":      total,
		"start":      start,
	})
}

// GetSessionAgentNotes returns agent notes for a historical session.
// GET /api/sessions/history/{sessionID}/agent-notes
func (h *HistoryHandler) GetSessionAgentNotes(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	notes, err := h.ts.ListNotesBySession(r.Context(), sid)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, routekit.EmptyIfNil(notes))
}

// GetSessionFiles returns files edited by agents during a historical session.
// GET /api/sessions/history/{sessionID}/files
func (h *HistoryHandler) GetSessionFiles(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")

	// Get working directory from git snapshot for path normalization
	workdir := ""
	if snap, err := h.gs.GetLatestGitStateBySession(r.Context(), sid); err == nil && snap != nil {
		workdir = snap.WorkingDirectory
	}

	edits, err := h.ts.GetFileEdits(r.Context(), sid, workdir)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}

	files := make([]store.ChangedFile, 0, len(edits))
	for fp, agents := range edits {
		files = append(files, store.ChangedFile{
			Filepath: fp,
			Status:   "agent_only",
			Agents:   agents,
			Source:   "agent_events",
		})
	}

	// Sort by filepath for stable output
	sort.Slice(files, func(i, j int) bool {
		return files[i].Filepath < files[j].Filepath
	})

	routekit.WriteJSON(w, http.StatusOK, map[string]any{"session_id": sid, "files": hooks.HubVisibleFiles(r, files)})
}

// GetResumeInfo returns metadata needed to resume a historical session.
// GET /api/sessions/history/{sessionID}/resume-info
func (h *HistoryHandler) GetResumeInfo(w http.ResponseWriter, r *http.Request) {
	sid := chi.URLParam(r, "sessionID")
	result := map[string]any{"session_id": sid}
	if h.ss != nil {
		if idx, err := h.ss.GetIndexedSession(r.Context(), sid); err == nil && idx != nil {
			if idx.SourceType != "" {
				result["agent_type"] = idx.SourceType
			}
			if nativeID := chatkit.NativeResumeID(idx.SourceType, idx.SourceFile, sid); nativeID != "" {
				result["resume_session_id"] = nativeID
			}
			// where the session ran, and the mode it ran in where its transcript keeps one: for a chat Coral has no live row for (#10291, #10487)
			dir, mode := chatkit.TranscriptStart(idx.SourceFile)
			if dir != "" {
				result["working_dir"] = dir
				result["working_dir_from"] = "session"
				_, statErr := os.Stat(dir)
				result["working_dir_exists"] = statErr == nil
			}
			if mode != "" {
				result["permission_mode"] = agent.PermissionModeForCLI(idx.SourceType, mode)
				result["permission_mode_from"] = "transcript" // a file the indexer found, the mode its first entry started in: a hint, not Coral's own record (#10487)
			}
		}
	}

	if ls, err := h.ss.GetLiveSession(r.Context(), sid); err == nil && ls != nil {
		if ls.PermissionMode != nil && agent.ValidPermissionMode(*ls.PermissionMode) { // the mode its session recorded: the resume keeps it (#10487)
			result["permission_mode"] = agent.PermissionModeForCLI(ls.AgentType, *ls.PermissionMode)
			result["permission_mode_from"] = "session" // Coral recorded it
		}
		result["working_dir"] = ls.WorkingDir
		result["working_dir_from"] = "session"
		_, statErr := os.Stat(ls.WorkingDir)
		result["working_dir_exists"] = statErr == nil
		result["agent_type"] = ls.AgentType
		result["board_name"] = ptr.Value(ls.BoardName)
		result["display_name"] = ptr.Value(ls.DisplayName)
	}

	routekit.WriteJSON(w, http.StatusOK, result)
}

// Register mounts History's routes.
func (h *HistoryHandler) Register(r chi.Router) {
	r.Get("/api/sessions/history", h.ListSessions)
	r.Get("/api/sessions/history/search", h.SearchChats)
	r.Get("/api/sessions/history/counts", h.ChatCounts)
	r.Get("/api/history-import", h.HistoryImportStatus)
	r.Post("/api/history-import", h.ImportEarlierChats)
	r.Patch("/api/sessions/history/{sessionID}/flags", h.SetChatFlags)
	r.Get("/api/sessions/history/{sessionID}", h.GetSessionDetail)
	r.Get("/api/sessions/history/{sessionID}/agent-notes", h.GetSessionAgentNotes)
	r.Get("/api/sessions/history/{sessionID}/notes", h.GetSessionNotes)
	r.With(routekit.RefuseSignInLink).Put("/api/sessions/history/{sessionID}/notes", h.SaveSessionNotes)
	r.Post("/api/sessions/history/{sessionID}/resummarize", h.Resummarize)
	r.Get("/api/sessions/history/{sessionID}/tags", h.GetSessionTags)
	r.Get("/api/sessions/history/{sessionID}/git", h.GetSessionGit)
	r.Get("/api/sessions/history/{sessionID}/events", h.GetSessionEvents)
	r.Get("/api/sessions/history/{sessionID}/tasks", h.GetSessionTasks)
	r.Get("/api/sessions/history/{sessionID}/files", h.GetSessionFiles)
	r.Get("/api/sessions/history/{sessionID}/resume-info", h.GetResumeInfo)
}
