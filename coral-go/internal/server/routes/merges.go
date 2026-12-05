package routes

import (
	"context"
	"github.com/subgentic/coral/internal/gitutil"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/landedcommits"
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
}

// NewMergesHandler is the handler over the board and session stores.
func NewMergesHandler(bs *board.Store, ss *store.SessionStore) *MergesHandler {
	return &MergesHandler{bs: bs, ss: ss, wait: 4 * time.Second}
}

// MergesMaxRows is the most approved tasks one read returns, newest approval first.
const MergesMaxRows = 200

type mergesRepo struct {
	Name      string `json:"name"`
	Branch    string `json:"branch"`
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
}

type mergesGroup struct {
	State   string `json:"state"` // next, released or none
	Version string `json:"version"`
	Count   int    `json:"count"`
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

type mergesRelease struct {
	State   string `json:"state"` // released, next, none or unknown
	Version string `json:"version,omitempty"`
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
	Landed       mergesLanded         `json:"landed"`
	Release      mergesRelease        `json:"release"`
}

// Merges answers GET /api/merges?queue=<id>: the queue's definition and its rows, from every team it covers. No queue exists until the Operator asks for one: then queue is null and queues empty. Without ?queue the
// oldest queue is read.
func (h *MergesHandler) Merges(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // the owner's alone through Coral Hub
		return
	}
	ctx0 := r.Context()
	queues, err := h.bs.ListMergeQueues(ctx0)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	list := make([]mergesQueueRef, 0, len(queues))
	for _, q := range queues {
		list = append(list, mergesQueueRef{ID: q.ID, Name: q.Name})
	}
	if len(queues) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"queue": nil, "queues": list, "rows": []mergesRow{}, "releases": []mergesGroup{}, "next_version": "", "capped": false})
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
			writeError(w, http.StatusNotFound, "not_found", "no such merge queue")
			return
		}
	}
	ctx, cancel := context.WithTimeout(ctx0, h.wait)
	defer cancel()
	repo, root, ref := h.repo(ctx, q)
	teams := h.teams(ctx, q, root)
	var approved []board.ApprovedMerge
	capped := false
	for _, t := range teams {
		got, more, err := h.bs.ApprovedMerges(ctx0, t, MergesMaxRows)
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		approved = append(approved, got...)
		capped = capped || more
	}
	sort.SliceStable(approved, func(i, j int) bool { return approved[i].ApprovedAt > approved[j].ApprovedAt })
	if len(approved) > MergesMaxRows {
		approved, capped = approved[:MergesMaxRows], true
	}
	next := ""
	if repo.Available {
		if t, err := landedcommits.LatestRelease(ctx, root); err == nil {
			next = landedcommits.NextVersion(t)
		}
	}
	rows := make([]mergesRow, 0, len(approved))
	for _, m := range approved {
		row := mergesRow{TaskID: m.TaskID, Title: m.Title, Board: m.Board, Author: m.Author, Reviewers: m.Reviewers, ApprovedAt: m.ApprovedAt, ApprovedHead: m.Head}
		if row.Reviewers == nil {
			row.Reviewers = []board.MergeVerdict{}
		}
		if m.GoalID != 0 {
			row.Goal = &mergesGoal{ID: m.GoalID, Title: m.GoalTitle}
		}
		h.classify(ctx, &row, repo, root, ref, next)
		rows = append(rows, row)
	}
	writeJSON(w, http.StatusOK, map[string]any{"queue": mergesQueue{MergeQueue: *q, Repository: repo, CoveredTeams: teams}, "queues": list,
		"next_version": next, "releases": mergesGroups(rows), "rows": rows, "capped": capped})
}

type mergesQueueRef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// mergesQueue is the queue as the view reads it: its stored definition, the repository as git found it, and the teams whose approved tasks the rows come from.
type mergesQueue struct {
	board.MergeQueue
	Repository   mergesRepo `json:"repository"`
	CoveredTeams []string   `json:"covered_teams"`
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
	ref = landedcommits.BranchRef(ctx, root, branch)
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
	if err != nil {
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
		tag, rerr := h.git.ReleaseOf(ctx, root, as)
		switch {
		case rerr != nil:
			row.Release = mergesRelease{State: "unknown"}
		case tag != "":
			row.Release = mergesRelease{State: "released", Version: tag}
		default:
			row.Release = mergesRelease{State: "next", Version: next}
		}
	default:
		row.Release = mergesRelease{State: "unknown"}
	}
}

// mergesGroups counts the rows by release group, in display order: next, released newest first, none, unknown.
func mergesGroups(rows []mergesRow) []mergesGroup {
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
	}
	rank := map[string]int{"next": 0, "released": 1, "none": 2, "unknown": 3}
	out := make([]mergesGroup, 0, len(keys))
	for _, k := range keys {
		out = append(out, *count[k])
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
