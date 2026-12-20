package queueroutes

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/landedcommits"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
)

// MergesHandler is the Merges view's read (#24502, goal #378): the board's approved tasks joined to git, so a person sees which approved work has reached the main branch and which release holds it. Read-only,
// owner only, and generic: the repository is the one the board's agents work in, the branch its default branch, a release a vX.Y.Z tag.
type MergesHandler struct {
	bs   *board.Store
	ss   *store.SessionStore
	git  landedcommits.Ancestry
	now  func() time.Time
	wait time.Duration // the most one request spends on git; rows not answered by then are "unknown" and the next request, finding the cache filled, finishes them
	urls *urlProbe     // reads the addresses of url stages (slice 13)
	auto mergeAuto     // the release batches kept current from git (#25153)
}

// NewMergesHandler is the handler over the board and session stores.
func NewMergesHandler(bs *board.Store, ss *store.SessionStore) *MergesHandler {
	return &MergesHandler{bs: bs, ss: ss, wait: 4 * time.Second, urls: newURLProbe(urlDial{})}
}

// mergesSetupWait is the time one request gives to finding the repository, its branch and its newest release, before the rows are read.
const mergesSetupWait = 10 * time.Second

// MergesMaxRows is the most approved tasks one read returns, newest approval first.
const MergesMaxRows = 200

type mergesRepo struct {
	Name      string `json:"name"`
	Branch    string `json:"branch"`
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
}

type mergesGroup struct {
	State       string             `json:"state"` // planned, next, released, none or unknown
	Version     string             `json:"version"`
	Count       int                `json:"count"`
	Shipped     bool               `json:"shipped,omitempty"`
	StageCounts []mergesStageCount `json:"stage_counts,omitempty"` // how many of the group's rows stand in each stage of the queue's list ("3 Approved · 20 On release branch · 2 On main")
}

type mergesGoal struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

type mergesLanded struct {
	State string `json:"state"` // yes, no or unknown
	Error string `json:"error,omitempty"`
	AsSHA string `json:"as_sha,omitempty"` // yes: the commit of the branch that holds the change (the approved head itself, or the commit a rebase or cherry-pick made of it; absent when it was not found)
}

// lostKey is one task of one board in the not-found set; id 0 marks a board whose set was read.
type lostKey struct {
	board string
	id    int64
}

type mergesRelease struct {
	State   string `json:"state"` // released, planned, next, none or unknown
	Version string `json:"version,omitempty"`
}

// mergesRequester is who asked for the task: its creator, and whether that is the Operator (the Merges view's Your requests filter).
type mergesRequester struct {
	Name     string `json:"name"`
	Operator bool   `json:"operator"`
}

type mergesBatchRef struct {
	Number     int    `json:"number"`
	State      string `json:"state"`
	TestedHead string `json:"tested_head"`
	Run        string `json:"run"`
	Release    string `json:"release"` // the release the batch is planned for, "" when none
	Result     string `json:"result"`  // pass, fail, testing or "" (not tested yet)
	Note       string `json:"note"`
	Branch     string `json:"branch"`    // the branch of the release it is planned for, "" when none was named
	BranchBy   string `json:"branch_by"` // who named it
}

type mergesSentBack struct {
	Reason string `json:"reason"`
	By     string `json:"by"`
	At     string `json:"at"`
}

type mergesRow struct {
	TaskID       int64                `json:"task_id"`
	Title        string               `json:"title"`
	Board        string               `json:"board"`
	Goal         *mergesGoal          `json:"goal"`
	Author       string               `json:"author"`
	Reviewers    []board.MergeVerdict `json:"reviewers"`
	ApprovedAt   string               `json:"approved_at"`
	ApprovedHead string               `json:"approved_head"`
	Checking     bool                 `json:"checking,omitempty"` // git is still reading this row in the background (#24937): shown as "Checking…", placed on the next refresh
	Landed       mergesLanded         `json:"landed"`
	Release      mergesRelease        `json:"release"`
	NotFoundIn   string               `json:"not_found_in,omitempty"` // the newest release tag searched for the change that does not hold it (#25193); with ReleaseNote "not found in a release"
	ReleaseNote  string               `json:"release_note,omitempty"`
	RequestedBy  mergesRequester      `json:"requested_by"`
	Place        *int                 `json:"place"`                 // 1-based place in the queue; null for a task sent back
	Batch        *mergesBatchRef      `json:"batch"`                 // the batch it is in, with its tested head and run; null when in none
	Base         string               `json:"base"`                  // the commit it was submitted on, when the landing agent recorded it
	SentBack     *mergesSentBack      `json:"sent_back"`             // set when it was sent back out of the queue
	Stage        string               `json:"stage"`                 // the key of the furthest stage of the queue's list whose check says yes; "unknown" when git cannot say, "sent_back" when sent back
	StageValue   string               `json:"stage_value,omitempty"` // what the stage reached holds: the tag of an in_tag stage
	StageMarker  *board.MergeMarker   `json:"stage_marker,omitempty"`
	StageError   string               `json:"stage_error,omitempty"` // why the stage is unknown
	StageNote    string               `json:"stage_note,omitempty"`  // what the next stage waits on when that is not git: no release named, a release with no branch
	StageMatch   *mergesMatch         `json:"stage_match,omitempty"` // how the change was found on the branch of the stage reached
	Hold         *board.MergeHold     `json:"hold,omitempty"`        // a mover's hold on this item, with the reason
	Waiting      *mergesWaiting       `json:"waiting_on,omitempty"`  // what the row waits on, in words
	Shipped      bool                 `json:"shipped,omitempty"`     // its tagged release has only released or unknown rows
	taskCommits  []string             // the commits the landing agent recorded for the task
}

// mergesMatch says which answer found a change on a branch, in the order they are tried: its approved commit is an ancestor, a commit of the branch has the same patch (a rebase or cherry-pick), the
// task names the commit (the landing agent recorded it), or a commit carries the Coral-Task trailer (only when the queue turned that on). The last two are someone's word, so the row says whose.
type mergesMatch struct {
	Branch string `json:"branch"`
	How    string `json:"how"` // ancestor, same_patch, task_commit or trailer
	SHA    string `json:"sha,omitempty"`
}

// mergesStageCount is how many rows stand in one stage of the list; unknown and sent_back follow the list when a row is in them.
type mergesStageCount struct {
	Key   string `json:"key"`
	Word  string `json:"word"`
	Count int    `json:"count"`
}

// Merges answers GET /api/merges?queue=<id>: the queue's definition and its rows, from every team it covers. No queue exists until the Operator asks for one: then queue is null and queues empty. Without ?queue the
// oldest queue is read.
func (h *MergesHandler) Merges(w http.ResponseWriter, r *http.Request) {
	h.merges(w, r, false)
}

// queueEntries reads the complete stored queue for the shared queues API, rather
// than applying the Merges page's newest-approval cap and history filter.
func (h *MergesHandler) merges(w http.ResponseWriter, r *http.Request, queueEntries bool) {
	if routekit.RefuseNonOwner(w, r) { // the owner's alone through Coral Hub
		return
	}
	ctx0 := r.Context()
	queues, err := h.bs.ListMergeQueues(ctx0)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	list := make([]mergesQueueRef, 0, len(queues))
	for _, q := range queues {
		list = append(list, mergesQueueRef{ID: q.ID, Name: q.Name})
	}
	if len(queues) == 0 {
		routekit.WriteJSON(w, http.StatusOK, map[string]any{"queue": nil, "queues": list, "rows": []mergesRow{}, "releases": []mergesGroup{}, "next_version": "", "capped": false})
		return
	}
	q := &queues[0]
	if v := strings.TrimSpace(r.URL.Query().Get("queue")); v != "" {
		id, perr := strconv.ParseInt(v, 10, 64)
		q = nil
		for i := range queues {
			if perr == nil && queues[i].ID == id {
				q = &queues[i]
			}
		}
		if q == nil {
			routekit.WriteError(w, http.StatusNotFound, "not_found", "no such merge queue")
			return
		}
	}
	setup, cancelSetup := context.WithTimeout(ctx0, mergesSetupWait) // finding the repository and its newest release is a handful of git calls with a time of their own: the rows' budget is for the rows
	defer cancelSetup()
	ctx := setup
	repo, root, ref := h.repo(ctx, q)
	stages := q.EffectiveStages()
	checks := h.urlChecks(ctx, q, stages, repo, root)
	entries, err := h.bs.MergeEntriesOf(ctx0, q.ID)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	teams := h.teams(ctx, q, root)
	if queueEntries {
		seen := map[string]bool{}
		for _, team := range teams {
			seen[team] = true
		}
		for _, entry := range entries {
			if !seen[entry.Board] {
				teams = append(teams, entry.Board)
				seen[entry.Board] = true
			}
		}
	}
	var approved []board.ApprovedMerge
	capped := false
	for _, t := range teams {
		var got []board.ApprovedMerge
		var more bool
		var err error
		if queueEntries {
			got, err = h.bs.ApprovedMergesInQueue(ctx0, t, q.ID)
		} else {
			got, more, err = h.bs.ApprovedMerges(ctx0, t, MergesMaxRows)
		}
		if err != nil {
			routekit.ErrInternalServer(w, err.Error())
			return
		}
		approved = append(approved, got...)
		capped = capped || more
	}
	sort.SliceStable(approved, func(i, j int) bool { return approved[i].ApprovedAt > approved[j].ApprovedAt })
	if !queueEntries && len(approved) > MergesMaxRows {
		approved, capped = approved[:MergesMaxRows], true
	}
	next, since := "", ""
	var sinceTime time.Time
	if repo.Available {
		if t, err := landedcommits.LatestRelease(ctx, root); err == nil {
			next = landedcommits.NextVersion(t)
			if tt, terr := landedcommits.ReleaseTime(ctx, root, t); terr == nil {
				since, sinceTime = t, tt
			}
		}
	}

	ctx, cancel := context.WithTimeout(ctx0, h.wait) // from here the rows are read, in the time one request gives them
	defer cancel()
	// Only what was approved after the newest release tag is shown (the Operator, #24759): older approvals are history, so no git search runs for them and a page of them cannot time out. A row the Operator
	// or the landing agent has acted on (a batch, a place, a send-back) stays whatever its age.
	hidden := 0
	notFound := map[lostKey]string{}
	shipped := map[lostKey]string{} // what the release labelling recorded: a tag that holds the task by patch, mark-landed or trailer as well as by ancestry
	for _, m := range approved {
		if _, ok := notFound[lostKey{m.Board, 0}]; ok {
			continue
		}
		notFound[lostKey{m.Board, 0}] = ""
		if sh, err := h.bs.ShippedTasks(ctx0, m.Board); err == nil {
			for id, rel := range sh {
				shipped[lostKey{m.Board, id}] = rel
			}
		}
		if l, err := h.bs.NotFoundTasks(ctx0, m.Board); err == nil {
			for id, rel := range l {
				notFound[lostKey{m.Board, id}] = rel
			}
		}
	}
	if !queueEntries && !sinceTime.IsZero() {
		touched := map[int64]bool{}
		for _, e := range entries {
			touched[e.TaskID] = true
		}
		for id, rel := range notFound { // an approval no release held stays in view until it ships or is sent back (#25193)
			if rel != "" {
				touched[id.id] = true
			}
		}
		kept := approved[:0:0]
		for _, m := range approved {
			if at, perr := time.Parse(time.RFC3339, m.ApprovedAt); perr == nil && at.Before(sinceTime) && !touched[m.TaskID] {
				hidden++
				continue
			}
			kept = append(kept, m)
		}
		approved = kept
	}
	batches, err := h.bs.MergeBatchesOf(ctx0, q.ID)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	byTask := map[int64]board.MergeEntry{}
	for _, e := range entries {
		byTask[e.TaskID] = e
	}
	byNumber := map[int]board.MergeBatch{}
	for _, b := range batches {
		byNumber[b.Number] = b
	}
	tags := map[string]bool{} // the release tags that exist: a planned release that is tagged is no longer planned
	if repo.Available {
		if list, terr := landedcommits.ReleaseTags(ctx, root); terr == nil {
			for _, t := range list {
				tags[t] = true
			}
		}
	}
	rows := make([]mergesRow, 0, len(approved))
	have := map[int64]bool{}
	for _, m := range approved {
		have[m.TaskID] = true
		row := mergesRow{TaskID: m.TaskID, Title: m.Title, Board: m.Board, Author: m.Author, Reviewers: m.Reviewers, ApprovedAt: m.ApprovedAt, ApprovedHead: m.Head,
			RequestedBy: requester(m.CreatedBy), taskCommits: m.TaskCommits}
		if row.Reviewers == nil {
			row.Reviewers = []board.MergeVerdict{}
		}
		if m.GoalID != 0 {
			row.Goal = &mergesGoal{ID: m.GoalID, Title: m.GoalTitle}
		}
		if e, ok := byTask[m.TaskID]; ok {
			applyEntry(&row, e, byNumber, m.ApprovedAt)
			if row.Batch != nil && row.Batch.Release != "" && row.Batch.Branch == "" && q.Definition.ReleaseBranch != "" {
				row.Batch.Branch = strings.ReplaceAll(q.Definition.ReleaseBranch, "{version}", row.Batch.Release)
				row.Batch.BranchBy = "queue rule"
			}
		}
		h.classify(ctx, &row, repo, root, ref, next)
		// A missing approved SHA can be a re-pick: an explicit task reference on main supplies its replacement.
		if row.Landed.Error == landedcommits.ErrNoCommit.Error() {
			if sha, err := h.git.TaskCommit(ctx, root, ref, row.Board, row.TaskID); err == nil && sha != "" {
				row.Landed = mergesLanded{State: landedcommits.Yes, AsSHA: sha}
				row.StageMatch = &mergesMatch{Branch: repo.Branch, How: "task_reference", SHA: sha}
				row.Checking = false
				if tag, err := h.git.ReleaseOf(ctx, root, sha); err == nil && tag != "" {
					row.Release = mergesRelease{State: "released", Version: tag}
				} else if err == nil {
					row.Release = mergesRelease{State: "next", Version: next}
				} else {
					row.Release = mergesRelease{State: "unknown"}
					row.Landed.Error = err.Error()
					row.Checking = errors.Is(err, landedcommits.ErrChecking)
				}
			}
		}
		h.settleRelease(ctx, &row, shipped[lostKey{m.Board, m.TaskID}], tags, root)
		if rel := notFound[lostKey{m.Board, m.TaskID}]; rel != "" && row.Release.State != "released" {
			row.NotFoundIn, row.ReleaseNote = rel, "not found in a release"
		}
		h.placeStage(ctx, &row, stages, q, repo, root, ref, checks)
		rows = append(rows, row)
	}
	// tasks sent back out of the queue are no longer approved; the record is what lists them, and only the teams the queue covers
	var backIDs []int64
	for _, e := range entries {
		if e.SentBack && !have[e.TaskID] && slices.Contains(teams, e.Board) && (queueEntries || len(backIDs) < MergesMaxSentBack) {
			backIDs = append(backIDs, e.TaskID)
		}
	}
	if len(backIDs) > 0 {
		briefs, err := h.bs.MergeTaskBriefs(ctx0, backIDs)
		if err != nil {
			routekit.ErrInternalServer(w, err.Error())
			return
		}
		for _, id := range backIDs {
			t, ok := briefs[id]
			if !ok {
				continue
			}
			row := mergesRow{TaskID: id, Title: t.Title, Board: t.Board, Author: t.Author, Reviewers: []board.MergeVerdict{}, RequestedBy: requester(t.CreatedBy),
				Landed: mergesLanded{State: landedcommits.No}, Release: mergesRelease{State: "none"}}
			if t.GoalID != 0 {
				row.Goal = &mergesGoal{ID: t.GoalID, Title: t.GoalTitle}
			}
			applyEntry(&row, byTask[id], byNumber, "")
			row.Stage = "sent_back"
			rows = append(rows, row)
		}
	}
	holds, herr := h.bs.MergeHolds(ctx0, q.ID)
	recs, oerr := h.bs.MergeStageOKs(ctx0, q.ID)
	if herr != nil || oerr != nil {
		routekit.ErrInternalServer(w, "could not read the holds and OKs")
		return
	}
	bases, okByKey := batchBases(rows), okIndex(recs)
	for i := range rows {
		placeWaiting(&rows[i], stages, holds, okByKey, bases, repo.Branch)
	}
	markShipped(rows, tags)
	setPlaces(rows, byTask)
	queued := make([]mergesRow, 0, len(rows))
	for _, r := range rows {
		if r.SentBack == nil {
			queued = append(queued, r)
		}
	}
	batches = confirmBatches(rows, batches)
	for i := range batches { // what Coral found missing from a release tag shows on the batch's row when nobody wrote a note (#25153)
		if batches[i].Note == "" {
			batches[i].Note = h.lacksNote(batches[i].ID)
		}
	}
	if batches == nil {
		batches = []board.MergeBatch{}
	}
	if len(batches) > MergesMaxBatches {
		batches = batches[len(batches)-MergesMaxBatches:]
	}
	view := mergesQueue{MergeQueue: *q, Repository: repo, CoveredTeams: teams, Batches: batches, Stages: stages, URLChecks: checks}
	oks := h.withButtons(ctx0, okAsks(stages, recs, rows, bases))
	counts, groups := stageCounts(stages, rows), mergesGroups(queued, stages)
	if cloud.Tunneled(r) { // through Coral Hub: the owner's view without the folder, git's own error text or an agent's unchecked line (merges_hub.go)
		view.Batches = slices.Clone(view.Batches)
		view.URLChecks = cloneChecks(view.URLChecks)
		h.forHub(&view, rows, oks)
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"queue": view, "queues": list, "stage_counts": counts,
		"next_version": next, "releases": groups, "stage_oks": oks, "rows": rows, "capped": capped, "hidden_before": since, "hidden": hidden})
}

// MergesMaxSentBack and MergesMaxBatches bound what the record adds to one read.
const (
	MergesMaxSentBack = 50
	MergesMaxBatches  = 50
)

func requester(createdBy string) mergesRequester {
	return mergesRequester{Name: createdBy, Operator: board.IsOperatorName(createdBy)}
}

func batchResult(state string) string {
	switch state {
	case "passed", "landed":
		return "pass"
	case "failed":
		return "fail"
	case "testing":
		return "testing"
	}
	return ""
}

// applyEntry puts the record's batch, base and sent-back onto a row. A send-back older than the task's latest approval is history: the task was approved again.
func applyEntry(row *mergesRow, e board.MergeEntry, byNumber map[int]board.MergeBatch, approvedAt string) {
	row.Base = e.Base
	if b, ok := byNumber[e.Batch]; ok && e.Batch > 0 {
		row.Batch = &mergesBatchRef{Number: b.Number, State: b.State, TestedHead: b.TestedHead, Run: b.Run, Release: b.Release, Branch: b.Branch, BranchBy: b.BranchBy, Result: batchResult(b.State), Note: b.Note}
	}
	if e.SentBack && (approvedAt == "" || e.SentBackAt >= approvedAt) {
		row.SentBack = &mergesSentBack{Reason: e.Reason, By: e.SentBackBy, At: e.SentBackAt}
		row.Batch = nil
	}
}

// setPlaces numbers the queued rows: those the landing agent ordered first, by their place, then the rest oldest approval first. A task sent back has no place.
func setPlaces(rows []mergesRow, byTask map[int64]board.MergeEntry) {
	var idx []int
	for i := range rows {
		if rows[i].SentBack == nil {
			idx = append(idx, i)
		}
	}
	sort.SliceStable(idx, func(a, b int) bool {
		ra, rb := rows[idx[a]], rows[idx[b]]
		pa, pb := byTask[ra.TaskID].Place, byTask[rb.TaskID].Place
		switch {
		case pa > 0 && pb > 0:
			return pa < pb
		case pa > 0 != (pb > 0):
			return pa > 0
		}
		if ra.ApprovedAt != rb.ApprovedAt {
			return ra.ApprovedAt < rb.ApprovedAt
		}
		return ra.TaskID < rb.TaskID
	})
	for n, i := range idx {
		p := n + 1
		rows[i].Place = &p
	}
}

type mergesQueueRef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// mergesQueue is the queue as the view reads it: its stored definition, the repository as git found it, and the teams whose approved tasks the rows come from.
type mergesQueue struct {
	board.MergeQueue
	Repository   mergesRepo         `json:"repository"`
	CoveredTeams []string           `json:"covered_teams"`
	Batches      []board.MergeBatch `json:"batches"`
	Stages       []board.MergeStage `json:"stages"`     // the stage list the queue reads with: its own, or the default template
	URLChecks    []*mergesURLCheck  `json:"url_checks"` // where each url stage's address stands (slice 13)
}

// teams are the teams whose approved tasks feed the queue: the ones it names, else every team with a live agent working in the queue's repository.
func (h *MergesHandler) teams(ctx context.Context, q *board.MergeQueue, root string) []string {
	if len(q.Teams) > 0 {
		return q.Teams
	}
	if root == "" {
		return nil
	}
	seen := map[string]bool{}
	byDir := map[string]string{}
	var out []string
	if live, err := h.ss.GetAllLiveSessions(ctx); err == nil {
		for _, s := range live {
			if s.BoardName == nil || *s.BoardName == "" || s.WorkingDir == "" || seen[*s.BoardName] {
				continue
			}
			top, ok := byDir[s.WorkingDir]
			if !ok {
				top = gitutil.ResolveGitRoot(ctx, s.WorkingDir)
				byDir[s.WorkingDir] = top
			}
			if top == root {
				seen[*s.BoardName] = true
				out = append(out, *s.BoardName)
			}
		}
	}
	sort.Strings(out)
	return out
}

// repo finds the queue's repository and branch; a reason says why there is none.
func (h *MergesHandler) repo(ctx context.Context, q *board.MergeQueue) (repo mergesRepo, root, ref string) {
	if root = gitutil.ResolveGitRoot(ctx, q.Repo); root == "" {
		repo.Name, repo.Reason = filepath.Base(q.Repo), "the queue's folder is not in a git repository"
		return
	}
	repo.Name = filepath.Base(root)
	branch := q.Branch
	if branch == "" {
		branch = landedcommits.DefaultBranch(ctx, root)
	}
	if branch == "" {
		repo.Reason = "the repository has no main branch (origin/HEAD, main or master)"
		return
	}
	repo.Branch, repo.Available = branch, true
	ref = h.git.BranchRef(ctx, root, branch)
	return
}

// classify sets a row's landed and release from git, or says why it cannot.
func (h *MergesHandler) classify(ctx context.Context, row *mergesRow, repo mergesRepo, root, ref, next string) {
	if !repo.Available {
		row.Landed = mergesLanded{State: landedcommits.Unknown, Error: repo.Reason}
		row.Release = mergesRelease{State: "unknown"}
		return
	}
	state, as, err := h.git.LandedAs(ctx, root, ref, row.ApprovedHead)
	row.Landed = mergesLanded{State: state, AsSHA: as}
	if errors.Is(err, landedcommits.ErrChecking) { // out of time for this row: a background pass reads it, the next refresh shows it (#24937)
		row.Checking, row.Landed.Error = true, landedcommits.CheckingText
	} else if err != nil {
		row.Landed.Error = err.Error()
	}
	switch state {
	case landedcommits.No:
		row.Release = mergesRelease{State: "none"}
	case landedcommits.Yes:
		if as == "" { // the change is on the branch under a commit not found: which release holds it cannot be said
			row.Release = mergesRelease{State: "unknown"}
			return
		}
		if set, ok := h.git.Unreleased(ctx, root, ref); ok && set[strings.ToLower(as)] { // after the newest tag: no release holds it, said once for every row
			row.Release = mergesRelease{State: "next", Version: next}
			return
		}
		tag, rerr := h.git.ReleaseOf(ctx, root, as)
		switch {
		case rerr != nil:
			row.Release = mergesRelease{State: "unknown"}
			row.Checking = row.Checking || errors.Is(rerr, landedcommits.ErrChecking)
		case tag != "":
			row.Release = mergesRelease{State: "released", Version: tag}
		default:
			row.Release = mergesRelease{State: "next", Version: next}
		}
	default:
		row.Release = mergesRelease{State: "unknown"}
	}
}

// placeStage sets the row's stage: the last stage whose check says yes. Tag
// membership is independent of landing on main. A check git cannot answer makes
// the row unknown; the first stage, approved, is always reached.
func (h *MergesHandler) placeStage(ctx context.Context, row *mergesRow, stages []board.MergeStage, q *board.MergeQueue, repo mergesRepo, root, ref string, checks []*mergesURLCheck) {
	row.Stage = stages[0].Key
	if !repo.Available {
		row.Stage, row.StageError = "unknown", repo.Reason
		return
	}
	prev := stages[0].Key
	tagHeads := []string{row.ApprovedHead}
	if row.Landed.AsSHA != "" {
		tagHeads = append(tagHeads, row.Landed.AsSHA)
	}
	if row.StageMatch != nil && row.StageMatch.SHA != "" {
		tagHeads = append(tagHeads, row.StageMatch.SHA)
	}
	for _, st := range stages[1:] {
		reached, value, why := "no", "", ""
		switch {
		case st.Reached == nil:
		case st.Reached.URL != "": // the service says what it runs (slice 13); a change that has not reached the stage before cannot be there, so only such a row asks
			if row.Stage == prev {
				var c *mergesURLCheck
				for _, x := range checks {
					if x.Stage == st.Key {
						c = x
					}
				}
				reached, value, why = h.urlReached(ctx, c, root, row)
			}
		case st.Reached.Marker != "":
			if mk, exists := q.Definition.Markers[st.Reached.Marker]; exists {
				reached, why = markerReached(ctx, root, row.ApprovedHead, mk.Commit)
				if reached == "yes" {
					row.StageMarker = &mk
					value = mk.Ref
				}
			}
		case st.Reached.InTag == "": // on_branch
			branch, own := st.Reached.OnBranch, true
			if st.Reached.OnRelease { // the branch named for the item's release on its batch, never worked out
				own = false
				switch {
				case row.Batch == nil || row.Batch.Release == "":
					row.StageNote = "no release is named for it: put it in a batch with merges batch edit --release"
					continue
				case row.Batch.Branch == "":
					row.StageNote = "release " + row.Batch.Release + " has no branch: name it with merges batch edit --branch"
					continue
				}
				branch = row.Batch.Branch
				if !landedcommits.BranchExists(ctx, root, branch) {
					if ctx.Err() != nil { // out of time for git: it may well exist (task #26870), and the row is not left at an older stage
						row.Checking = true
						row.Stage, row.StageValue, row.StageError = "unknown", "", landedcommits.CheckingText
						return
					}
					row.StageNote = "branch " + branch + " does not exist yet"
					continue
				}
			}
			var known *mergesLanded
			if own && (branch == "" || branch == q.Branch || branch == repo.Branch) {
				known = &row.Landed
				if branch == "" {
					branch = repo.Branch
				}
			}
			state, m, werr := h.matchOnBranch(ctx, row, q, root, branch, known)
			reached, why = state, werr
			if state == landedcommits.Unknown && why == landedcommits.ErrNoCommit.Error() && row.StageMatch != nil {
				continue
			}
			if state == landedcommits.Yes {
				if st.Reached.OnRelease && row.Release.State == "unknown" {
					row.Release = mergesRelease{State: "planned", Version: row.Batch.Release}
				}
				row.StageMatch = m
				if m != nil && m.SHA != "" {
					tagHeads = append(tagHeads, m.SHA)
				}
			}
		default:
			// Tags can hold the release-branch match before main does. Read
			// that commit directly, including prereleases, rather than treating
			// classify's main-branch release group as the tag check.
			// Keep the approved and earlier branch matches: a later main
			// cherry-pick may have a different SHA with no tag of its own yet.
			var tag string
			var err error
			seen := map[string]bool{}
			for _, sha := range tagHeads {
				if seen[sha] {
					continue
				}
				seen[sha] = true
				tag, err = h.git.TagOf(ctx, root, sha, st.Reached.InTag)
				if tag != "" || errors.Is(err, landedcommits.ErrChecking) {
					break
				}
			}
			switch {
			case errors.Is(err, landedcommits.ErrChecking):
				row.Checking = true
				reached, why = landedcommits.Unknown, landedcommits.CheckingText
			case err != nil:
				reached, why = landedcommits.Unknown, err.Error()
			case tag != "":
				reached, value = landedcommits.Yes, tag
				if st.Reached.InTag == "v*" {
					row.Release = mergesRelease{State: "released", Version: tag}
					row.NotFoundIn, row.ReleaseNote = "", ""
				}
			case st.Reached.InTag == "v*" && row.Release.State == "released":
				// Explicit shipped records also prove release membership.
				reached, value = landedcommits.Yes, row.Release.Version
			}
		}
		if reached != landedcommits.Yes && reached != landedcommits.Unknown && ctx.Err() != nil && st.Reached != nil && st.Reached.URL == "" && st.Reached.Marker == "" {
			// A "no" from git's kept answers after this request's time is up is not a finished check (task #26870): the change may be further on than the answers say. The row says Checking; the next read places it.
			row.Checking = true
			reached, why = landedcommits.Unknown, landedcommits.CheckingText
		}
		switch reached {
		case landedcommits.Yes:
			row.Stage, row.StageValue = st.Key, value
			if st.Reached.Marker == "" {
				row.StageMarker = nil
			}
		case landedcommits.Unknown:
			row.Stage, row.StageValue, row.StageError = "unknown", "", why
			return
		}
		prev = st.Key
	}
}

// matchOnBranch finds the change on branch: its approved commit an ancestor, then a commit with the same patch, then the commit the task names, then (when the queue allows it) a Coral-Task trailer. known is
// the answer classify already read for the queue's own branch, which is the first two steps.
func (h *MergesHandler) matchOnBranch(ctx context.Context, row *mergesRow, q *board.MergeQueue, root, branch string, known *mergesLanded) (state string, m *mergesMatch, why string) {
	return h.matchOnRef(ctx, row, q, root, branch, h.git.BranchRef(ctx, root, branch), known)
}

// matchOnRef is matchOnBranch for a ref already worked out: a branch's, or a release tag's (#25153), where label names it in the answer.
func (h *MergesHandler) matchOnRef(ctx context.Context, row *mergesRow, q *board.MergeQueue, root, branch, ref string, known *mergesLanded) (state string, m *mergesMatch, why string) {
	var first mergesLanded
	if known != nil {
		first = *known
	} else {
		st, as, err := h.git.LandedAs(ctx, root, ref, row.ApprovedHead)
		first = mergesLanded{State: st, AsSHA: as}
		if errors.Is(err, landedcommits.ErrChecking) {
			row.Checking, first.Error = true, landedcommits.CheckingText
		} else if err != nil {
			first.Error = err.Error()
		}
	}
	if first.State == landedcommits.Yes {
		if row.StageMatch != nil && row.StageMatch.How == "task_reference" && row.StageMatch.SHA == first.AsSHA {
			return landedcommits.Yes, &mergesMatch{Branch: branch, How: "task_reference", SHA: first.AsSHA}, ""
		}
		how := "ancestor"
		if first.AsSHA != "" && first.AsSHA != row.ApprovedHead {
			how = "same_patch"
		}
		return landedcommits.Yes, &mergesMatch{Branch: branch, How: how, SHA: first.AsSHA}, ""
	}
	if first.Error == landedcommits.ErrNoCommit.Error() {
		if sha, err := h.git.TaskCommit(ctx, root, ref, row.Board, row.TaskID); err == nil && sha != "" {
			row.Checking = false
			return landedcommits.Yes, &mergesMatch{Branch: branch, How: "task_reference", SHA: sha}, ""
		}
	} else if first.State == landedcommits.No && first.Error == "" { // the approved commit is here but neither on the ref nor the same patch there (a pick or squash by hand): a commit whose subject names the task, never a trailer (#28241)
		if sha, err := h.git.TaskCommit(ctx, root, ref, "", row.TaskID); err == nil && sha != "" {
			return landedcommits.Yes, &mergesMatch{Branch: branch, How: "task_reference", SHA: sha}, ""
		}
	}
	for _, c := range row.taskCommits {
		if st, _, _ := h.git.LandedAs(ctx, root, ref, c); st == landedcommits.Yes {
			return landedcommits.Yes, &mergesMatch{Branch: branch, How: "task_commit", SHA: c}, ""
		}
	}
	if sha, err := h.git.PickedFrom(ctx, root, ref, append([]string{row.ApprovedHead}, row.taskCommits...)); err == nil && sha != "" { // a "git cherry-pick -x" of the change whose patch differs (a resolved conflict): git's own record of where it came from, shown as the task's commit being named (#26084)
		return landedcommits.Yes, &mergesMatch{Branch: branch, How: "task_commit", SHA: sha}, ""
	}
	if q.Definition.MatchTrailer {
		if sha, err := h.git.TrailerCommit(ctx, root, ref, row.Board+"#"+strconv.FormatInt(row.TaskID, 10)); err == nil && sha != "" {
			return landedcommits.Yes, &mergesMatch{Branch: branch, How: "trailer", SHA: sha}, ""
		}
	}
	return first.State, nil, first.Error
}

// stageCounts counts the rows per stage of the list, in its order, then unknown and sent_back when any row is there.
func stageCounts(stages []board.MergeStage, rows []mergesRow) []mergesStageCount {
	n := map[string]int{}
	for _, r := range rows {
		n[r.Stage]++
	}
	out := make([]mergesStageCount, 0, len(stages)+2)
	for _, st := range stages {
		out = append(out, mergesStageCount{Key: st.Key, Word: st.Word, Count: n[st.Key]})
	}
	for _, extra := range []struct{ key, word string }{{"unknown", "Unknown"}, {"sent_back", "Sent back"}} {
		if n[extra.key] > 0 {
			out = append(out, mergesStageCount{Key: extra.key, Word: extra.word, Count: n[extra.key]})
		}
	}
	return out
}

// settleRelease decides the release group of a row (#25225). A task a tag holds, by ancestry, patch, mark-landed or trailer (shipped, the release the labelling recorded), or that sits in a landed batch of a release
// that is tagged, shows Released in that tag. A release whose tag exists is never "planned": a row of its batch that no tag holds says "not found in a release". Only a release with no tag yet is planned.
func (h *MergesHandler) settleRelease(ctx context.Context, row *mergesRow, shipped string, tags map[string]bool, root string) {
	if row.SentBack != nil || row.Release.State == "released" {
		return
	}
	if shipped != "" {
		row.Release = mergesRelease{State: "released", Version: shipped}
		return
	}
	if row.Batch == nil || row.Batch.Release == "" {
		return
	}
	rel := row.Batch.Release
	if !tags[rel] {
		planRelease(row)
		return
	}
	if row.Batch.State == "landed" || row.Batch.State == "recorded" {
		row.Release = mergesRelease{State: "released", Version: rel}
		return
	}
	row.NotFoundIn, row.ReleaseNote = rel, "not found in a release"
}

// planRelease puts a row of a batch with a planned release under that release while git has no tag for it: a change waiting, or on the branch and not yet tagged. A tag that holds the change wins, the
// planned release's own or another (#24671); a change git cannot place stays unknown.
func planRelease(row *mergesRow) {
	if row.Batch == nil || row.Batch.Release == "" || row.SentBack != nil {
		return
	}
	if st := row.Release.State; st == "none" || st == "next" {
		row.Release = mergesRelease{State: "planned", Version: row.Batch.Release}
	}
}

// mergesGroups counts the rows by release group, in display order: planned (newest first), next, released newest first, none, unknown.
func mergesGroups(rows []mergesRow, stages []board.MergeStage) []mergesGroup {
	count := map[string]*mergesGroup{}
	var keys []string
	for _, r := range rows {
		k := r.Release.State + "\x00" + r.Release.Version
		g := count[k]
		if g == nil {
			g = &mergesGroup{State: r.Release.State, Version: r.Release.Version}
			count[k] = g
			keys = append(keys, k)
		}
		g.Count++
		g.Shipped = r.Shipped
	}
	rank := map[string]int{"planned": 0, "next": 1, "released": 2, "none": 3, "unknown": 4}
	out := make([]mergesGroup, 0, len(keys))
	for _, k := range keys {
		out = append(out, *count[k])
	}
	if stages != nil {
		for i := range out {
			var in []mergesRow
			for _, r := range rows {
				if r.Release.State == out[i].State && r.Release.Version == out[i].Version {
					in = append(in, r)
				}
			}
			out[i].StageCounts = stageCounts(stages, in)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if rank[out[i].State] != rank[out[j].State] {
			return rank[out[i].State] < rank[out[j].State]
		}
		return versionLess(out[j].Version, out[i].Version) // newest first
	})
	return out
}

func versionLess(a, b string) bool {
	pa, pb := versionParts(a), versionParts(b)
	for i := range pa {
		if pa[i] != pb[i] {
			return pa[i] < pb[i]
		}
	}
	return false
}

func versionParts(v string) [3]int {
	var p [3]int
	for i, s := range strings.SplitN(strings.TrimPrefix(v, "v"), ".", 3) {
		for _, c := range s {
			if c < '0' || c > '9' {
				break
			}
			p[i] = p[i]*10 + int(c-'0')
		}
	}
	return p
}

// confirmBatches shows a batch as landed only when git agrees: the landing agent records "landed", and until every task of the batch is on the branch (as git read it) the state is "recorded". The rows' batch
// state follows the same rule.
func confirmBatches(rows []mergesRow, batches []board.MergeBatch) []board.MergeBatch {
	landed := map[int64]bool{}
	for _, r := range rows {
		landed[r.TaskID] = r.Landed.State == landedcommits.Yes
	}
	recorded := map[int]bool{}
	for i := range batches {
		if batches[i].State != "landed" {
			continue
		}
		ok := len(batches[i].TaskIDs) > 0
		for _, t := range batches[i].TaskIDs {
			ok = ok && landed[t]
		}
		if !ok {
			batches[i].State = "recorded"
			recorded[batches[i].Number] = true
		}
	}
	for i := range rows {
		if b := rows[i].Batch; b != nil && b.State == "landed" && recorded[b.Number] {
			b.State = "recorded"
		}
	}
	return batches
}

// markShipped folds only a tag that exists and whose rows have all finished or cannot be placed.
func markShipped(rows []mergesRow, tags map[string]bool) {
	done := map[string]bool{}
	for _, r := range rows {
		v := r.Release.Version
		if v == "" && r.Batch != nil {
			v = r.Batch.Release
		}
		if _, ok := done[v]; !ok {
			done[v] = tags[v]
		}
		if r.Release.State != "released" && r.Stage != "unknown" {
			done[v] = false
		}
	}
	for i := range rows {
		r := &rows[i]
		v := r.Release.Version
		if v == "" && r.Batch != nil {
			v = r.Batch.Release
		}
		r.Shipped = done[v]
		if r.Shipped && r.Release.Version == "" {
			r.Release.Version = v
		}
	}
}

// Register mounts the merge queue's routes on r: the Merges view (#24502), the queue definitions (#24505), the batch record (#24581), holds (#24842), a stage's OK and the order.
func (h *MergesHandler) Register(r chi.Router) {
	r.Get("/api/merges", h.Merges)
	r.Get("/api/merges/queues", h.ListQueues)
	r.Get("/api/merges/queues/{id}", h.ShowQueue)
	r.Post("/api/merges/queues", h.CreateQueue)
	r.Patch("/api/merges/queues/{id}", h.EditQueue)
	r.Post("/api/merges/queues/{id}/batches", h.StartBatch)
	r.Post("/api/merges/queues/{id}/batches/{n}/tasks", h.AddToBatch)
	r.Patch("/api/merges/queues/{id}/batches/{n}", h.EditBatch)
	r.Post("/api/merges/queues/{id}/send-back", h.SendBack)
	r.Post("/api/merges/queues/{id}/markers", h.MarkStage)
	r.Post("/api/merges/queues/{id}/holds", h.HoldItem)
	r.Delete("/api/merges/queues/{id}/holds/{task}", h.ReleaseItem)
	r.Post("/api/merges/queues/{id}/oks", h.AskStageOK)
	r.Post("/api/merges/queues/{id}/order", h.Order)
}
