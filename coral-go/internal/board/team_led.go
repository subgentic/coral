package board

import "context"

// settingTeamLed marks a team that an ask or playbook started: its Orchestrator leads it on its own (the team-leading prompt) instead of talking its plan over with the Operator first (#25132). Stored
// as a board setting so a restart, a wake or a resume of the Orchestrator builds the same prompt.
const settingTeamLed = "team_led"

// SetTeamLed marks (or unmarks) the board as led by its Orchestrator on its own.
func (s *Store) SetTeamLed(ctx context.Context, project string, on bool) error {
	v := "false"
	if on {
		v = "true"
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_settings (project, key, value) VALUES (?, ?, ?)
		ON CONFLICT (project, key) DO UPDATE SET value = excluded.value`, project, settingTeamLed, v)
	return err
}

// TeamLed reports whether the board's team is led by its Orchestrator on its own. A setting that cannot be read is "no": the team then keeps the interactive prompt.
func (s *Store) TeamLed(ctx context.Context, project string) bool {
	var v string
	if err := s.db.GetContext(ctx, &v, `SELECT value FROM board_settings WHERE project = ? AND key = ?`, project, settingTeamLed); err != nil {
		return false
	}
	return v == "true"
}
