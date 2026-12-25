package board

import (
	"context"
	"strings"
	"time"
)

// What a server collaborator launched (task #28585). A collaborator may end or delete only a team or an agent that same collaborator started, so a launch leaves a row in operator_decisions
// (kind collab_launch, provenance hub_collaborator, decided_by the collaborator's id); the row is the owner's audit of the launch and the record the kill and delete check. kind is "session" (the session id)
// or "team" (the team's board name).
const collabLaunchKind = "collab_launch"

// RecordCollabLaunch notes that collaborator id started (kind, subject). An empty id or subject is not recorded.
func (s *Store) RecordCollabLaunch(ctx context.Context, id, kind, subject string) error {
	if id == "" || subject == "" || (kind != "session" && kind != "team" && kind != "worktree") {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO operator_decisions(board_id,kind,subject,round,asked_by,provenance,channel,value,answer,at,decided_by) VALUES('',?,?,'','','hub_collaborator','launch','','',?,?)`,
		collabLaunchKind, kind+":"+subject, time.Now().UTC().Format(time.RFC3339Nano), id)
	return err
}

// CollabLaunchedBy is the collaborator that started (kind, subject), "" when none did (the owner, an agent or an earlier Coral started it) and also "" when the record is ambiguous (more than one
// collaborator is recorded for the same name): the callers then refuse, so a missing or ambiguous record never lets a collaborator end something.
func (s *Store) CollabLaunchedBy(ctx context.Context, kind, subject string) (string, error) {
	var ids []string
	if err := s.reader().SelectContext(ctx, &ids, `SELECT DISTINCT decided_by FROM operator_decisions WHERE kind=? AND subject=?`, collabLaunchKind, kind+":"+subject); err != nil {
		return "", err
	}
	if len(ids) != 1 {
		return "", nil
	}
	return ids[0], nil
}

// CollabLaunchSubjects are the subjects of kind ("team" or "worktree") that collaborator id started, oldest first: the rows a per-person cap (task #29436) counts, which the caller then checks against the
// disk, so a row of something since removed is not counted.
func (s *Store) CollabLaunchSubjects(ctx context.Context, id, kind string) ([]string, error) {
	var subjects []string
	if err := s.reader().SelectContext(ctx, &subjects, `SELECT DISTINCT subject FROM operator_decisions WHERE kind=? AND decided_by=? AND subject LIKE ? ORDER BY subject`, collabLaunchKind, id, kind+":%"); err != nil {
		return nil, err
	}
	for i := range subjects {
		subjects[i] = strings.TrimPrefix(subjects[i], kind+":")
	}
	return subjects, nil
}
