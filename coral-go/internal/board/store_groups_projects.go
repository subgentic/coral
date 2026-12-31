// Groups, message deletion and projects (moved out of store.go, #4998; no behaviour change).

package board

import "context"

// AddToGroup adds a subscriber to a board group.
func (s *Store) AddToGroup(ctx context.Context, project, groupID, subscriberID string) error {
	s.unreadCounts.invalidate() // before and after, as for message deletes
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO board_groups (project, group_id, session_id, subscriber_id) VALUES (?, ?, ?, ?)
		 ON CONFLICT(project, group_id, session_id) DO NOTHING`,
		project, groupID, subscriberID, subscriberID)
	s.unreadCounts.invalidate()
	return err
}

// RemoveFromGroup removes a subscriber from a board group. Returns true if removed.
func (s *Store) RemoveFromGroup(ctx context.Context, project, groupID, subscriberID string) (bool, error) {
	s.unreadCounts.invalidate() // before and after, as for message deletes
	result, err := s.db.ExecContext(ctx,
		"DELETE FROM board_groups WHERE project = ? AND group_id = ? AND subscriber_id = ?",
		project, groupID, subscriberID)
	s.unreadCounts.invalidate()
	if err != nil {
		return false, err
	}
	n, _ := result.RowsAffected()
	return n > 0, nil
}

// ListGroupMembers returns subscriber_ids in a group.
func (s *Store) ListGroupMembers(ctx context.Context, project, groupID string) ([]string, error) {
	var members []string
	err := s.reader().SelectContext(ctx, &members,
		"SELECT subscriber_id FROM board_groups WHERE project = ? AND group_id = ? ORDER BY subscriber_id",
		project, groupID)
	if err != nil {
		return []string{}, nil
	}
	return members, nil
}

// ListGroups returns all groups for a project with member counts.
func (s *Store) ListGroups(ctx context.Context, project string) ([]GroupInfo, error) {
	var groups []GroupInfo
	err := s.reader().SelectContext(ctx, &groups,
		`SELECT group_id, COUNT(*) as member_count
		 FROM board_groups WHERE project = ?
		 GROUP BY group_id ORDER BY group_id`,
		project)
	if err != nil {
		return []GroupInfo{}, nil
	}
	return groups, nil
}

// DeleteMessage deletes a single message by ID.
// DeleteMessage deletes one message of a board: an id from another board deletes nothing
// (#3668, the board authorization audit's finding 1).
func (s *Store) DeleteMessage(ctx context.Context, project string, messageID int64) (bool, error) {
	s.unreadCounts.invalidate()
	// The index rows and the message go in one transaction: a delete that fails leaves the message indexed (before, the
	// rows went first and a failed delete left a message nobody could find by its mentions; Security's #4523 INFO).
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	forgetMentionTokens(ctx, tx, "id = ? AND project = ?", messageID, project)
	result, err := tx.ExecContext(ctx, "DELETE FROM board_messages WHERE id = ? AND project = ?", messageID, project)
	if err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	s.unreadCounts.invalidate()
	s.readSets.invalidate() // a deleted message would stay in a member's cached read set
	n, _ := result.RowsAffected()
	if n > 0 {
		s.NoteMessagesChanged(project) // a deleted message leaves an open Board panel now (task #25540)
	}
	return n > 0, nil
}

// listProjectsSQL is ListProjects' query. The message count and the list of boards that have messages come from board_message_counts (message_counts.go), not from a COUNT and a
// DISTINCT over every message (#9503).
const listProjectsSQL = `SELECT project,
		        COALESCE((SELECT b.created_at FROM boards b WHERE b.id = p.project), '') as created_at,
		        (SELECT COUNT(*) FROM board_subscribers s WHERE s.project = p.project AND s.is_active = 1) as subscriber_count,
		        COALESCE((SELECT n FROM board_message_counts c WHERE c.project = p.project), 0) as message_count,
		        (SELECT COUNT(*) FROM board_goals g WHERE g.board_id = p.project AND g.state IN ('proposed', 'active', 'blocked')) as goals_open,
		        COALESCE((SELECT seq FROM board_goal_meta gm WHERE gm.board_id = p.project), 0) as goals_seq
		 FROM (
		     SELECT DISTINCT project FROM board_subscribers WHERE is_active = 1
		     UNION
		     SELECT project FROM board_message_counts WHERE n > 0
		 ) p ORDER BY project`

// ListProjects returns all known projects with subscriber and message counts.
func (s *Store) ListProjects(ctx context.Context) ([]ProjectInfo, error) {
	var projects []ProjectInfo
	err := s.reader().SelectContext(ctx, &projects,
		listProjectsSQL)
	if err == nil {
		ids := make([]string, len(projects))
		for i := range projects {
			ids[i] = projects[i].Project
		}
		labels := s.BoardLabels(ctx, ids)
		archived, _ := s.ArchivedBoards(ctx) // a failed read lists no team as archived: nothing hides
		for i := range projects {
			projects[i].BoardLabel = labels[projects[i].Project]
			projects[i].BoardID = projects[i].Project
			if at, ok := archived[projects[i].Project]; ok {
				projects[i].Archived, projects[i].ArchivedAt = true, at
				_ = s.reader().GetContext(ctx, &projects[i].GoalsKept, `SELECT COUNT(*) FROM board_goals WHERE board_id = ?`, projects[i].Project) // a failed read leaves 0: the row says no count
			}
			projects[i].Goals = &GoalsBrief{Open: projects[i].GoalsOpen, Seq: projects[i].GoalsSeq}
		}
	}
	return projects, err
}

// EnrichedProject holds project info with timestamps and participant names.
type EnrichedProject struct {
	Project          string  `db:"project" json:"project"`
	BoardLabel       string  `db:"-" json:"board_label"` // the board's display name (#3536)
	SubscriberCount  int     `db:"subscriber_count" json:"subscriber_count"`
	MessageCount     int     `db:"message_count" json:"message_count"`
	FirstMessageAt   *string `db:"first_message_at" json:"first_message_at"`
	LastMessageAt    *string `db:"last_message_at" json:"last_message_at"`
	ParticipantNames *string `db:"participant_names" json:"participant_names"`
}

// ListProjectsEnriched returns board projects with timestamps, subscriber info, and participant names.
func (s *Store) ListProjectsEnriched(ctx context.Context) ([]EnrichedProject, error) {
	var projects []EnrichedProject
	err := s.reader().SelectContext(ctx, &projects,
		`SELECT
		     p.project,
		     (SELECT COUNT(*) FROM board_subscribers s WHERE s.project = p.project AND s.is_active = 1) as subscriber_count,
		     (SELECT COUNT(*) FROM board_messages m WHERE m.project = p.project) as message_count,
		     -- The first and last rows by id: a seek on (project, id) instead of
		     -- scanning every message's created_at. Messages are stamped at
		     -- insert, so id order is time order.
		     (SELECT created_at FROM board_messages m WHERE m.project = p.project ORDER BY m.id ASC LIMIT 1) as first_message_at,
		     (SELECT created_at FROM board_messages m WHERE m.project = p.project ORDER BY m.id DESC LIMIT 1) as last_message_at,
		     (SELECT GROUP_CONCAT(s.job_title, ', ')
		      FROM board_subscribers s WHERE s.project = p.project AND s.is_active = 1
		      ORDER BY s.subscribed_at, s.id LIMIT 5) as participant_names
		 FROM (
		     SELECT DISTINCT project FROM board_subscribers WHERE is_active = 1
		     UNION
		     SELECT DISTINCT project FROM board_messages
		 ) p
		 ORDER BY last_message_at DESC, p.project`)
	if err == nil {
		ids := make([]string, len(projects))
		for i := range projects {
			ids[i] = projects[i].Project
		}
		labels := s.BoardLabels(ctx, ids)
		for i := range projects {
			projects[i].BoardLabel = labels[projects[i].Project]
		}
	}
	return projects, err
}

// SearchMessages returns project names that have messages matching the query (LIKE search).
func (s *Store) SearchMessages(ctx context.Context, query string) ([]string, error) {
	var projects []string
	// Each board stops at its first match (#5354): a term that is common is found in the first rows of every board instead of scanning all of them.
	// The boards themselves are found by skipping through the (project, id) index, one seek per board, not by reading every row's entry.
	err := s.reader().SelectContext(ctx, &projects,
		`WITH RECURSIVE boards(project) AS (
		     SELECT MIN(project) FROM board_messages
		     UNION ALL
		     SELECT (SELECT MIN(project) FROM board_messages WHERE project > boards.project) FROM boards WHERE boards.project IS NOT NULL
		 )
		 SELECT b.project FROM boards b
		 WHERE b.project IS NOT NULL AND EXISTS (SELECT 1 FROM board_messages m WHERE m.project = b.project AND m.content LIKE ? COLLATE NOCASE)`,
		"%"+query+"%")
	if err != nil {
		return []string{}, nil
	}
	return projects, nil
}

// DeleteProject deletes a board entirely, in one transaction (#4966): its messages, subscribers, groups, reminders and waits, its tasks with everything
// that hangs off them (amendments, workflow data, dependency rules, ready notices, and the dependency links to and from them: a task on another
// board that was blocked by one of these is no longer blocked), its presets, working mode, settings (the pause, the health check, cross-team),
// health counters and items, and its row in the boards table. Two audit trails stay: hub_operator_actions (the Hub's record of what its operators did) and
// health_actions (what Coral's health rules did): a record of what happened is not part of the board. A board made again under the same name starts empty.
func (s *Store) DeleteProject(ctx context.Context, project string) error {
	_, err := s.deleteProject(ctx, project, false)
	return err
}

// DeleteProjectIfUnused is DeleteProject for a board whose only maker is taking it back (a team launch that started nobody, #5762): it
// deletes the board only when, in the same transaction, it holds no message, task, member, group, reminder or wait. A board that something else
// has used meanwhile (another launch, an agent that joined, a message posted) is kept, with what it holds. deleted says which.
func (s *Store) DeleteProjectIfUnused(ctx context.Context, project string) (deleted bool, err error) {
	return s.deleteProject(ctx, project, true)
}

func (s *Store) deleteProject(ctx context.Context, project string, onlyIfUnused bool) (bool, error) {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if onlyIfUnused {
		for _, table := range []struct{ name, col string }{{"board_messages", "project"}, {"board_tasks", "board_id"}, {"board_subscribers", "project"}, {"board_groups", "project"},
			{"board_reminders", "project"}, {"board_waits", "project"}, {"board_goals", "board_id"},
			{"board_goal_requests_in", "board_id"}, {"board_goal_requests_out", "board_id"}} {
			var n int
			if err := tx.GetContext(ctx, &n, "SELECT COUNT(*) FROM "+table.name+" WHERE "+table.col+" = ?", project); err != nil {
				return false, err
			}
			if n > 0 {
				return false, nil
			}
		}
	}
	s.unreadCounts.invalidate()
	forgetMentionTokens(ctx, tx, "project = ?", project)
	const mine = `(SELECT id FROM board_tasks WHERE board_id = ?)`
	for _, q := range []struct {
		sql  string
		args int // how many times the project is bound
	}{
		{"DELETE FROM agent_team_templates WHERE project = ?", 1},
		{"DELETE FROM task_versions WHERE task_id IN " + mine, 1},
		{"DELETE FROM task_amendments WHERE task_id IN " + mine, 1},
		{"DELETE FROM task_dependencies WHERE task_id IN " + mine + " OR blocked_by_task_id IN " + mine, 2},
		{"DELETE FROM task_workflows WHERE task_id IN " + mine, 1},
		{"DELETE FROM task_dependency_rules WHERE task_id IN " + mine + " OR upstream_id IN " + mine, 2},
		{"DELETE FROM task_ready_notifications WHERE task_id IN " + mine, 1},
		{"DELETE FROM board_pool_launches WHERE board_id = ?", 1},                                              // the launches a pool made for its tasks (Pools 4)
		{"DELETE FROM board_pool_notes WHERE task_id IN " + mine, 1},                                           // what the board said of a waiting task
		{"DELETE FROM board_task_last_pool WHERE task_id IN " + mine, 1},                                       // the pool a released task goes back to (#29022)
		{"DELETE FROM board_task_pools WHERE task_id IN " + mine, 1},                                           // the pool a waiting task was in (goal #474)
		{"DELETE FROM board_pool_pickups WHERE task_id IN " + mine, 1},                                         // the pool pickups of its tasks (task #29527)
		{"DELETE FROM board_pool_members WHERE pool_id IN (SELECT id FROM board_pools WHERE board_id = ?)", 1}, // the pools of the team and who is in them
		{"DELETE FROM board_pools WHERE board_id = ?", 1},
		{"DELETE FROM board_tasks WHERE board_id = ?", 1},
		{"DELETE FROM board_goals WHERE board_id = ?", 1},
		{"DELETE FROM board_proposals WHERE board_id = ?", 1},     // what agents asked to add goes with the team (#11389)
		{"DELETE FROM board_goal_images WHERE board_id = ?", 1},   // the pictures of a goal go with it (#11650)
		{"DELETE FROM board_field_uploads WHERE board_id = ?", 1}, // the memory of what was uploaded for the team's fields (#20750)
		{"DELETE FROM board_field_images WHERE board_id = ?", 1},  // the pictures of a task, a task reply and a file decision go with the team (#20731)
		{"DELETE FROM board_goal_task_moves WHERE board_id = ?", 1},
		{"DELETE FROM board_goal_events WHERE board_id = ?", 1}, // after the goals: deleting them writes goal_deleted events of their own (#7355)
		{"DELETE FROM board_goal_meta WHERE board_id = ?", 1},
		{"DELETE FROM board_rule_waivers WHERE board_id = ?", 1},    // the Operator's waivers go with the team (#24790)
		{"DELETE FROM task_operator_asks WHERE board_id = ?", 1},    // the sign-off questions of its tasks (#25148)
		{"DELETE FROM task_worktree_records WHERE board_id = ?", 1}, // the worktrees recorded for its tasks (#25146)
		{"DELETE FROM board_rule_warnings WHERE board_id = ?", 1},   // playbook rule warnings of the team's tasks go with them (#24681)
		// The intake row of an ask stays (it is the record, and the key that stops a re-post starting the ask twice) but loses the goal and the rules: a board made again under the name, with goal ids that repeat, must
		// not inherit the rules of a playbook it never ran.
		{"UPDATE board_intakes SET rules = '', goal_id = 0 WHERE board_id = ?", 1},
		// A goal request holds another team's text and names both teams: it goes with either of them, so a board made again under the name inherits none (the same class as #7357's events).
		{"DELETE FROM board_goal_requests_in WHERE board_id = ? OR (from_server = '' AND from_board = ?)", 2},
		{"DELETE FROM board_goal_requests_out WHERE board_id = ? OR (to_server = '' AND to_board = ?)", 2},
		{"DELETE FROM operator_auth_items WHERE request_id IN (SELECT id FROM operator_auth_requests WHERE board_id = ?)", 1}, // a team's authorization requests go with it (#30181); items first
		{"DELETE FROM operator_auth_requests WHERE board_id = ?", 1},
		{"DELETE FROM board_asks WHERE project = ?", 1},
		{"DELETE FROM board_replies WHERE project = ?", 1},
		{"DELETE FROM board_clashes WHERE project = ?", 1},            // the clashes filed on a board go with it (#11457)
		{"DELETE FROM board_orch_grant WHERE project = ?", 1},         // the grant to a board's orchestrator and its log go with the board (#11432)
		{"DELETE FROM board_orch_seat_identity WHERE project = ?", 1}, // who the grant's seat is goes with the grant (#28698)
		{"DELETE FROM board_lifecycle_log WHERE project = ?", 1},
		{"DELETE FROM board_team_child WHERE child = ? OR parent = ?", 2}, // who started it, and the teams it started (#27311): a team made again under the name has no parent
		{"DELETE FROM member_grant WHERE board_id = ?", 1},                // a Hub person's access goes with the team: a board made again under the name inherits none (#20387); the audit rows stay
		{"DELETE FROM board_ask_closed WHERE project = ?", 1},             // a question closed by hand goes with its board (#11417)
		{"DELETE FROM board_ask_submissions WHERE project = ?", 1},        // and the submission ids of typed answers (#29712)
		{"DELETE FROM board_opening_ask WHERE project = ?", 1},            // the first-goal marker goes with its board (#19170)
		{"DELETE FROM board_ask_reopened WHERE project = ?", 1},           // and a question the Operator reopened (#15792)
		{"DELETE FROM board_ask_links WHERE project = ?", 1},              // and the links between questions that are the same (#17738)
		{"DELETE FROM board_ask_buttons WHERE project = ?", 1},            // and the buttons an agent declared on a question (#11643)
		{"DELETE FROM board_ask_task_snapshots WHERE project = ?", 1},
		{"DELETE FROM board_ask_subjects WHERE project = ?", 1},  // and the goal and task a question named (#12164)
		{"DELETE FROM artifact_tags WHERE board_id = ?", 1},      // a board made again under the name inherits none of its tags
		{"DELETE FROM artifact_questions WHERE board_id = ?", 1}, // nor its review questions
		{"DELETE FROM artifact_decided_questions WHERE board_id = ?", 1},
		{"DELETE FROM artifact_kinds WHERE board_id = ?", 1},       // nor the kinds of its files (#12144)
		{"DELETE FROM team_workers WHERE board_id = ?", 1},         // the workers it approved (#21467)
		{"DELETE FROM task_steps WHERE board_id = ?", 1},           // its tasks' steps (#25366)
		{"DELETE FROM record_actors WHERE board_id = ?", 1},        // who made its task edits, verdicts and decisions (#25364); a session's inputs (board "") are not a board's
		{"DELETE FROM task_target_release WHERE board_id = ?", 1},  // a task's planned release (#25154)
		{"DELETE FROM task_shipped WHERE board_id = ?", 1},         // and the release git found it in
		{"DELETE FROM task_release_lost WHERE board_id = ?", 1},    // and a task no release held (#25193)
		{"DELETE FROM merge_entries WHERE board_id = ?", 1},        // what a merge queue recorded of its tasks (#24581)
		{"DELETE FROM glossary_words WHERE project = ?", 1},        // its glossary, and
		{"DELETE FROM glossary_seeded WHERE project = ?", 1},       // the mark that it was seeded: a board made again gets the starter words again
		{"DELETE FROM worker_launches WHERE board_id = ?", 1},      // and which of them started which agent
		{"DELETE FROM artifact_task_chains WHERE board_id = ?", 1}, // nor the latest file of a task chain
		{"DELETE FROM artifact_task_files WHERE board_id = ?", 1},  // nor a task's open file of each name (#15159)
		{"DELETE FROM artifact_reviews WHERE board_id = ?", 1},     // nor the decisions on its artifacts (#136584)
		{"DELETE FROM artifact_review_sent WHERE board_id = ?", 1}, // nor when its files were sent for review (#13231)
		{"DELETE FROM artifact_saved_at WHERE board_id = ?", 1},    // nor when its files were saved (#20519)
		{"DELETE FROM board_message_sessions WHERE project = ?", 1},
		{"DELETE FROM chief_check_messages WHERE project = ?", 1},
		{"DELETE FROM board_messages WHERE project = ?", 1},
		{"DELETE FROM board_subscribers WHERE project = ?", 1},
		{"DELETE FROM board_reminders WHERE project = ?", 1},
		{"DELETE FROM board_join_notices WHERE project = ?", 1},
		{"DELETE FROM board_workflow_presets WHERE board_id = ?", 1},
		{"DELETE FROM board_working_modes WHERE board_id = ?", 1},
		{"DELETE FROM board_groups WHERE project = ?", 1},
		{"DELETE FROM board_waits WHERE project = ?", 1},
		{"DELETE FROM board_settings WHERE project = ?", 1},
		{"DELETE FROM board_settings_log WHERE board_id = ?", 1},
		{"DELETE FROM health_counters WHERE project = ?", 1},
		{"DELETE FROM health_items WHERE project = ?", 1},
		{"DELETE FROM health_offbooks WHERE project = ?", 1},
		{"DELETE FROM health_goal_size WHERE project = ?", 1},
		{"DELETE FROM health_check_keys WHERE check_id IN (SELECT id FROM health_checks WHERE project = ?)", 1},
		{"DELETE FROM health_checks WHERE project = ?", 1},
		{"DELETE FROM boards WHERE id = ?", 1},
	} {
		args := make([]any, q.args)
		for i := range args {
			args[i] = project
		}
		if _, err := tx.ExecContext(ctx, q.sql, args...); err != nil {
			return false, err
		}
	}
	err = tx.Commit()
	s.unreadCounts.invalidate()
	s.subscribersChanged()
	if err == nil {
		s.NoteArtifactsChanged(project)
	}
	return err == nil, err
}
