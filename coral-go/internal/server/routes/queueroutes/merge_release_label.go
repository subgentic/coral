package queueroutes

import (
	"context"
	"errors"
	"log/slog"
	"sort"
	"strconv"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/landedcommits"
)

// The release label of a task, kept from git by the batch reconciler (task #25154, goal #378):
//   - "next" becomes the release of the open batch when the task is approved;
//   - a task a planner planned for a release that has an open batch joins that batch (the hand plan is the pick);
//   - a task whose change a release tag holds gets shipped_in: the first such tag, from git, never typed.
//
// A task planned for one release and shipped in another keeps both, so the views show "planned v2.1.33, shipped v2.1.34".

// labelReleases is the third stage of a reconciler pass for one queue. approved is what the teams have approved; branches maps a release to its branch.
func (h *MergesHandler) labelReleases(ctx context.Context, q *board.MergeQueue, rc recordCtx, root string, approved []board.ApprovedMerge, branches map[string]string, nt newestTags) {
	batches, err := h.bs.MergeBatchesOf(ctx, q.ID)
	if err != nil {
		return
	}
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
	// the release a "next" plan resolves to: the oldest release with a batch open now
	next := ""
	for _, b := range batches {
		if openBatch(b) && b.Release != "" && (next == "" || versionLess(b.Release, next)) {
			next = b.Release
		}
	}
	openOf := func(release string) *board.MergeBatch {
		for i := range batches {
			if batches[i].Release == release && openBatch(batches[i]) {
				return &batches[i]
			}
		}
		return nil
	}
	plans := map[string]map[int64]board.TaskPlan{}
	for _, m := range approved {
		if ctx.Err() != nil {
			return
		}
		if _, ok := plans[m.Board]; !ok {
			p, err := h.bs.TargetReleasesOf(ctx, m.Board)
			if err != nil {
				plans[m.Board] = map[int64]board.TaskPlan{}
			} else {
				plans[m.Board] = p
			}
		}
		plan := plans[m.Board][m.TaskID]
		shipped := h.bs.ShippedOf(ctx, m.Board, m.TaskID)
		if plan.Release == board.NextRelease && next != "" && shipped == "" {
			if err := h.bs.SetTargetRelease(ctx, m.Board, m.TaskID, next, mergeAutoWho); err == nil {
				plan = board.TaskPlan{Release: next, By: mergeAutoWho}
				h.announceRecordCtx(ctx, rc, "planned task #"+strconv.FormatInt(m.TaskID, 10)+" for "+next+": the release whose batch is open (it was planned for next)")
			}
		}
		if shipped == "" {
			h.findShipped(ctx, q, root, m, batches, entries)
			shipped = h.bs.ShippedOf(ctx, m.Board, m.TaskID)
		}
		if shipped == "" {
			if sentBack[m.TaskID] {
				_ = h.bs.ClearNotFound(ctx, m.Board, m.TaskID)
			} else {
				h.searchNewestTag(ctx, q, rc, root, m, nt)
				shipped = h.bs.ShippedOf(ctx, m.Board, m.TaskID)
			}
		}
		// a hand plan is the pick: an approved task planned for a release with an open batch joins it
		if shipped == "" && plan.Release != "" && plan.Release != board.NextRelease && m.Head != "" && !inBatch[m.TaskID] && !sentBack[m.TaskID] {
			if open := openOf(plan.Release); open != nil {
				if _, err := h.bs.AddToMergeBatch(ctx, q.ID, open.Number, []int64{m.TaskID}, "", mergeAutoWho); err != nil {
					if !errors.Is(err, board.ErrMergeRecordInvalid) {
						slog.Warn("[merges] a planned task was not added to its release batch", "queue", q.ID, "task", m.TaskID, "error", err)
					}
					continue
				}
				inBatch[m.TaskID] = true
				h.announceRecordCtx(board.WithSkipNotify(ctx), rc, "added task #"+strconv.FormatInt(m.TaskID, 10)+" to merge batch "+strconv.Itoa(open.Number)+" (it was planned for "+plan.Release+" by "+plan.By+")")
			}
		}
	}
}

// findShipped records the first release tag that holds a task's change. A tag that contains the approved commit (or one the landing agent recorded) says it by ancestry; a change that came onto the release as a pick is found by
// the same matcher the Merges view uses, on the tag of the release its batch is for. Git that cannot say yet records nothing.
func (h *MergesHandler) findShipped(ctx context.Context, q *board.MergeQueue, root string, m board.ApprovedMerge, batches []board.MergeBatch, entries []board.MergeEntry) {
	var tags []string
	for _, c := range append([]string{m.Head}, m.TaskCommits...) {
		if c == "" {
			continue
		}
		if tag, err := h.git.ReleaseOf(ctx, root, c); err == nil && tag != "" {
			tags = append(tags, tag)
		}
	}
	for _, e := range entries {
		if e.TaskID != m.TaskID || e.Batch == 0 {
			continue
		}
		for _, b := range batches {
			if b.Number != e.Batch || b.Release == "" {
				continue
			}
			ref, _, ok := landedcommits.TagRef(ctx, root, b.Release)
			if !ok {
				continue
			}
			row := &mergesRow{TaskID: m.TaskID, Board: m.Board, ApprovedHead: m.Head, taskCommits: m.TaskCommits}
			if state, _, _ := h.matchOnRef(ctx, row, q, root, b.Release, ref, nil); state == landedcommits.Yes {
				tags = append(tags, b.Release)
			}
		}
	}
	if len(tags) == 0 {
		return
	}
	sort.Slice(tags, func(i, j int) bool { return versionLess(tags[i], tags[j]) })
	if err := h.bs.RecordShipped(ctx, m.Board, m.TaskID, tags[0]); err != nil {
		slog.Warn("[merges] a task's release was not recorded", "task", m.TaskID, "error", err)
	}
}

// newestTags is the newest release tag, when it was made, and when the one before it was: what a task approved before it is searched for in (#25193).
type newestTags struct {
	latest string
	at     time.Time
	prevAt time.Time
}

func (h *MergesHandler) newestTags(ctx context.Context, root string) newestTags {
	tags, err := landedcommits.ReleaseTags(ctx, root)
	if err != nil || len(tags) == 0 {
		return newestTags{}
	}
	nt := newestTags{latest: tags[0]}
	if t, err := landedcommits.ReleaseTime(ctx, root, tags[0]); err == nil {
		nt.at = t
	} else {
		return newestTags{}
	}
	if len(tags) > 1 {
		if t, err := landedcommits.ReleaseTime(ctx, root, tags[1]); err == nil {
			nt.prevAt = t
		}
	}
	return nt
}

// searchNewestTag looks for an approved task's change in the newest release tag when the task was approved before it and no release has been recorded for it: the same matcher the Merges view uses (ancestor, same patch, the
// commits the landing agent recorded, the trailer). Found: shipped_in is recorded. Not found by any: the task is marked "not found in a release", and stays a candidate for the next open batch. A task is searched once per tag;
// only a task approved since the tag before the newest one is searched for the first time (older approvals are history, so a long backlog costs no git search).
func (h *MergesHandler) searchNewestTag(ctx context.Context, q *board.MergeQueue, rc recordCtx, root string, m board.ApprovedMerge, nt newestTags) {
	if nt.latest == "" || m.Head == "" {
		return
	}
	at, err := time.Parse(time.RFC3339, m.ApprovedAt)
	if err != nil || !at.Before(nt.at) {
		return // approved after the newest tag: the next tag is its first chance
	}
	lost, err := h.bs.NotFoundTasks(ctx, m.Board)
	if err != nil {
		return
	}
	had := lost[m.TaskID]
	if had == nt.latest || (had == "" && !nt.prevAt.IsZero() && at.Before(nt.prevAt)) {
		return
	}
	ref, _, ok := landedcommits.TagRef(ctx, root, nt.latest)
	if !ok {
		return
	}
	row := &mergesRow{TaskID: m.TaskID, Board: m.Board, ApprovedHead: m.Head, taskCommits: m.TaskCommits}
	switch state, _, _ := h.matchOnRef(ctx, row, q, root, nt.latest, ref, nil); state {
	case landedcommits.Yes:
		if err := h.bs.RecordShipped(ctx, m.Board, m.TaskID, nt.latest); err != nil {
			slog.Warn("[merges] a task's release was not recorded", "task", m.TaskID, "error", err)
		}
	case landedcommits.No:
		if err := h.bs.SetNotFound(ctx, m.Board, m.TaskID, nt.latest); err != nil {
			slog.Warn("[merges] a task was not marked as not found in a release", "task", m.TaskID, "error", err)
			return
		}
		if had == "" {
			h.announceRecordCtx(ctx, rc, "task #"+strconv.FormatInt(m.TaskID, 10)+" is not found in a release: "+nt.latest+" does not hold it (it waits for the next release batch)")
		}
	}
}
