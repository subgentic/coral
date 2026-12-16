package routes

// The cross-team artifact list (Goal #62): GET /api/team-artifacts, every team's artifacts in one list for the Inbox's Artifacts folder: the team route's query (q, kind, origin, by,
// board, kept, task, since, until, sort, limit, offset, cursor) plus team (repeatable, a team's id or name), the rows merged in one order under one cursor, each row naming its team
// (board_id, team). The same owner rule as the team route (the Operator's, or the owner through Coral Hub); GET /api/artifacts is the machine-wide store list and stays as it is.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/querypage"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/safego"
)

// noTeamLabel is the Team column's word for the files of agents that belong to no team (#10312).
const noTeamLabel = "Not on a team"

// maxStandaloneUploadSessions bounds the upload folders one read looks into for agents without a team: the most recently written ones.
const maxStandaloneUploadSessions = 200

// maxTeamArtifactTeams bounds the teams one read walks (each is a read of its task results and uploads); a person with more has the first of them by name, and the reply says it was cut.
const maxTeamArtifactTeams = 50

// maxTeamArtifactTeamFilter bounds the team names one request may give.
const maxTeamArtifactTeamFilter = 50

var allTeamArtifactParamNames = func() map[string]bool {
	m := map[string]bool{"team": true}
	for k, v := range teamArtifactParamNames {
		if k != "session_id" { // a session is one agent's list: the team route's
			m[k] = v
		}
	}
	return m
}()

// teamArtifactTeamRef is one team of the reply's teams list: the choices the Team filter offers, with what each holds before any filter.
type teamArtifactTeamRef struct {
	BoardID string `json:"board_id"`
	Team    string `json:"team"`
	All     int    `json:"all"`
}

// filesOrVersions is how many rows a count of these items is: the files when the query collapses the versions of one file (versions=newest), else every row (#13151: the cross-team `all` counted versions with
// versions=newest, so the Inbox's sidebar said 21,117 for 647 files).
func filesOrVersions(tq *teamArtifactQuery, items []teamArtifact) int {
	if tq != nil && tq.collapse {
		return len(collapseVersions(items))
	}
	return len(items)
}

// ListAllTeamArtifacts: GET /api/team-artifacts?team=&q=&kind=&origin=&by=&board=&kept=&task=&since=&until=&sort=&limit=&offset=&cursor=
func (h *BoardHandler) ListAllTeamArtifacts(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // through Coral Hub the owner's alone, like the team route
		return
	}
	vals, perr := url.ParseQuery(r.URL.RawQuery)
	if perr != nil {
		errBadRequest(w, "the query string is not valid (no ';', and %-escapes must be two hex digits)")
		return
	}
	var unknown []string
	for k := range vals {
		if !allTeamArtifactParamNames[k] {
			unknown = append(unknown, k)
		}
	}
	if len(unknown) > 0 {
		sort.Strings(unknown)
		errBadRequest(w, "unknown parameter "+strings.Join(unknown, ", "))
		return
	}
	teams, err := taMulti("team", vals["team"], nil)
	if err != nil {
		errBadRequest(w, strings.TrimPrefix(err.Error(), errTeamArtifactQuery.Error()+": "))
		return
	}
	for _, t := range teams {
		if querypage.HasControl(t) {
			errBadRequest(w, "team can't contain a control character")
			return
		}
	}
	vals.Set(crossTeamScopeParam, "all")
	if _, ok := vals["sort"]; !ok { // the list is always a query: its cursor is tied to the filters and the sort
		vals.Set("sort", "newest")
	}
	tq, qerr := parseTeamArtifactQuery(vals)
	if qerr != nil {
		errBadRequest(w, strings.TrimPrefix(qerr.Error(), errTeamArtifactQuery.Error()+": "))
		return
	}
	limit, ok := artifactPageLimit(vals.Get("limit"))
	if !ok {
		errBadRequest(w, fmt.Sprintf("limit must be an integer between 1 and %d", maxTeamArtifactLimitAsked))
		return
	}
	offset, ok := parseBoundedInt(vals.Get("offset"), 0, 0, maxTeamArtifactOffset)
	if !ok {
		errBadRequest(w, fmt.Sprintf("offset must be an integer between 0 and %d", maxTeamArtifactOffset))
		return
	}
	artifactsRev := h.bs.ArtifactsRevision("") // read BEFORE the data: a write during the build leaves the kept answer older than the next token
	countKey, rowsAsk := countKeyFor(r, artifactsRev, vals.Encode(), limit, offset, vals.Get("cursor") != "")
	if info, err := os.Stat(filepath.Join(h.coralDir, "artifacts", "uploads")); err == nil {
		countKey.uploads = info.ModTime().UnixNano()
	}
	builtAt := h.itemsCache.clock()
	build := func(r *http.Request) (map[string]any, string) {
		// A digest ask (one file's review state, #13971) keeps only the rows asked for, so it holds nothing like a copy of every row and does not queue behind the walks that do (task #26632).
		digestAsk := tq != nil && len(tq.digests) > 0
		if !digestAsk {
			release, ok := h.listGate.acquire(r.Context()) // at most maxAllListBuilds walk at once: each holds a copy of every row (task #26161)
			if !ok {
				return nil, "could not list artifacts"
			}
			defer release()
		}
		projects, err := h.bs.ListProjects(r.Context())
		if err != nil {
			return nil, "could not list artifacts"
		}
		wanted := map[string]bool{}
		for _, t := range teams {
			wanted[t] = true
		}
		var items, pool []teamArtifact // pool: rows of the teams not asked for, kept only for the team facet
		var refs []teamArtifactTeamRef
		truncated, cut := false, false
		var failedBoards []string
		walked := 0
		type teamPart struct {
			rows         []teamArtifact
			board, label string
			pooled       bool
		}
		var parts []teamPart
		itemsN, poolN := 0, 0
		for _, p := range projects {
			label := p.BoardLabel
			if label == "" {
				label = p.Project
			}
			unwanted := len(teams) > 0 && !wanted[p.Project] && !wanted[label]
			if unwanted && !(tq != nil && hasFacet(tq.facets, "team")) {
				continue
			}
			if walked == maxTeamArtifactTeams {
				cut = true
				break
			}
			walked++
			// The kept rows are read, not cloned (task #26142: a clone of every team's rows for every request): the rows are copied by value into this list, and only the copy's board and team are written.
			rows, scanCut, _, err := h.projectArtifactItemsView(r, p.Project, "")
			if err != nil {
				failedBoards = append(failedBoards, p.Project)
				continue
			}
			truncated = truncated || scanCut
			if digestAsk { // only the files asked for are copied into the list: `all` and `teams` count them (task #26632)
				var kept []teamArtifact
				for i := range rows {
					id := artifactStoreID(rows[i])
					if tq.digests[id] {
						row := rows[i] // leave the cached row unchanged
						// A subscriber can have joined after launch, without a board in
						// the upload record. Like editTargetOf, check every copy of these
						// bytes on this team before ruling out a first Markdown edit.
						if row.UploadedBy == "owner" && row.Version == 0 {
							row.NoBoardEdit = true
							for _, record := range recordsOfDigest(h.coralDir, id) {
								if record.rec.Board == p.Project {
									row.NoBoardEdit = false
									break
								}
							}
						}
						kept = append(kept, row)
					}
				}
				rows = kept
			}
			if len(rows) > 0 {
				parts = append(parts, teamPart{rows: rows, board: p.Project, label: label, pooled: unwanted})
				if unwanted {
					poolN += len(rows)
				} else {
					itemsN += len(rows)
				}
			}
		}
		items, pool = make([]teamArtifact, 0, itemsN), make([]teamArtifact, 0, poolN) // one list of the size of the teams' rows, not grown by appending (task #26142)
		for _, part := range parts {
			dst := &items
			if part.pooled { // read only so the team facet can offer it (facets=team): it is no part of the list, its count or its refs
				dst = &pool
			}
			from := len(*dst)
			*dst = append(*dst, part.rows...)
			own := (*dst)[from:]
			for i := range own {
				own[i].BoardID, own[i].Team = part.board, part.label
			}
			if !part.pooled {
				refs = append(refs, teamArtifactTeamRef{BoardID: part.board, Team: part.label, All: filesOrVersions(tq, own)})
			}
		}
		if len(items) == 0 {
			items = nil
		}
		if len(pool) == 0 {
			pool = nil
		}
		// The files of agents that belong to no team (their own Artifacts tab lists them, GET /api/session-artifacts) are one more "team" of this list, so the Inbox does not say 0 artifacts for a pasted
		// screenshot that the agent's tab shows (#10312). Each file is listed once: one a team's list already holds is not repeated.
		if len(teams) == 0 || wanted[noTeamLabel] || wanted["No team"] || wanted[noTeamBoardID] { // the no-team files are asked for by their label or by the key they are kept under (#13910: a client that walks by board id)
			if rows := h.standaloneUploadItems(r, items, projects); len(rows) > 0 {
				for i := range rows {
					rows[i].Team, rows[i].BoardID = noTeamLabel, noTeamBoardID // the board key a file for review is kept under (#13527): the Inbox reads the row as a review of that key
				}
				refs = append(refs, teamArtifactTeamRef{BoardID: noTeamBoardID, Team: noTeamLabel, All: filesOrVersions(tq, rows)})
				items = append(items, rows...)
			}
		}
		// The key of a file names its team, so the files of the whole list are the files of each team's rows added up: the count is what the refs already hold, not a second collapse of every row (#20396).
		all := 0
		for _, ref := range refs {
			all += ref.All
		}
		// with versions=newest the unfiltered count is files, as the total and the team route's own all are (#11700, #13151)
		tq.crossTeam = true
		if len(pool) > 0 { // facets=team with a team asked for: the rows of the other teams join the pass, the asked-for teams stay the list (the team= filter), and the team facet leaves that filter out (#13378)
			items = append(items, pool...)
			tq.teams = teams
		}
		sel, err := h.selectTeamArtifacts(r, items, limit, offset, tq)
		if err != nil {
			return nil, "could not list artifacts"
		}
		if sel.days != nil {
			resp := map[string]any{"calendar": tq.month.Name, "tz": r.URL.Query().Get("tz"), "days": sel.days, "truncated": truncated || cut}
			if resp["tz"] == "" {
				resp["tz"] = "UTC"
			}
			if len(failedBoards) > 0 {
				resp["partial"], resp["failed_boards"] = true, failedBoards
			}
			return resp, ""
		}
		h.addWaitsOnThis(r, "", sel.page) // each row names its own board
		h.attachSeriesVersions(sel.page, "")
		h.attachDropboxURLs(r, sel.page)
		h.attachOpenedVersions(r, sel.page)
		if refs == nil {
			refs = []teamArtifactTeamRef{}
		}
		anchor := ""
		if len(projects) > 0 {
			anchor = projects[0].Project
		}
		if sel.page == nil {
			sel.page = []teamArtifact{} // a list, never null: the dashboard reads artifacts as an array (#26425)
		}
		resp := map[string]any{"artifacts_board": anchor,
			"artifacts_rev": artifactsRev,
			"artifacts":     sel.page, "limit": limit, "offset": sel.start, "has_more": sel.hasMore, "truncated": truncated || cut,
			"total": sel.total, "all": all, "teams": refs,
		}
		if tq.starredFirst {
			resp["starred_total"] = sel.starredTotal
		}
		if len(failedBoards) > 0 { // a team whose rows could not be read: the list says so and carries the others (#13910), never a quietly short list
			resp["partial"], resp["failed_boards"] = true, failedBoards
		}
		if sel.next != "" {
			resp["next_cursor"] = sel.next
		}
		if len(sel.tags) > 0 {
			resp["tag_counts"] = sel.tags
		}
		if sel.facets != nil {
			resp["facets"] = sel.facets
		}
		return resp, ""
	}
	// built runs build and answers with it. A walk that takes longer than allListHeadersAfter sends the status and headers first (a body that is JSON from its first byte on, so the Hub's first-byte budget is
	// met by a slow tree) and the body when it is done.
	built := func(build func(*http.Request) (map[string]any, string)) (map[string]any, string) {
		type result struct {
			resp map[string]any
			msg  string
		}
		ch := make(chan result, 1)
		go func() {
			defer safego.Recover("team artifacts build")
			res := result{msg: "could not list artifacts"} // what a panic in the build answers
			defer func() { ch <- res }()                   // sent however the build ends, so the request below never waits for good
			resp, msg := build(r)
			res = result{resp, msg}
		}()
		timer := time.NewTimer(h.countCache.headersWait())
		defer timer.Stop()
		var res result
		select {
		case res = <-ch:
			if res.msg != "" {
				errInternalServer(w, res.msg)
			} else {
				writeJSON(w, http.StatusOK, res.resp)
			}
			return res.resp, res.msg
		case <-timer.C:
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		res = <-ch
		if res.msg != "" { // the status is sent: the body says what went wrong
			res.resp = map[string]any{"error": res.msg, "failed": true, "status": http.StatusInternalServerError} // marked, with no artifacts list: a reader never takes a 200 that failed for data (#26458)
		}
		_ = json.NewEncoder(w).Encode(res.resp)
		return res.resp, res.msg
	}
	// A count-only ask is answered from what was kept whenever there is something (#25824): a fresh answer as it is, a stale one while a single background build makes the next. Only the very first ask of a
	// key walks, and the asks that arrive together share that walk.
	for {
		resp, state := h.countCache.get(countKey, builtAt)
		if rowsAsk && state == countStale { // a page of rows is never handed out stale: it is built again (one build for the asks that arrive together)
			resp, state = nil, countNone
		}
		if state == countFresh {
			writeJSON(w, http.StatusOK, resp)
			return
		}
		leader, done := h.countCache.begin(countKey)
		if state == countStale {
			if leader { // one refresh, on a request the client's hang-up does not cancel
				bg := r.Clone(context.WithoutCancel(r.Context()))
				go func() {
					defer safego.Recover("team artifacts count refresh")
					defer h.countCache.finish(countKey) // runs before Recover, so a panic still ends the refresh and later asks build again
					startedAt := h.itemsCache.clock()
					if fresh, msg := build(bg); msg == "" {
						h.countCache.put(countKey, startedAt, fresh)
					}
				}()
			}
			waitedOut := true                                   // the answer is the stale one unless the refresh finished in time
			timer := time.NewTimer(h.countCache.refreshAfter()) // a refresh that is quick (a small tree) is the answer; one that is not never holds the tick
			select {
			case <-done:
				if again, st := h.countCache.get(countKey, h.itemsCache.clock()); st != countNone {
					resp, waitedOut = again, st != countFresh
				}
			case <-timer.C:
			case <-r.Context().Done():
			}
			timer.Stop()
			if state == countStale && resp != nil && waitedOut {
				resp = withoutRows(resp)
			}
			writeJSON(w, http.StatusOK, resp)
			return
		}
		if leader {
			defer h.countCache.finish(countKey) // however this ends: the asks waiting on the build are let go (finish is safe to call twice)
			resp, msg := built(build)
			if msg == "" {
				h.countCache.put(countKey, builtAt, resp)
			}
			h.countCache.finish(countKey)
			return
		}
		select { // another ask is building the first answer: share it
		case <-done:
		case <-r.Context().Done():
			return
		}
	}
}

// standaloneUploadItems are the uploaded files of the sessions that have an upload folder, belong to no team and whose files no row in have lists: the agents without a team. At most maxStandaloneUploadSessions folders are read, the newest first (a folder's own modification time).
func (h *BoardHandler) standaloneUploadItems(r *http.Request, have []teamArtifact, projects []board.ProjectInfo) []teamArtifact {
	out := filterReadable(r, h.coralDir, h.standaloneUploads(r.Context(), have, projects))
	// What a no-team agent sent for review is kept under the reserved key (#13527): its tags, question and kind are read from there, so the file is a row Needs you shows, with the question it asks.
	h.attachArtifactTags(r.Context(), noTeamBoardID, out)
	h.attachArtifactKinds(r, noTeamBoardID, out)
	return out
}

// noTeamManagedArtifact is the upload of an agent on no team whose stored object is id (#13532): what a decision on the reserved key is made about. It is the same set the Inbox lists, before the read check
// (the person deciding is the one who may read it).
func (h *BoardHandler) noTeamManagedArtifact(ctx context.Context, id string) (teamArtifact, bool) {
	projects, err := h.bs.ListProjects(ctx)
	if err != nil {
		return teamArtifact{}, false
	}
	for _, it := range h.standaloneUploads(ctx, nil, projects) {
		if it.managed == id {
			return it, true
		}
	}
	return teamArtifact{}, false
}

func (h *BoardHandler) standaloneUploads(ctx context.Context, have []teamArtifact, projects []board.ProjectInfo) []teamArtifact {
	sessions := h.noTeamUploadSessions(ctx, projects)
	if sessions == nil {
		return nil
	}
	listed := make(map[string]bool, len(have))
	for _, it := range have {
		listed[it.ID] = true
	}
	merged := h.uploads.merge(nil, h.coralDir, sessions)
	var out []teamArtifact
	if len(merged) > 0 {
		out = make([]teamArtifact, 0, len(merged)) // at most all of them, made once (task #26142)
	}
	for _, it := range merged {
		if !listed[it.ID] {
			if it.ProducedBy == nil && it.Uploader != "" { // the agent's own name as its Artifacts tab says it (#18131): Needs you read "sender unknown" for a single agent's file
				name := it.Uploader
				it.ProducedBy = &name
			}
			out = append(out, it)
		}
	}
	return out
}

// noTeamUploadSessions are the sessions that have an upload folder and belong to no team, the most recent maxStandaloneUploadSessions of them (nil when the folder cannot be read).
func (h *BoardHandler) noTeamUploadSessions(ctx context.Context, projects []board.ProjectInfo) map[string]string {
	inTeam := map[string]bool{} // an agent of a team is that team's, whichever teams the request asked for
	for _, p := range projects {
		if subs, err := h.bs.TeamSubscriberSessions(ctx, p.Project); err == nil {
			for _, sid := range subs {
				inTeam[sid] = true
			}
		}
	}
	entries, err := os.ReadDir(filepath.Join(h.coralDir, "artifacts", "uploads"))
	if err != nil {
		return nil
	}
	type folder struct {
		id  string
		mod time.Time
	}
	var folders []folder
	for _, e := range entries {
		if !e.IsDir() || !safefs.IsSafeID(e.Name()) || inTeam[e.Name()] {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		folders = append(folders, folder{e.Name(), info.ModTime()})
	}
	sort.SliceStable(folders, func(i, j int) bool { return folders[i].mod.After(folders[j].mod) })
	if len(folders) > maxStandaloneUploadSessions {
		folders = folders[:maxStandaloneUploadSessions]
	}
	sessions := make(map[string]string, len(folders))
	for _, f := range folders {
		sessions[f.id] = ""
	}
	return sessions
}

// noTeamUploaders are the sessions of agents on no team that hold an upload record of the object id: more than one when the same bytes were uploaded by two agents (#13539).
func (h *BoardHandler) noTeamUploaders(ctx context.Context, id string) []string {
	projects, err := h.bs.ListProjects(ctx)
	if err != nil {
		return nil
	}
	var out []string
	for sid := range h.noTeamUploadSessions(ctx, projects) {
		if _, ok := readUploadRecord(h.coralDir, sid, id); ok {
			out = append(out, sid)
		}
	}
	sort.Strings(out)
	return out
}

// withoutRows is a stale count answer without its rows: the counts, the teams and the revision are what the dashboard's tick reads, and a file hidden or deleted since must not show as a first row (#25824).
func withoutRows(resp map[string]any) map[string]any {
	out := make(map[string]any, len(resp))
	for k, v := range resp {
		out[k] = v
	}
	if _, ok := out["artifacts"]; ok { // a calendar answer has days, not rows
		out["artifacts"] = []teamArtifact{}
	}
	return out
}
