package board

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// A team's workflow steps (task #25149, design #25133 section 7): the playbook that started a team keeps its workflow: list on the intake row, and when the playbook is open (workflow_open) the team's Orchestrator
// edits the steps for its own team only. The playbook file is never changed, and no other team's steps are touched.

// ErrNoTeamWorkflow: the team was not started by a playbook with a workflow: list.
var ErrNoTeamWorkflow = errors.New("this team was not started by a playbook that has a workflow: list")

// ErrWorkflowChanged: the steps changed between the read and the write; read them again.
var ErrWorkflowChanged = errors.New("the team's steps changed while this was being made: read them again and retry")

// TeamWorkflow is the workflow of the playbook that started a team: Raw is the rules as stored (to write back only if unchanged).
type TeamWorkflow struct {
	IntakeID string
	Rules    PlaybookRules
	Raw      string
}

// TeamWorkflow reads the steps of the playbook that started project. ErrNoTeamWorkflow when there are none.
func (s *Store) TeamWorkflow(ctx context.Context, project string) (*TeamWorkflow, error) {
	var id, raw string
	row := s.reader().QueryRowContext(ctx, `SELECT id, rules FROM board_intakes WHERE board_id = ? AND state = ? AND rules != '' ORDER BY created_at, id LIMIT 1`, project, IntakeStarted)
	if err := row.Scan(&id, &raw); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNoTeamWorkflow
	} else if err != nil {
		return nil, err
	}
	tw := &TeamWorkflow{IntakeID: id, Raw: raw}
	if err := json.Unmarshal([]byte(raw), &tw.Rules); err != nil || tw.Rules.Workflow == "" {
		return nil, ErrNoTeamWorkflow
	}
	return tw, nil
}

// SetTeamWorkflow stores the team's new rules, only if its rules are still as read (ErrWorkflowChanged otherwise): two edits at once cannot overwrite each other.
func (s *Store) SetTeamWorkflow(ctx context.Context, tw *TeamWorkflow, now PlaybookRules) error {
	b, err := json.Marshal(now)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `UPDATE board_intakes SET rules = ?, updated_at = ? WHERE id = ? AND rules = ?`, string(b), nowUTC(), tw.IntakeID, tw.Raw)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrWorkflowChanged
	}
	return nil
}
