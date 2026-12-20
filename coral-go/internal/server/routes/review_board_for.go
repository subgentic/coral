package routes

import (
	"context"
	"os"
	"path/filepath"

	"github.com/subgentic/coral/internal/safefs"
)

// reviewBoardFor is the board a review of file id goes to when the viewer named none: a file opened from a coral:// link has no team in its view, and its Send was greyed out with "This file
// has no team available to receive the review" though an agent of this Coral uploaded it (task #28198). Its upload records name the board: one board is that board; an uploader on no team makes
// it the no-team key (the uploader's session gets it, #21202). A board the viewer named, uploads on two boards, or no upload record here leave it as it was.
func (h *SessionsHandler) reviewBoardFor(ctx context.Context, id, b string) string {
	if b != "" || h.cfg == nil {
		return b
	}
	coralDir := h.cfg.CoralDir()
	sessions, err := os.ReadDir(filepath.Join(coralDir, "artifacts", "uploads"))
	if err != nil {
		return b
	}
	boards, noTeam := map[string]bool{}, false
	for _, s := range sessions {
		if !s.IsDir() || !safefs.IsSafeID(s.Name()) {
			continue
		}
		rec, held := readUploadRecord(coralDir, s.Name(), id)
		if !held {
			continue
		}
		ub := rec.Board
		if ub == "" {
			ub, _, _ = uploaderOf(s.Name())
		}
		if ub == "" {
			noTeam = true
		} else if validCommentBoard(ub) {
			boards[ub] = true
		}
	}
	if len(boards) == 1 && !noTeam {
		for one := range boards {
			return one
		}
	}
	if len(boards) == 0 && noTeam && h.boardHandler != nil {
		if _, ok := h.boardHandler.noTeamManagedArtifact(ctx, id); ok {
			return noTeamBoardID
		}
	}
	return b
}
