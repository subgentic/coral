package routes

import (
	"context"
	"encoding/json"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/playbook"
)

// applyPlaybookReview sets the team's own review settings from the playbook's review: block when the playbook starts the team (task #26306): review.required, default_reviewers, reviewer_pool and auto_delegate, as the
// team's settings (the same store write and the same clamping as the settings form and `health settings set`; a setting the file does not name is left as it was). The names were checked against the team's members first.
func (h *IntakeHandler) applyPlaybookReview(ctx context.Context, boardID string, rv *playbook.Review) error {
	if rv == nil {
		return nil
	}
	merged := h.bs.GetHealthSettings(ctx, boardID)
	patch := map[string]any{}
	if rv.Required != nil {
		merged.Review.Required = *rv.Required
		patch["review"] = map[string]any{"required": *rv.Required}
	}
	if rv.AutoDelegate != nil {
		merged.AutoDelegate.On = *rv.AutoDelegate
		patch["auto_delegate"] = map[string]any{"on": *rv.AutoDelegate}
	}
	if rv.ReviewersSet {
		merged.DefaultReviewers = rv.DefaultReviewers
		patch["default_reviewers"] = nonNil(rv.DefaultReviewers)
	}
	if rv.PoolSet {
		merged.ReviewerPool = rv.ReviewerPool
		patch["reviewer_pool"] = nonNil(rv.ReviewerPool)
	}
	raw, err := json.Marshal(patch)
	if err != nil {
		return err
	}
	merged = merged.Clamp()
	_, err = h.bs.UpdateBoardSettings(ctx, boardID, board.BoardSettingsUpdate{Health: &merged, HealthPatch: raw})
	return err
}

func nonNil(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}
