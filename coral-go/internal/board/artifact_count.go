package board

import (
	"context"
)

// TaskArtifactCounter gives the exact artifact count of each task of a board that has any: what the task page's Artifacts section lists (a task's results and the uploads linked to it, each stored object
// once, as the team's Artifacts list collapses them). The server sets it (SetTaskArtifactCounter); the store asks it wherever it sends artifact_count, so every list says the same number the section does.
type TaskArtifactCounter func(ctx context.Context, project string) map[int64]int

// SetTaskArtifactCounter sets the exact counter. Without one the count is what the task's own workflow holds.
func (s *Store) SetTaskArtifactCounter(c TaskArtifactCounter) {
	if c == nil {
		s.artifactCounter.Store(nil)
		return
	}
	s.artifactCounter.Store(&c)
}

// exactArtifactCounts is the counter's answer for the board, or false when none is set.
func (s *Store) exactArtifactCounts(ctx context.Context, project string) (map[int64]int, bool) {
	c := s.artifactCounter.Load()
	if c == nil {
		return nil, false
	}
	return (*c)(ctx, project), true
}

// applyExactArtifactCounts sets ArtifactCount of the whole rows from the exact counter, a board at a time (the rows may be of several boards); with no counter the rows keep their workflow count.
func (s *Store) applyExactArtifactCounts(ctx context.Context, tasks []Task) {
	if s.artifactCounter.Load() == nil || len(tasks) == 0 {
		return
	}
	boards := make([]string, len(tasks))
	for i := range tasks {
		boards[i] = tasks[i].BoardID
	}
	ctx = s.prepArtifactCounts(ctx, boards)
	byBoard := map[string]map[int64]int{}
	for i := range tasks {
		counts, seen := byBoard[tasks[i].BoardID]
		if !seen {
			counts, _ = s.exactArtifactCounts(ctx, tasks[i].BoardID)
			byBoard[tasks[i].BoardID] = counts
		}
		if counts != nil {
			tasks[i].ArtifactCount = counts[tasks[i].ID]
		}
	}
}

// TaskArtifactPrep lets the server read what the counter will need for several boards at once: it returns the context the per-board counter calls then use (task #26744). Optional.
type TaskArtifactPrep func(ctx context.Context, projects []string) context.Context

// SetTaskArtifactPrep sets the prefetch that goes with the counter.
func (s *Store) SetTaskArtifactPrep(p TaskArtifactPrep) {
	if p == nil {
		s.artifactPrep.Store(nil)
		return
	}
	s.artifactPrep.Store(&p)
}

// prepArtifactCounts is ctx made ready for the counter's calls for these boards (the distinct ones, in order); ctx itself when there is no prefetch or fewer than two boards.
func (s *Store) prepArtifactCounts(ctx context.Context, boards []string) context.Context {
	p := s.artifactPrep.Load()
	if p == nil || len(boards) < 2 {
		return ctx
	}
	seen := make(map[string]bool, len(boards))
	distinct := make([]string, 0, len(boards))
	for _, b := range boards {
		if !seen[b] {
			seen[b] = true
			distinct = append(distinct, b)
		}
	}
	return (*p)(ctx, distinct)
}
