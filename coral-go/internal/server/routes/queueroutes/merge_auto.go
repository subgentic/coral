package queueroutes

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/landedcommits"
)

// Release batches kept current from git (task #25153, goal #378): for a queue with a release_branch rule, Coral opens a batch when a release's branch appears, fills it with the approved tasks it finds on that branch,
// and closes it when the release's tag holds every task. Nothing here is typed by an agent, and a hand command always wins: a batch that has landed or failed, a task sent back and a task already in a batch are never touched.
// Landing itself stays read from git: the same matcher the Merges view uses (ancestor, same patch, the commits the landing agent recorded, the trailer) answers for the branch and for the tag.

// mergeAutoWho is the name Coral's own steps are recorded under (created_by, the board notice).
const mergeAutoWho = "Coral"

// mergeAutoEvery is how often the batches are brought up to date.
const mergeAutoEvery = time.Minute

// mergeAuto is the reconciler's state: one pass at a time, and the words a batch row shows for what its tag lacks.
type mergeAuto struct {
	mu     sync.Mutex // one pass at a time
	noteMu sync.Mutex
	lacks  map[int64]string // batch id -> "Coral: tag v2.1.33 lacks task #12, #14"
}

// LacksNote is what Coral last found missing from batch id's release tag ("" when nothing): the batch's row shows it when the batch has no note of its own.
func (h *MergesHandler) lacksNote(id int64) string {
	h.auto.noteMu.Lock()
	defer h.auto.noteMu.Unlock()
	return h.auto.lacks[id]
}

func (h *MergesHandler) setLacks(id int64, note string) {
	h.auto.noteMu.Lock()
	defer h.auto.noteMu.Unlock()
	if note == "" {
		delete(h.auto.lacks, id)
		return
	}
	if h.auto.lacks == nil {
		h.auto.lacks = map[int64]string{}
	}
	h.auto.lacks[id] = note
}

// RunBatchReconciler brings every queue's release batches up to date now and then, until ctx ends.
func (h *MergesHandler) RunBatchReconciler(ctx context.Context) {
	every := mergeAutoEvery
	if v, err := strconv.ParseFloat(os.Getenv("CORAL_MERGE_BATCH_SECONDS"), 64); err == nil && v >= 0.2 && v <= 3600 { // a private test Coral passes at once (#25155)
		every = time.Duration(v * float64(time.Second))
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		h.ReconcileBatches(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// ReconcileBatches is one pass over every queue that has a release_branch rule.
func (h *MergesHandler) ReconcileBatches(ctx context.Context) {
	h.auto.mu.Lock()
	defer h.auto.mu.Unlock()
	queues, err := h.bs.ListMergeQueues(ctx)
	if err != nil {
		return
	}
	for i := range queues {
		if queues[i].Definition.ReleaseBranch == "" || ctx.Err() != nil {
			continue
		}
		h.reconcileQueue(ctx, &queues[i])
	}
}

// openBatch is a batch Coral may still fill: it is building and nobody has tested, failed or landed it.
func openBatch(b board.MergeBatch) bool { return b.State == "building" }

// closable is a batch Coral may close when its tag holds every task: not one a person landed or failed.
func closable(b board.MergeBatch) bool {
	return b.State == "building" || b.State == "testing" || b.State == "passed"
}

func (h *MergesHandler) reconcileQueue(ctx context.Context, q *board.MergeQueue) {
	root := gitutil.ResolveGitRoot(ctx, q.Repo)
	if root == "" {
		return
	}
	rc := recordCtx{q: q, who: mergeAutoWho, teams: h.teams(ctx, q, root), admin: true}
	if len(rc.teams) == 0 {
		return
	}
	latest, _ := landedcommits.LatestRelease(ctx, root)
	branches := landedcommits.ReleaseBranches(ctx, root, q.Definition.ReleaseBranch)
	releases := make([]string, 0, len(branches))
	for v := range branches {
		releases = append(releases, v)
	}
	sort.Slice(releases, func(i, j int) bool { return versionLess(releases[i], releases[j]) })

	batches, err := h.bs.MergeBatchesOf(ctx, q.ID)
	if err != nil {
		return
	}
	// 1. Open: a release whose branch exists, that is newer than the newest tag and has no batch yet (a batch a person landed or failed is never replaced by a new one).
	for _, v := range releases {
		if latest != "" && !versionLess(latest, v) {
			continue // already released: its tag decides, not its branch
		}
		if slices.ContainsFunc(batches, func(b board.MergeBatch) bool { return b.Release == v }) {
			continue
		}
		b, err := h.bs.StartMergeBatch(ctx, q.ID, mergeAutoWho, "", v)
		if err != nil {
			slog.Warn("[merges] a release batch was not opened", "queue", q.ID, "release", v, "error", err)
			continue
		}
		if have, _ := h.bs.ReleaseBranchOf(ctx, q.ID, v); have == "" {
			_ = h.bs.SetMergeReleaseBranch(ctx, q.ID, v, branches[v], mergeAutoWho)
		}
		h.announceRecordCtx(ctx, rc, "opened merge batch "+strconv.Itoa(b.Number)+" for "+v+" because its branch "+branches[v]+" appeared")
		batches = append(batches, *b)
	}

	// 2. Fill: an approved task found on a release's branch goes to that release's open batch; the earliest release holding it takes it, and a task already in a batch or sent back is left.
	entries, err := h.bs.MergeEntriesOf(ctx, q.ID)
	if err != nil {
		return
	}
	inBatch, sentBack := map[int64]bool{}, map[int64]bool{}
	for _, e := range entries {
		if e.Batch != 0 {
			inBatch[e.TaskID] = true
		}
		if e.SentBack {
			sentBack[e.TaskID] = true
		}
	}
	var sinceTime time.Time
	if latest != "" {
		if t, err := landedcommits.ReleaseTime(ctx, root, latest); err == nil {
			sinceTime = t
		}
	}
	lost := map[string]map[int64]string{} // approved tasks no release held (#25193): they stay candidates for the next open batch until they ship or are sent back
	for _, t := range rc.teams {
		if l, err := h.bs.NotFoundTasks(ctx, t); err == nil {
			lost[t] = l
		}
	}
	var approved []board.ApprovedMerge
	for _, t := range rc.teams {
		got, _, err := h.bs.ApprovedMerges(ctx, t, MergesMaxRows)
		if err != nil {
			return
		}
		approved = append(approved, got...)
	}
	byTask := map[int64]board.ApprovedMerge{}
	for _, m := range approved {
		byTask[m.TaskID] = m
	}
	for _, v := range releases {
		var open *board.MergeBatch
		for i := range batches {
			if batches[i].Release == v && openBatch(batches[i]) {
				open = &batches[i]
			}
		}
		if open == nil || ctx.Err() != nil {
			continue
		}
		for _, m := range approved {
			if inBatch[m.TaskID] || sentBack[m.TaskID] || m.Head == "" {
				continue
			}
			if at, perr := time.Parse(time.RFC3339, m.ApprovedAt); perr == nil && !sinceTime.IsZero() && at.Before(sinceTime) && lost[m.Board][m.TaskID] == "" {
				continue // approved before the newest release: history, as the Merges view shows it (unless a release was searched for it and did not hold it: it waits for the next one, #25193)
			}
			row := &mergesRow{TaskID: m.TaskID, Board: m.Board, ApprovedHead: m.Head, taskCommits: m.TaskCommits}
			state, match, _ := h.matchOnRef(ctx, row, q, root, branches[v], h.git.BranchRef(ctx, root, branches[v]), nil)
			if state != landedcommits.Yes || match == nil {
				continue
			}
			if tag, err := h.git.ReleaseOf(ctx, root, match.SHA); err != nil || tag != "" {
				continue // in a release already (or git cannot say yet): not for this batch
			}
			if _, err := h.bs.AddToMergeBatch(ctx, q.ID, open.Number, []int64{m.TaskID}, "", mergeAutoWho); err != nil {
				if !errors.Is(err, board.ErrMergeRecordInvalid) {
					slog.Warn("[merges] a task was not added to its release batch", "queue", q.ID, "task", m.TaskID, "error", err)
				}
				continue
			}
			inBatch[m.TaskID] = true
			if had, _ := h.bs.TargetReleaseOf(ctx, m.Board, m.TaskID); had == "" { // Coral names the release a task rides in when nobody planned one (#25154)
				_ = h.bs.SetTargetRelease(ctx, m.Board, m.TaskID, v, mergeAutoWho)
			}
			h.announceRecordCtx(board.WithSkipNotify(ctx), rc, "added task #"+strconv.FormatInt(m.TaskID, 10)+" to merge batch "+strconv.Itoa(open.Number)+" (found on "+branches[v]+", "+matchWords(match.How)+")")
		}
	}

	// 3. Close: when the release's tag holds every task of a batch, the batch passed at the tag and landed; a batch with a task the tag lacks stays open and says which.
	batches, err = h.bs.MergeBatchesOf(ctx, q.ID)
	if err != nil {
		return
	}
	for _, b := range batches {
		if b.Release == "" || !closable(b) || len(b.TaskIDs) == 0 || ctx.Err() != nil {
			h.setLacks(b.ID, "")
			continue
		}
		ref, commit, ok := landedcommits.TagRef(ctx, root, b.Release)
		if !ok {
			h.setLacks(b.ID, "")
			continue
		}
		var lacking []string
		unknown := false
		for _, id := range b.TaskIDs {
			m, ok := byTask[id]
			if !ok || m.Head == "" {
				lacking = append(lacking, "#"+strconv.FormatInt(id, 10)+" (not approved now)")
				continue
			}
			row := &mergesRow{TaskID: m.TaskID, Board: m.Board, ApprovedHead: m.Head, taskCommits: m.TaskCommits}
			state, _, _ := h.matchOnRef(ctx, row, q, root, b.Release, ref, nil)
			switch state {
			case landedcommits.Yes:
			case landedcommits.No:
				lacking = append(lacking, "#"+strconv.FormatInt(id, 10))
			default:
				unknown = true
			}
		}
		if unknown { // git could not say yet: nothing is decided on a guess
			continue
		}
		if len(lacking) > 0 {
			h.setLacks(b.ID, "Coral: tag "+b.Release+" lacks task "+strings.Join(lacking, ", "))
			continue
		}
		h.setLacks(b.ID, "")
		pass, note := "pass", fmt.Sprintf("Coral closed it: tag %s (%s) holds all %d tasks", b.Release, shortSHA(commit), len(b.TaskIDs))
		if b.Note != "" {
			note = b.Note + " · " + note
		}
		if len(note) > 300 {
			note = note[:300]
		}
		if _, err := h.bs.SetMergeBatchResult(ctx, q.ID, b.Number, board.MergeBatchResult{Head: &commit, Result: &pass, Note: &note}); err != nil {
			slog.Warn("[merges] a release batch was not recorded as passed", "queue", q.ID, "batch", b.Number, "error", err)
			continue
		}
		if _, err := h.bs.MarkMergeBatchLanded(ctx, q.ID, b.Number); err != nil {
			slog.Warn("[merges] a release batch was not closed", "queue", q.ID, "batch", b.Number, "error", err)
			continue
		}
		h.announceRecordCtx(ctx, rc, "recorded merge batch "+strconv.Itoa(b.Number)+" as landed: tag "+b.Release+" holds all "+strconv.Itoa(len(b.TaskIDs))+" tasks (closed by Coral)")
	}
	h.labelReleases(ctx, q, rc, root, approved, branches, h.newestTags(ctx, root))
}

func shortSHA(s string) string {
	if len(s) > 10 {
		return s[:10]
	}
	return s
}

// matchWords says how a task was found on a branch, in words for the board notice.
func matchWords(how string) string {
	switch how {
	case "same_patch":
		return "the same patch under a new commit"
	case "task_commit":
		return "by the commit recorded for it"
	case "trailer":
		return "by its Coral-Task trailer"
	}
	return "its approved commit"
}
