package board

import "context"

// PlaybookUse counts all recorded asks, not just the first page of the Asks UI.
type PlaybookUse struct {
	Count int    `db:"n"`
	Last  string `db:"last"`
}

// PlaybookUsage uses the stored file label across file edits. Repository labels
// predate this library and carry no repository path; callers must not assign a
// shared label's total to one of several files with that label.
func (s *Store) PlaybookUsage(ctx context.Context) (map[string]PlaybookUse, error) {
	var rows []struct {
		File string `db:"file"`
		PlaybookUse
	}
	err := s.reader().SelectContext(ctx, &rows, `SELECT playbook_file AS file, COUNT(*) AS n, MAX(created_at) AS last FROM board_intakes WHERE state != ? AND playbook_file != '' GROUP BY playbook_file`, IntakeStarting)
	out := map[string]PlaybookUse{}
	for _, r := range rows {
		out[r.File] = r.PlaybookUse
	}
	return out, err
}
