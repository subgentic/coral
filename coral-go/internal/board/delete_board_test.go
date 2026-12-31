package board

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Everything a board has, with the table and key column it is in: DeleteProject must leave none of it for the deleted board and all of it for another.
var boardOwnedRows = []struct{ table, col string }{
	{"operator_auth_requests", "board_id"}, // #30181: a team's authorization requests go with it
	{"agent_team_templates", "project"}, {"board_ask_task_snapshots", "project"}, {"board_goal_task_moves", "board_id"},
	{"board_message_sessions", "project"}, {"chief_check_messages", "project"},
	{"board_subscribers", "project"}, {"board_messages", "project"}, {"board_reminders", "project"}, {"board_join_notices", "project"}, {"board_groups", "project"},
	{"board_tasks", "board_id"}, {"board_settings", "project"}, {"board_waits", "project"}, {"board_working_modes", "board_id"},
	{"board_workflow_presets", "board_id"}, {"health_counters", "project"}, {"health_items", "project"}, {"health_offbooks", "project"}, {"health_goal_size", "project"}, {"health_checks", "project"}, {"boards", "id"},
	{"board_proposals", "board_id"}, {"board_goals", "board_id"}, {"board_goal_meta", "board_id"}, {"board_goal_images", "board_id"}, {"board_field_images", "board_id"}, {"board_field_uploads", "board_id"}, {"board_goal_events", "board_id"}, {"board_rule_warnings", "board_id"}, {"board_rule_waivers", "board_id"}, {"task_worktree_records", "board_id"}, {"task_operator_asks", "board_id"}, {"board_settings_log", "board_id"}, {"board_pools", "board_id"}, {"board_pool_launches", "board_id"}, // the goals tables were missing from this census until #7355
	{"board_goal_requests_in", "board_id"}, {"board_goal_requests_out", "board_id"}, // #7361: a goal request goes with either of its two boards
	{"board_asks", "project"}, {"board_replies", "project"}, {"board_ask_closed", "project"}, {"board_ask_submissions", "project"}, {"board_opening_ask", "project"}, {"board_ask_reopened", "project"}, {"board_ask_links", "project"}, {"board_ask_buttons", "project"}, {"board_ask_subjects", "project"}, {"board_orch_grant", "project"}, {"board_orch_seat_identity", "project"}, {"member_grant", "board_id"}, {"board_clashes", "project"}, {"board_lifecycle_log", "project"}, // #7794: a question and the link of a reply go with their board
	{"artifact_tags", "board_id"},                                                                        // #8583: a team's tags of its artifacts
	{"artifact_reviews", "board_id"},                                                                     // #136584: when the Operator decided a review of a team's artifact
	{"artifact_questions", "board_id"},                                                                   // #11555: what an upload for review asks the Operator
	{"artifact_decided_questions", "board_id"},                                                           // #21992: what a decided file asked, kept for the ledger
	{"artifact_review_sent", "board_id"},                                                                 // #13231: when a file was sent for review
	{"artifact_saved_at", "board_id"},                                                                    // #20519: when a file was saved for later
	{"artifact_kinds", "board_id"},                                                                       // #12144: the kind of a file for review
	{"artifact_task_chains", "board_id"},                                                                 // #12144: the latest file for review of a task chain
	{"artifact_task_files", "board_id"},                                                                  // #15159: a task's open file of each name
	{"team_workers", "board_id"},                                                                         // #21467: the workers a team approved
	{"worker_launches", "board_id"},                                                                      // #21467: which worker started which agent
	{"task_target_release", "board_id"}, {"task_shipped", "board_id"}, {"task_release_lost", "board_id"}, // #25154: a task's planned release and the release git found it in
	{"task_steps", "board_id"},                                    // #25366: its tasks' steps
	{"record_actors", "board_id"},                                 // #25364: who made a task edit, a verdict or a decision of the board's
	{"merge_entries", "board_id"},                                 // #24581: what a merge queue recorded of a team's tasks
	{"glossary_words", "project"}, {"glossary_seeded", "project"}, // the glossary of a team and the mark that it was seeded
}

// Audit trails: what the Hub's operators did and what the health rules did are a record of what happened, not part of the board, so they stay.
var auditRows = []struct{ table, col string }{{"hub_operator_actions", "project"}, {"health_actions", "project"}, {"operator_actions", "team"}, {"member_grant_audit", "board_id"}}

// Rows that hang off a board's tasks, found through the task ids.
var taskOwnedRows = []struct{ table, sel string }{
	{"task_amendments", "task_id IN (SELECT id FROM board_tasks WHERE board_id = ?)"},
	{"task_dependencies", "task_id IN (SELECT id FROM board_tasks WHERE board_id = ?)"},
	{"task_workflows", "task_id IN (SELECT id FROM board_tasks WHERE board_id = ?)"},
	{"task_dependency_rules", "task_id IN (SELECT id FROM board_tasks WHERE board_id = ?)"},
	{"task_ready_notifications", "task_id IN (SELECT id FROM board_tasks WHERE board_id = ?)"},
	{"board_task_pools", "task_id IN (SELECT id FROM board_tasks WHERE board_id = ?)"},
	{"board_pool_notes", "task_id IN (SELECT id FROM board_tasks WHERE board_id = ?)"},
}

// fillBoard gives a board one of everything a board has.
func fillBoard(t *testing.T, s *Store, project string) (taskIDs []int64) {
	t.Helper()
	ctx := context.Background()
	_, err := s.Subscribe(ctx, project, "Boss", "Orchestrator", "claude-"+project+"-boss", nil, "all")
	require.NoError(t, err)
	_, err = s.Subscribe(ctx, project, "Dev", "Developer", "claude-"+project+"-dev", nil, "all")
	require.NoError(t, err)
	hello, err := s.PostMessage(ctx, project, "Boss", "hello", nil)
	require.NoError(t, err)
	require.NoError(t, s.RecordMessageSession(ctx, project, hello.ID, "session-"+project))
	_, err = s.PostChiefCheckMessage(ctx, project, hello.ID, fmt.Sprintf("%032d", hello.ID), "delivery", "@Dev scheduled check")
	require.NoError(t, err)
	require.NoError(t, s.NoteActor(ctx, project, ActorTaskVerdict, "1", "approve", "Operator")) // who made a record of this board (#25364)
	_, err = s.db.ExecContext(ctx, `INSERT INTO operator_auth_requests (board_id, worker, action, destination, scope_digest, scope_json, state, ttl_s, valid_s, created_at, expires_at) VALUES (?, 'Dev', 'a', 'x', 'd', '{}', 'pending', 1, 1, 't', 't')`, project)
	require.NoError(t, err)
	require.NoError(t, noteStep(ctx, s.db, project, 1, StepCreated, "Operator", "", "")) // a step of one of its tasks (#25366)
	require.NoError(t, s.RecordAsk(ctx, project, hello, []string{"Dev"}))
	require.NoError(t, s.RecordReply(ctx, project, hello.ID, hello.ID))
	require.NoError(t, s.CloseAsk(ctx, project, hello.ID, "Dev", "answered in chat"))                                                                                                                                                                                                     // a question closed by hand goes with its board (#11417)
	require.NoError(t, s.ReopenAskAnswer(ctx, project, hello.ID))                                                                                                                                                                                                                         // and one the Operator reopened (#15792)
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_ask_submissions(project, ask_id, submission_id, caller, body_hash, reply_message_id, created_at) VALUES(?,?,?,?,?,?,?)`, project, hello.ID, "sub-1", "dashboard_session", "h", hello.ID, time.Now().UTC().Format(time.RFC3339Nano)) // a typed answer's retry key goes with its board (#29712)
	require.NoError(t, err)
	require.NoError(t, s.RecordAskButtons(ctx, project, hello.ID, []AskButton{{Label: "Yes", Action: ActionReply}}, time.Now())) // the buttons an agent declared on it go too (#11643)
	linked, err := s.PostMessage(ctx, project, "Boss", "hello again", nil)                                                       // a question linked to the first goes with its board (#17738)
	require.NoError(t, err)
	require.NoError(t, s.RecordAsk(ctx, project, linked, []string{"Dev"}))
	require.NoError(t, s.LinkAsk(ctx, project, linked.ID, hello.ID))
	require.NoError(t, s.RecordAskSubject(ctx, project, hello.ID, 1, 2, true))                                                                                    // what a question is about goes with its board (#12164)
	require.NoError(t, s.SetOrchGrant(ctx, OrchGrant{Project: project, Enabled: true, SeatSession: "seat-1", MaxPerHour: 5, MaxLive: 4, IdleMin: 5}, "Operator")) // #11432
	require.NoError(t, s.RecordOrchSeatIdentity(ctx, project, "seat-1", "Orchestrator"))                                                                          // #28698
	_, err = s.ReserveLifecycle(ctx, project, LifecycleWake, "Orchestrator", "Dev", nil)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_clashes (project, target, ask_id, a_msg, b_msg, filed_by, filed_at) VALUES (?, 'task:1', ?, 1, 2, 'Dev', ?)`, project, hello.ID, nowUTC()) // #11457
	require.NoError(t, err)
	first, err := s.CreateTask(ctx, project, "first", "body", "high", "Boss", "Dev")
	require.NoError(t, err)
	require.NoError(t, s.RecordAskSubject(ctx, project, hello.ID, 0, first.ID, true))
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_goal_task_moves (board_id, goal_id, task_id, moved_at) VALUES (?, 1, ?, ?)`, project, first.ID, nowUTC())
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_rule_warnings (task_id, board_id, goal_id, rule, missing, created_at, updated_at) VALUES (?, ?, 1, 'reviewers', 'none', ?, ?)`, first.ID, project, nowUTC(), nowUTC())
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_rule_waivers (task_id, board_id, goal_id, intake_id, rule, reason, waived_by, created_at) VALUES (?, ?, 1, 1, 'reviewers', 'one is enough', 'Operator', ?)`, first.ID, project, nowUTC())
	require.NoError(t, err)
	require.NoError(t, s.RecordTaskWorktree(ctx, project, first.ID, "wt-1"))
	_, err = s.db.ExecContext(ctx, `INSERT INTO task_operator_asks (board_id, task_id, message_id, asked_at) VALUES (?, ?, 0, ?)`, project, first.ID, nowUTC())
	require.NoError(t, err)
	second, err := s.CreateTaskWithOpts(ctx, project, "second", "body", "high", "Boss", &CreateTaskOpts{BlockedBy: []TaskDep{{TaskID: first.ID, BoardID: project}}}, "Dev")
	require.NoError(t, err)
	_, err = s.ClaimTask(ctx, project, "Dev", first.ID)
	require.NoError(t, err)
	_, err = s.AmendTask(ctx, project, first.ID, "Boss", first.Revision, "wording", map[string]interface{}{"body": "body, corrected"})
	require.NoError(t, err)
	require.NoError(t, s.SetBoardSetting(ctx, project, "health", `{"on":true}`))
	_, err = s.RegisterWait(ctx, project, "Dev", "claude-"+project+"-dev", "task", "1", "waiting", time.Hour)
	require.NoError(t, err)
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO board_reminders (project, subscriber_id, message, interval_seconds) VALUES (?, 'Dev', 'remind', 60)`, []any{project}},
		{`INSERT INTO board_join_notices (project, subscriber_id, message_id, created_at) VALUES (?, 'Dev', 1, '2026-10-19T00:00:00Z')`, []any{project}}, // #17343: whether the Orchestrator was told of an agent added mid-run
		{`INSERT INTO board_groups (project, group_id, session_id) VALUES (?, 'g1', 'claude-x')`, []any{project}},
		{`INSERT INTO board_settings_log (board_id, at, kind, actor, field, old_value, new_value) VALUES (?, '2026-10-19T00:00:00Z', 'change', 'Boss', 'x', 'a', 'b')`, []any{project}},
		{`INSERT INTO health_actions (project, rule, target, at) VALUES (?, 'claim', 'Dev', '2026-10-19T00:00:00Z')`, []any{project}},
		{`INSERT INTO health_counters (project, rule, target, subject, count, last_at) VALUES (?, 'claim', 'Dev', '1', 1, '2026-10-19T00:00:00Z')`, []any{project}},
		{`INSERT INTO health_items (project, item, state, shown_at) VALUES (?, 'stuck:Dev', 'open', '2026-10-19T00:00:00Z')`, []any{project}},
		{`INSERT INTO health_goal_size (project, goal_id, said_level) VALUES (?, 1, 1)`, []any{project}},
		{`INSERT INTO health_checks (project, name, created_at) VALUES (?, 'stale-prs', '2026-10-19T00:00:00Z')`, []any{project}},
		{`INSERT INTO health_check_keys (check_id, key, said_at) SELECT id, 'k', '2026-10-19T00:00:00Z' FROM health_checks WHERE project = ?`, []any{project}},
		{`INSERT INTO health_offbooks (project, kind, agent, ref, detail, at) VALUES (?, 'post', 'Dev', '1', 'posted a commit', '2026-10-19T00:00:00.000Z')`, []any{project}},
		{`INSERT INTO hub_operator_actions (at, hub_user, method, path, project, status) VALUES ('2026-10-19T00:00:00Z', 'u', 'PUT', '/x', ?, 200)`, []any{project}},
		{`INSERT INTO operator_actions (at, actor, action, item_kind, item_id, team, source, prev_hash, hash) VALUES ('2026-10-19T00:00:00Z', 'local', 'approve', 'file', 'x', ?, 'local', '', 'h')`, []any{project}}, // the Activity record stays: a record of what happened is not part of the board (#12069)
		{`INSERT OR IGNORE INTO boards (id, label, created_at) VALUES (?, ?, '2026-10-19T00:00:00Z')`, []any{project, project}},
		{`INSERT INTO board_proposals (board_id, kind, title, norm_title, payload, proposer, state, created_at, expires_at) VALUES (?, 'goal', 'a proposal', 'a proposal', '{}', 'Orchestrator', 'pending', '2026-10-19T00:00:00Z', '2026-10-26T00:00:00Z')`, []any{project}},
		{`INSERT INTO board_goal_requests_in (board_id, request_id, from_board, goal_uid, created_at) VALUES (?, 'in-' || ?, 'a-peer', 'u', '2026-10-19T00:00:00Z')`, []any{project, project}},
		{`INSERT INTO board_goal_requests_out (board_id, goal_id, request_id, to_board, created_at) VALUES (?, 1, 'out-' || ?, 'a-peer', '2026-10-19T00:00:00Z')`, []any{project, project}},
	} {
		_, err := s.db.ExecContext(ctx, q.sql, q.args...)
		require.NoError(t, err, q.sql)
	}
	for _, id := range []int64{first.ID, second.ID} {
		_, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO task_workflows (task_id, data) VALUES (?, '{}')`, id)
		require.NoError(t, err)
		_, err = s.db.ExecContext(ctx, `INSERT OR IGNORE INTO task_ready_notifications (task_id) VALUES (?)`, id)
		require.NoError(t, err)
	}
	_, err = s.db.ExecContext(ctx, `INSERT OR IGNORE INTO task_dependency_rules (task_id, upstream_id, condition, required_artifacts) VALUES (?, ?, 'completed', '[]')`, second.ID, first.ID)
	require.NoError(t, err)
	_, err = s.SaveWorkflowPreset(ctx, project, "p1", "Preset", "do it", true)
	require.NoError(t, err)
	_, err = s.SetWorkingMode(ctx, project, WorkingMode{Mode: "none"})
	require.NoError(t, err)
	// a goal with a task on it: the goal, its counter and its events (written by triggers) are the board's too
	goal, err := s.CreateGoal(ctx, project, GoalInput{Title: "Ship " + project, CreatedBy: "Boss"})
	require.NoError(t, err)
	require.NoError(t, s.SetTaskGoal(ctx, project, first.ID, &goal.ID))
	require.NoError(t, s.SetArtifactTags(ctx, project, strings.Repeat("a", 64), []string{"for review"}))  // a tag the team put on an artifact
	_, _, err = s.DecideArtifactReview(ctx, project, strings.Repeat("a", 64), ReviewApproved, time.Now()) // and the Operator's decision on it (#136584)
	require.NoError(t, err)
	_, err = s.AddArtifactTags(ctx, project, strings.Repeat("a", 64), []string{"saved"}) // and when it was saved for later (#20519)
	require.NoError(t, err)
	require.NoError(t, s.SetGoalImages(ctx, project, goal.ID, []GoalImage{{Hex: strings.Repeat("b", 64), Name: "shot.png", ContentType: "image/png"}}))                              // and the pictures of its goal (#11650)
	require.NoError(t, s.RememberFieldUpload(ctx, project, "k-"+project, strings.Repeat("d", 64), time.Now()))                                                                       // and the memory of what was uploaded for a field (#20750)
	require.NoError(t, s.SetFieldImages(ctx, project, FieldImagesTask, "1", "description", []GoalImage{{Hex: strings.Repeat("c", 64), Name: "shot.png", ContentType: "image/png"}})) // and the pictures of a task field (#20731)
	_, err = s.SetArtifactQuestion(ctx, project, strings.Repeat("a", 64), "Approve it?", "sess-1", time.Now())                                                                       // and what its upload asked (#11555)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `INSERT INTO artifact_decided_questions (board_id, hex, question) VALUES (?, ?, ?)`, project, strings.Repeat("a", 64), "Approve it?") // and what a decided file asked (#21992)
	require.NoError(t, err)
	_, err = s.SetArtifactKind(ctx, project, strings.Repeat("a", 64), KindRelease, "sess-1", time.Now()) // and the kind of its file (#12144)
	require.NoError(t, err)
	_, err = s.SaveWorker(ctx, project, "", Worker{Name: "Worker", AgentType: "claude"}, false) // the workers it approved (#21467)
	require.NoError(t, err)
	require.NoError(t, s.RecordWorkerLaunch(ctx, project, "Worker #1", "Worker", 1))                                       // and which agent one started
	require.NoError(t, s.SetChainFile(ctx, project, first.ID, strings.Repeat("a", 64), time.Now()))                        // and the latest file of a task chain (#12144)
	require.NoError(t, s.SetChainNamedFile(ctx, project, first.ID, "README.md", strings.Repeat("a", 64), time.Now()))      // and its open file of a name (#15159)
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_opening_ask (project, message_id) VALUES (?, ?)`, project, first.ID) // and the first-goal marker (#19170)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `INSERT INTO merge_entries (queue_id, task_id, board_id, added_at) VALUES (1, ?, ?, '2026-10-19T00:00:00Z')`, first.ID, project) // and what a merge queue recorded of its tasks (#24581)
	require.NoError(t, s.SetTargetRelease(ctx, project, first.ID, "v2.1.33", "Boss"))                                                                               // and the release a task is planned for (#25154)
	require.NoError(t, s.SetNotFound(ctx, project, second.ID, "v2.1.32"))                                                                                           // and a task no release held (#25193)
	require.NoError(t, s.RecordShipped(ctx, project, first.ID, "v2.1.32"))                                                                                          // and the release git found it in
	_, err = s.AddGlossaryWord(ctx, project, GlossaryWord{Term: "zebra", Meaning: "a striped animal, a word no starter list has"}, "Boss", false)                   // a team's glossary; the first write also seeds it
	require.NoError(t, err)
	require.NoError(t, err)
	_, err = s.CreateMemberGrant(ctx, signed(NewMemberGrant{LinkID: "lnk-aaaa1111", HubUser: "hub-user-bbbb2222", Level: MemberLevelView, ScopeKind: MemberScopeBoard, ScopeID: project, BoardID: project, Label: "Ada"})) // and a Hub person's access (#20387)
	require.NoError(t, err)
	_, err = s.PutAgentTemplate(ctx, project, "tpl-"+project, "tpl-"+project, "Orchestrator", solo()) // a team template an agent made for it (task #26535)
	require.NoError(t, err)
	// a pool with a member and a waiting task; added last because assigning a task takes it out of its pool
	pool, err := s.CreatePool(ctx, project, "reviewers")
	require.NoError(t, err)
	require.NoError(t, s.AddPoolMember(ctx, project, pool.ID, "Dev"))
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_task_pools (task_id, pool_id) VALUES (?, ?)`, first.ID, pool.ID)
	require.NoError(t, err)
	_, err = s.ClaimPoolLaunch(ctx, project, second.ID, pool.ID) // a launch made for a task, and a reason given once
	require.NoError(t, err)
	require.True(t, s.NotePoolWait(ctx, second.ID, "test"))
	return []int64{first.ID, second.ID}
}

func countRows(t *testing.T, s *Store, table, where string, args ...any) int {
	t.Helper()
	var n int
	require.NoError(t, s.db.GetContext(context.Background(), &n, "SELECT COUNT(*) FROM "+table+" WHERE "+where, args...), table)
	return n
}

// #4966: deleting a board takes everything: its tasks, their amendments, workflow data and dependency links, its settings, health records and its
// row in the boards table, in one go, and leaves every other board as it was.
func TestDeleteProjectTakesTheWholeBoard(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	fillBoard(t, s, "gone")
	fillBoard(t, s, "keep")

	for _, r := range boardOwnedRows {
		require.Greater(t, countRows(t, s, r.table, r.col+" = ?", "gone"), 0, "the fixture put a row in %s", r.table)
	}
	for _, r := range taskOwnedRows {
		require.Greater(t, countRows(t, s, r.table, r.sel, "gone"), 0, "the fixture put a row in %s", r.table)
	}
	keepBefore := map[string]int{}
	for _, r := range boardOwnedRows {
		keepBefore[r.table] = countRows(t, s, r.table, r.col+" = ?", "keep")
	}
	for _, r := range taskOwnedRows {
		keepBefore[r.table] = countRows(t, s, r.table, r.sel, "keep")
	}

	auditBefore := map[string]int{}
	for _, r := range auditRows {
		auditBefore[r.table] = countRows(t, s, r.table, r.col+" = ?", "gone")
		require.Greater(t, auditBefore[r.table], 0, "the fixture put a row in %s", r.table)
	}

	require.NoError(t, s.DeleteProject(ctx, "gone"))

	for _, r := range auditRows {
		assert.Equal(t, auditBefore[r.table], countRows(t, s, r.table, r.col+" = ?", "gone"), "%s: the audit trail of the deleted board stays", r.table)
	}

	for _, r := range boardOwnedRows {
		assert.Equal(t, 0, countRows(t, s, r.table, r.col+" = ?", "gone"), "%s: nothing of the deleted board is left", r.table)
		assert.Equal(t, keepBefore[r.table], countRows(t, s, r.table, r.col+" = ?", "keep"), "%s: the other board is untouched", r.table)
	}
	for _, r := range taskOwnedRows {
		assert.Equal(t, 0, countRows(t, s, r.table, "task_id NOT IN (SELECT id FROM board_tasks)"), "%s: no row is left for a task that is gone", r.table)
		assert.Equal(t, keepBefore[r.table], countRows(t, s, r.table, r.sel, "keep"), "%s: the other board's tasks keep theirs", r.table)
	}
	// A board made again under the name starts empty.
	_, err := s.Subscribe(ctx, "gone", "New", "Dev", "claude-new", nil, "all")
	require.NoError(t, err)
	assert.Equal(t, 0, countRows(t, s, "board_tasks", "board_id = ?", "gone"), "and has no tasks")
	assert.Equal(t, 0, countRows(t, s, "board_settings", "project = ?", "gone"), "and no settings")
}

// A task on another board that was blocked by a task of the deleted board is not left pointing at a task that no longer exists.
func TestDeleteProjectUnblocksTasksOnOtherBoards(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	_, err := s.Subscribe(ctx, "a", "Boss", "Orchestrator", "claude-a", nil, "all")
	require.NoError(t, err)
	_, err = s.Subscribe(ctx, "b", "Boss", "Orchestrator", "claude-b", nil, "all")
	require.NoError(t, err)
	upstream, err := s.CreateTask(ctx, "a", "upstream", "", "high", "Boss")
	require.NoError(t, err)
	downstream, err := s.CreateTaskWithOpts(ctx, "b", "downstream", "", "high", "Boss", &CreateTaskOpts{BlockedBy: []TaskDep{{TaskID: upstream.ID, BoardID: "a"}}})
	require.NoError(t, err)
	require.Equal(t, 1, countRows(t, s, "task_dependencies", "task_id = ?", downstream.ID))

	require.NoError(t, s.DeleteProject(ctx, "a"))

	assert.Equal(t, 0, countRows(t, s, "task_dependencies", "task_id = ? OR blocked_by_task_id = ?", downstream.ID, upstream.ID), "no dependency row points at a deleted task")
	still, err := s.GetTask(ctx, "b", downstream.ID)
	require.NoError(t, err)
	require.NotNil(t, still, "the other board's task is still there")
}

// #5762: a team launch that started nobody takes back the board it made, but only while nothing else has used it: a member, a message, a task, a group,
// a reminder or a wait is someone else's, and the board stays with it. A board with only what the launch writes (settings, a working mode, presets) goes.
func TestDeleteProjectIfUnusedKeepsABoardSomethingElseUsed(t *testing.T) {
	ctx := context.Background()
	for _, use := range []struct {
		name string
		do   func(t *testing.T, s *Store)
	}{
		{"a member joined", func(t *testing.T, s *Store) {
			_, err := s.Subscribe(ctx, "made", "Dev", "Developer", "claude-made-dev", nil, "all")
			require.NoError(t, err)
		}},
		{"a message was posted", func(t *testing.T, s *Store) {
			_, err := s.Subscribe(ctx, "made", "Dev", "Developer", "claude-made-dev", nil, "all")
			require.NoError(t, err)
			_, err = s.Unsubscribe(ctx, "made", "Dev") // the member left again: the message stays
			require.NoError(t, err)
			_, err = s.PostMessage(ctx, "made", "Dev", "hello", nil)
			require.NoError(t, err)
		}},
		{"a task was made", func(t *testing.T, s *Store) {
			_, err := s.CreateTask(ctx, "made", "a task", "", "medium", "Boss")
			require.NoError(t, err)
		}},
		{"a group", func(t *testing.T, s *Store) {
			_, err := s.db.ExecContext(ctx, `INSERT INTO board_groups (project, group_id, session_id) VALUES ('made', 'g1', 'claude-x')`)
			require.NoError(t, err)
		}},
		{"a reminder", func(t *testing.T, s *Store) {
			_, err := s.db.ExecContext(ctx, `INSERT INTO board_reminders (project, subscriber_id, message, interval_seconds) VALUES ('made', 'Dev', 'remind', 60)`)
			require.NoError(t, err)
		}},
		{"a wait", func(t *testing.T, s *Store) {
			_, err := s.RegisterWait(ctx, "made", "Dev", "claude-made-dev", "task", "1", "waiting", time.Hour)
			require.NoError(t, err)
		}},
	} {
		t.Run(use.name, func(t *testing.T) {
			s := testStore(t)
			require.NoError(t, s.SetBoardSetting(ctx, "made", "health", `{"on":true}`)) // what the launch wrote
			_, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO boards (id, label, created_at) VALUES ('made', 'made', '2026-10-19T00:00:00Z')`)
			require.NoError(t, err)
			use.do(t, s)
			deleted, err := s.DeleteProjectIfUnused(ctx, "made")
			require.NoError(t, err)
			assert.False(t, deleted, "the board is kept")
			assert.Equal(t, 1, countRows(t, s, "boards", "id = ?", "made"))
			assert.Equal(t, 1, countRows(t, s, "board_settings", "project = ?", "made"), "with everything on it")
		})
	}
}

func TestDeleteProjectIfUnusedTakesABoardNobodyUsed(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	require.NoError(t, s.SetBoardSetting(ctx, "made", "health", `{"on":true}`))
	_, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO boards (id, label, created_at) VALUES ('made', 'made', '2026-10-19T00:00:00Z')`)
	require.NoError(t, err)
	fillBoard(t, s, "other")
	deleted, err := s.DeleteProjectIfUnused(ctx, "made")
	require.NoError(t, err)
	assert.True(t, deleted)
	assert.Equal(t, 0, countRows(t, s, "boards", "id = ?", "made"))
	assert.Equal(t, 0, countRows(t, s, "board_settings", "project = ?", "made"))
	assert.Greater(t, countRows(t, s, "board_tasks", "board_id = ?", "other"), 0, "another board is untouched")
}

// Every table of the board database that has a board key column is either cleaned by DeleteProject (boardOwnedRows), an audit trail that stays (auditRows), or named here with the reason it is neither: a new
// per-board table that is none of these fails this test, so it cannot be left behind by a deleted board (#7355: board_goal_events was, until Security's probe).
var notCleanedWithTheBoard = map[string]string{
	"operator_decisions":    "append-only Operator decision audit; proof lookups require a live matching question or current review round, so a recreated board inherits no approval",
	"board_message_counts":  "derived from board_messages by triggers (message_counts.go): DeleteProject deletes the board's messages and each delete takes its count down, so the row goes with them (checked in message_counts_test.go)",
	"board_intakes":         "the record of an ask posted to POST /api/intake and the team it started (intakes.go): an audit trail like the rows above, and it keeps the (source, id) key so a deleted team's ask is not silently started again by a re-post (DeleteProject clears its goal and rules, so a board made again under the name inherits none)",
	"cross_team_switch_log": "an audit trail of what the cross-team switches did, like the audit rows above: a record of what happened, not part of the board",
}

func TestEveryTableKeyedByABoardIsCleanedOrNamedAsKept(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	var tables []string
	require.NoError(t, s.db.SelectContext(ctx, &tables, `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`))
	known := map[string]bool{}
	for _, r := range boardOwnedRows {
		known[r.table] = true
	}
	for _, r := range auditRows {
		known[r.table] = true
	}
	for tbl := range notCleanedWithTheBoard {
		known[tbl] = true
	}
	var unknown []string
	for _, tbl := range tables {
		var cols []string
		require.NoError(t, s.db.SelectContext(ctx, &cols, `SELECT name FROM pragma_table_info(?)`, tbl))
		for _, c := range cols {
			if (c == "board_id" || c == "project") && !known[tbl] {
				unknown = append(unknown, tbl+"."+c)
			}
		}
	}
	assert.Empty(t, unknown, "a table keyed by a board that DeleteProject neither cleans nor is named as kept: add it to boardOwnedRows (and the delete list) or to notCleanedWithTheBoard with the reason")
}
