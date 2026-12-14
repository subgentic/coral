package routes

import (
	"net/http"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
)

// maxArtifactHitsPerSearch bounds the files one search reads and returns before the cut to its limit.
const maxArtifactHitsPerSearch = 500

// searchArtifactHits is the artifacts source of an agent's search (task #26557): the files, by text, of the boards the caller's reach covers. The reach is the one gateSearchReach already checked and searchBoards turned
// into a board set: own is the caller's board (and then the ordinary read check of the caller's circle applies), team its team's boards, all every launched team's. A file marked private to the manager is never a hit, and a
// hit carries only the file's id, its name, the board and the task or question it belongs to: never its content. The words are matched as the board search matches them (every word, any order) in the fields the Team
// Artifacts search reads.
func (h *SessionsHandler) searchArtifactHits(r *http.Request, who searchCaller, requested, ownBoard string, boards []string, text string, limit int, since, until string) ([]board.WorkHit, bool, error) {
	if h.boardHandler == nil {
		return nil, false, nil
	}
	hits, err := h.boardHandler.reachArtifactHits(r, requested, ownBoard, boards, text)
	if err != nil {
		return nil, false, err
	}
	hits = withinArtifactPeriod(hits, since, until)
	more := limit > 0 && len(hits) > limit
	return hits, more, nil
}

// reachArtifactHits reads each board's file list once (the list the Team Artifacts page builds, cached by the board's revision) and keeps the files that hold every word. At own only the caller's board is read, and
// through the caller's ordinary read check; above own the boards of the reach are read as the Operator granted, minus the files marked private.
func (h *BoardHandler) reachArtifactHits(r *http.Request, requested, ownBoard string, boards []string, text string) ([]board.WorkHit, error) {
	terms := board.SearchTerms(text)
	matchers := make([]*teamArtifactQuery, 0, len(terms))
	for _, t := range terms {
		if t = strings.ToLower(strings.TrimSpace(t)); t != "" {
			matchers = append(matchers, &teamArtifactQuery{q: t})
		}
	}
	if len(boards) == 0 {
		boards = []string{ownBoard}
	}
	seen := map[string]bool{}
	var hits []board.WorkHit
	for _, key := range boards {
		if key == "" {
			continue
		}
		var items []teamArtifact
		var err error
		if key == ownBoard {
			items, _, err = h.projectArtifactItems(r, key, "") // the caller's own board: what its circle may read
		} else if requested != "own" {
			items, err = h.reachProjectItems(r, key)
		} else {
			continue // own reaches the caller's board alone
		}
		if err != nil {
			return nil, err
		}
		for _, it := range items {
			if it.Private || it.ID == "" || seen[it.ID] {
				continue
			}
			ok := true
			for _, m := range matchers {
				if !m.textMatch(it) {
					ok = false
					break
				}
			}
			if !ok {
				continue
			}
			seen[it.ID] = true
			name := strings.TrimSpace(it.Name)
			if name == "" || digestLikeName.MatchString(name) {
				name = "Uploaded artifact"
			}
			snippet := strings.TrimSpace(it.TaskTitle)
			if snippet == "" {
				snippet = strings.TrimSpace(it.ReviewQuestion)
			}
			if len(snippet) > 200 {
				snippet = snippet[:200]
			}
			hits = append(hits, board.WorkHit{Source: "artifact", Ref: it.ID, Board: key, Title: name, Snippet: snippet, State: it.MediaType, At: it.CreatedAt})
			if len(hits) >= maxArtifactHitsPerSearch {
				return hits, nil
			}
		}
	}
	return hits, nil
}

// reachProjectItems is a board's file list as the page builds it, without the caller's own read check: the reach the Operator granted is what decides, and the caller never writes to the rows.
func (h *BoardHandler) reachProjectItems(r *http.Request, project string) ([]teamArtifact, error) {
	subscribers, err := h.bs.TeamSubscriberSessions(r.Context(), project)
	if err != nil {
		return nil, err
	}
	builtAt := h.itemsCache.clock()
	key := teamItemsKey{project: project, rev: h.bs.ArtifactsRevision(project), subscribers: h.teamItemsSubscribers(subscribers)}
	if items, _, _, hit := h.itemsCache.get(key); hit {
		return items, nil
	}
	items, truncated, err := h.buildProjectArtifactItems(r, project, "", subscribers)
	if err != nil {
		return nil, err
	}
	h.itemsCache.put(key, builtAt, items, truncated)
	return items, nil
}

// withinArtifactPeriod keeps the hits made inside --since and --until (RFC 3339 times, as the search passes them); a hit or a bound whose time cannot be read is kept.
func withinArtifactPeriod(hits []board.WorkHit, since, until string) []board.WorkHit {
	if since == "" && until == "" {
		return hits
	}
	parse := func(v string) (time.Time, bool) {
		t, err := time.Parse(time.RFC3339, v)
		return t, err == nil
	}
	lo, haveLo := parse(since)
	hi, haveHi := parse(until)
	out := hits[:0:0]
	for _, h := range hits {
		at, ok := parse(h.At)
		if ok && ((haveLo && at.Before(lo)) || (haveHi && at.After(hi))) {
			continue
		}
		out = append(out, h)
	}
	return out
}
