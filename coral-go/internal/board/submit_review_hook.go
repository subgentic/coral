package board

import "context"

// settingSubmitReviewHook is the board_settings key of a team's submit-review hook (#28424): the command line `coral-board task submit-review` runs on the agent's computer before it submits.
// It is its own key, not a field of the health settings, so the settings route's save cannot write it: only the hook's own Operator-only route does.
const settingSubmitReviewHook = "submit_review_hook"

// GetSubmitReviewHook is the team's hook command, "" for none. A read that fails is an error, never "none".
func (s *Store) GetSubmitReviewHook(ctx context.Context, project string) (string, error) {
	return s.boardSettingValue(ctx, project, settingSubmitReviewHook)
}

// SetSubmitReviewHook stores the team's hook command; "" removes it.
func (s *Store) SetSubmitReviewHook(ctx context.Context, project, command string) error {
	if command == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM board_settings WHERE project = ? AND key = ?`, project, settingSubmitReviewHook)
		return err
	}
	return s.SetBoardSetting(ctx, project, settingSubmitReviewHook, command)
}
