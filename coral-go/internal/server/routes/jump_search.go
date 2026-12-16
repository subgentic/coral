package routes

import (
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/board"
)

// All and each kind tab share the same bounded result set.
const jumpGroupCap = jumpKindCap

// jumpKindCap is how many hits a tab of one kind (the box's Goals, Tasks, Files or Messages view) asks for; jumpMaxQuery bounds the words; jumpTextCap the text of a hit.
const (
	jumpKindCap  = 30
	jumpMaxQuery = 200
	jumpTextCap  = 120
)

// jumpHit is one row of the Jump to box (task #26571): the kind, the human name of the team (never its board id), the state and when.
type jumpHit struct {
	Kind    string `json:"kind"` // goal, task, artifact, message
	ID      string `json:"id"`   // the goal or task number, the file's id, the message id
	Board   string `json:"board"`
	Team    string `json:"team"`
	Title   string `json:"title"`
	Snippet string `json:"snippet,omitempty"`
	State   string `json:"state,omitempty"`
	At      string `json:"at"`
	GoalID  int64  `json:"goal_id,omitempty"` // a task's goal
}

// JumpSearch answers GET /api/jump-search?q=words: the Operator's one search over every team on this computer, for the Cmd/Ctrl+K box. It reuses the searches coral-board search already has (the work search
// for goals and tasks, the board message search, the artifacts filter) and builds no index. Operator only (class b, cloud never): it reads every team's boards, which no agent's reach does.
func (h *SessionsHandler) JumpSearch(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	text := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(text)) > jumpMaxQuery {
		errBadRequest(w, "q is at most 200 characters")
		return
	}
	kind := strings.TrimSpace(r.URL.Query().Get("kind")) // "": the grouped answer (6 of each kind); one of the four: that kind alone, up to 30 (the box's tab for it)
	if kind != "" && kind != "goals" && kind != "tasks" && kind != "artifacts" && kind != "messages" {
		errBadRequest(w, "kind is goals, tasks, artifacts or messages")
		return
	}
	perKind := jumpGroupCap
	if kind != "" {
		perKind = jumpKindCap
	}
	want := func(k string) bool { return kind == "" || kind == k }
	if h.bs == nil {
		errInternalServer(w, "the board is not available")
		return
	}
	out := map[string][]jumpHit{"goals": {}, "tasks": {}, "artifacts": {}, "messages": {}}
	if len(text) < 2 {
		writeJSON(w, http.StatusOK, map[string]any{"q": text, "groups": out})
		return
	}
	ctx := r.Context()
	projects, err := h.bs.ListProjects(ctx)
	if err != nil {
		errInternalServer(w, "could not read the teams")
		return
	}
	names := map[string]string{}
	var keys []string
	for _, p := range projects {
		if p.Archived {
			continue
		}
		name := strings.TrimSpace(p.BoardLabel)
		if name == "" {
			name = "Unnamed team" // never the board's key (task #26571)
		}
		names[p.Project], keys = name, append(keys, p.Project)
	}
	team := func(b string) string {
		if n := names[b]; n != "" {
			return n
		}
		return "Unnamed team"
	}
	var goals, tasks []jumpHit
	var sources []string
	if want("goals") {
		sources = append(sources, "goals")
	}
	if want("tasks") {
		sources = append(sources, "tasks")
	}
	for _, key := range keys {
		if len(sources) == 0 {
			break
		}
		hits, _, err := h.bs.SearchWork(ctx, board.WorkQuery{Board: key, Text: text, Sources: sources, Limit: perKind})
		if err != nil {
			continue // a board that cannot be read leaves its hits out; the rest stay
		}
		for _, hit := range hits {
			row := jumpHit{ID: strconv.FormatInt(hit.ID, 10), Board: key, Team: team(key), Title: clip(hit.Title, jumpTextCap), Snippet: clip(hit.Snippet, jumpTextCap), State: hit.State, At: hit.At}
			if hit.GoalID != nil {
				row.GoalID = *hit.GoalID
			}
			if hit.Source == "goal" {
				row.Kind = "goal"
				goals = append(goals, row)
			} else {
				row.Kind = "task"
				tasks = append(tasks, row)
			}
		}
	}
	out["goals"], out["tasks"] = newestFirst(goals), newestFirst(tasks)
	// A displayed number is an exact lookup before textual mentions, scoped to live teams.
	if id, err := strconv.ParseInt(strings.TrimPrefix(text, "#"), 10, 64); strings.HasPrefix(text, "#") && err == nil && id > 0 {
		for _, key := range keys {
			if want("tasks") {
				if task, err := h.bs.GetTask(ctx, key, id); err == nil && task != nil {
					out["tasks"] = append([]jumpHit{{Kind: "task", ID: strconv.FormatInt(id, 10), Board: key, Team: team(key), Title: clip(task.Title, jumpTextCap), State: task.Status, At: task.CreatedAt}}, out["tasks"]...)
				}
			}
			if want("goals") {
				if goal, err := h.bs.GetGoal(ctx, key, id); err == nil && goal != nil {
					out["goals"] = append([]jumpHit{{Kind: "goal", ID: strconv.FormatInt(id, 10), Board: key, Team: team(key), Title: clip(goal.Title, jumpTextCap), State: goal.State, At: goal.UpdatedAt}}, out["goals"]...)
				}
			}
		}
	}
	if msgs, err := h.bs.SearchMessageHits(ctx, text, 40); want("messages") && err == nil {
		var rows []jumpHit
		for _, m := range msgs {
			if _, ok := names[m.Project]; !ok {
				continue // an archived or unknown team's message
			}
			rows = append(rows, jumpHit{Kind: "message", ID: strconv.FormatInt(m.ID, 10), Board: m.Project, Team: team(m.Project), Title: clip(board.WorkSnippet(text, m.Content), jumpTextCap), State: m.JobTitle, At: m.CreatedAt})
		}
		out["messages"] = capRows(newestFirst(rows), perKind)
	}
	if h.boardHandler != nil && want("artifacts") {
		if hits, err := h.boardHandler.reachArtifactHits(r, "all", "", keys, text); err == nil {
			var rows []jumpHit
			for _, hit := range hits {
				rows = append(rows, jumpHit{Kind: "artifact", ID: hit.Ref, Board: hit.Board, Team: team(hit.Board), Title: clip(hit.Title, jumpTextCap), Snippet: clip(hit.Snippet, jumpTextCap), State: hit.State, At: hit.At})
			}
			out["artifacts"] = newestFirst(rows)
		}
	}
	out["goals"], out["tasks"], out["artifacts"] = capRows(out["goals"], perKind), capRows(out["tasks"], perKind), capRows(out["artifacts"], perKind)
	writeJSON(w, http.StatusOK, map[string]any{"q": text, "groups": out})
}

func newestFirst(rows []jumpHit) []jumpHit {
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].At > rows[j].At })
	return rows
}

func capRows(rows []jumpHit, n int) []jumpHit {
	seen := make(map[string]bool)
	unique := rows[:0]
	for _, row := range rows {
		key := row.Kind + ":" + row.Board + ":" + row.ID
		if !seen[key] {
			seen[key] = true
			unique = append(unique, row)
		}
	}
	rows = unique
	if len(rows) > n {
		return rows[:n]
	}
	if rows == nil {
		return []jumpHit{}
	}
	return rows
}

// clip cuts text to n characters (an ellipsis marks the cut): a hit carries a short line, never a body.
func clip(text string, n int) string {
	r := []rune(strings.TrimSpace(text))
	if len(r) <= n {
		return string(r)
	}
	return string(r[:n]) + "…"
}
