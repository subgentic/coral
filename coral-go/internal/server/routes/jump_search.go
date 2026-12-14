package routes

import (
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/board"
)

// jumpGroupCap is how many hits of one kind the Jump to box asks for (it shows four and says "See all").
const jumpGroupCap = 6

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
			name = p.Project
		}
		names[p.Project], keys = name, append(keys, p.Project)
	}
	team := func(b string) string {
		if n := names[b]; n != "" {
			return n
		}
		return b
	}
	var goals, tasks []jumpHit
	for _, key := range keys {
		hits, _, err := h.bs.SearchWork(ctx, board.WorkQuery{Board: key, Text: text, Sources: []string{"goals", "tasks"}, Limit: jumpGroupCap})
		if err != nil {
			continue // a board that cannot be read leaves its hits out; the rest stay
		}
		for _, hit := range hits {
			row := jumpHit{ID: strconv.FormatInt(hit.ID, 10), Board: key, Team: team(key), Title: hit.Title, Snippet: hit.Snippet, State: hit.State, At: hit.At}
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
	if msgs, err := h.bs.SearchMessageHits(ctx, text, 40); err == nil {
		var rows []jumpHit
		for _, m := range msgs {
			if _, ok := names[m.Project]; !ok {
				continue // an archived or unknown team's message
			}
			rows = append(rows, jumpHit{Kind: "message", ID: strconv.FormatInt(m.ID, 10), Board: m.Project, Team: team(m.Project), Title: board.WorkSnippet(m.Content, text), State: m.JobTitle, At: m.CreatedAt})
		}
		out["messages"] = capRows(newestFirst(rows))
	}
	if h.boardHandler != nil {
		if hits, err := h.boardHandler.reachArtifactHits(r, "all", "", keys, text); err == nil {
			var rows []jumpHit
			for _, hit := range hits {
				rows = append(rows, jumpHit{Kind: "artifact", ID: hit.Ref, Board: hit.Board, Team: team(hit.Board), Title: hit.Title, Snippet: hit.Snippet, State: hit.State, At: hit.At})
			}
			out["artifacts"] = newestFirst(rows)
		}
	}
	out["goals"], out["tasks"], out["artifacts"] = capRows(out["goals"]), capRows(out["tasks"]), capRows(out["artifacts"])
	writeJSON(w, http.StatusOK, map[string]any{"q": text, "groups": out})
}

func newestFirst(rows []jumpHit) []jumpHit {
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].At > rows[j].At })
	return rows
}

func capRows(rows []jumpHit) []jumpHit {
	if len(rows) > jumpGroupCap {
		return rows[:jumpGroupCap]
	}
	if rows == nil {
		return []jumpHit{}
	}
	return rows
}
