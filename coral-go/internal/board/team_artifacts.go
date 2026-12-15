package board

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/naming"
)

// MaxTeamArtifactTaskScan bounds how many of a team's most recent
// workflow-bearing tasks are examined when listing artifacts.
const MaxTeamArtifactTaskScan = 500

// TeamArtifactTask is one team task's artifact references, as recorded in its
// workflow. No artifact bytes are loaded; inline content is only as large as
// the task already stored.
type TeamArtifactTask struct {
	TaskID      int64
	Title       string
	CreatedAt   string
	CompletedAt string
	Artifacts   []TaskArtifact
	Review      *CompletionReview
	// Stored ownership used for attribution: the subscriber who claimed the
	// task (AssignedTo), the one who completed it (CompletedBy), and the
	// Coral session recorded when the task was claimed (SessionID).
	AssignedTo  string
	CompletedBy string
	SessionID   string
	// GoalID and GoalTitle: the goal of this board the task works toward (#8579), nil and empty for none.
	GoalID    *int64
	GoalTitle string
}

// TeamSubscriberSessions maps each of the project's subscriber ids to the Coral
// session UUID derived from its stored session name. Subscribers without a
// session name are omitted. One row per subscriber, so the result is bounded
// by team size.
func (s *Store) TeamSubscriberSessions(ctx context.Context, project string) (map[string]string, error) {
	var rows []struct {
		SubscriberID string  `db:"subscriber_id"`
		SessionName  *string `db:"session_name"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT subscriber_id, session_name FROM board_subscribers WHERE project = ? AND subscriber_id IS NOT NULL`, project); err != nil {
		return nil, err
	}
	out := make(map[string]string, len(rows))
	for _, r := range rows {
		if r.SessionName == nil || strings.TrimSpace(*r.SessionName) == "" || strings.TrimSpace(r.SubscriberID) == "" {
			continue
		}
		out[r.SubscriberID] = naming.SessionIDFromName(*r.SessionName)
	}
	return out, nil
}

// SessionJoinTimes maps each agent session of project's team to when it joined the board (#4379):
// the time it became a subscription's session (SubscribedAt for rows from before that was kept),
// or its first task claim on the board, whichever is earlier. A session with neither is absent.
func (s *Store) SessionJoinTimes(ctx context.Context, project string) (map[string]time.Time, error) {
	var subs []struct {
		SessionName *string `db:"session_name"`
		JoinedAt    *string `db:"joined_at"`
	}
	if err := s.reader().SelectContext(ctx, &subs,
		`SELECT session_name, COALESCE(session_joined_at, subscribed_at) AS joined_at FROM board_subscribers WHERE project = ?`, project); err != nil {
		return nil, err
	}
	var claims []struct {
		SessionID string  `db:"session_id"`
		First     *string `db:"first_claim"`
	}
	if err := s.reader().SelectContext(ctx, &claims,
		`SELECT session_id, MIN(claimed_at) AS first_claim FROM board_tasks
		 WHERE board_id = ? AND session_id IS NOT NULL AND session_id != '' AND claimed_at IS NOT NULL
		 GROUP BY session_id`, project); err != nil {
		return nil, err
	}
	out := map[string]time.Time{}
	note := func(sid string, at *string) {
		if sid == "" || at == nil {
			return
		}
		t, err := time.Parse(time.RFC3339, *at)
		if err != nil {
			return
		}
		if prev, ok := out[sid]; !ok || t.Before(prev) {
			out[sid] = t
		}
	}
	for _, r := range subs {
		if r.SessionName != nil && strings.TrimSpace(*r.SessionName) != "" {
			note(naming.SessionIDFromName(*r.SessionName), r.JoinedAt)
		}
	}
	for _, c := range claims {
		note(c.SessionID, c.First)
	}
	return out, nil
}

// ArtifactProducer returns the subscriber that produced an artifact reference
// and the Coral session it is attributed to. Attribution uses stored
// ownership only: completion artifacts belong to the task's completed_by
// subscriber and review artifacts to completion_review.submitted_by. The
// session is the task's recorded claim session when the producer is the
// claimant, otherwise the subscriber's stored session. Either value is empty
// when it cannot be established; callers must not guess.
func ArtifactProducer(t TeamArtifactTask, source string, subs map[string]string) (producer, session string) {
	switch source {
	case "completion":
		producer = t.CompletedBy
	case "review":
		if t.Review != nil {
			producer = t.Review.SubmittedBy
		}
	}
	if producer == "" {
		return "", ""
	}
	if t.SessionID != "" && producer == t.AssignedTo {
		return producer, t.SessionID
	}
	return producer, subs[producer]
}

// teamArtifactRow is one flagged task of the scan with the workflow column the list reads.
type teamArtifactRow struct {
	ID          int64   `db:"id"`
	Title       string  `db:"title"`
	CreatedAt   string  `db:"created_at"`
	CompletedAt *string `db:"completed_at"`
	AssignedTo  *string `db:"assigned_to"`
	CompletedBy *string `db:"completed_by"`
	SessionID   *string `db:"session_id"`
	GoalID      *int64  `db:"goal_id"`
	GoalTitle   string  `db:"goal_title"`
	Data        string  `db:"data"`
}

// task is the row as a TeamArtifactTask; false for a task whose column cannot be read or holds no artifact.
func (row teamArtifactRow) task() (TeamArtifactTask, bool) {
	// the column holds only what this list reads of the workflow (lst_art_refs, #9594), not the whole document
	var w struct {
		Artifacts        []TaskArtifact    `json:"artifacts"`
		CompletionReview *CompletionReview `json:"completion_review"`
	}
	if json.Unmarshal([]byte(row.Data), &w) != nil {
		return TeamArtifactTask{}, false
	}
	if len(w.Artifacts) == 0 && (w.CompletionReview == nil || len(w.CompletionReview.Artifacts) == 0) {
		return TeamArtifactTask{}, false
	}
	completed := ""
	if row.CompletedAt != nil {
		completed = *row.CompletedAt
	}
	t := TeamArtifactTask{TaskID: row.ID, Title: row.Title, CreatedAt: row.CreatedAt, CompletedAt: completed, Artifacts: w.Artifacts, Review: w.CompletionReview}
	if row.AssignedTo != nil {
		t.AssignedTo = *row.AssignedTo
	}
	if row.CompletedBy != nil {
		t.CompletedBy = *row.CompletedBy
	}
	if row.SessionID != nil {
		t.SessionID = *row.SessionID
	}
	t.GoalID, t.GoalTitle = row.GoalID, row.GoalTitle
	return t, true
}

// teamScanKey carries the scans PrefetchTeamArtifactTasks made in the context of one request.
type teamScanKey struct{}

type teamScan struct {
	tasks     []TeamArtifactTask
	truncated bool
}

// PrefetchTeamArtifactTasks scans the artifact-bearing tasks of several boards with ONE statement (task #26744: one statement per board walked the whole partial index each time, 17 ms a board on a real install)
// and returns a context in which ListTeamArtifactTasksQuery answers those boards, unfiltered by session and at the same limit, from the result. The answer for each board is what its own scan would give.
func (s *Store) PrefetchTeamArtifactTasks(ctx context.Context, projects []string, limit int) context.Context {
	if len(projects) < 2 {
		return ctx
	}
	if limit <= 0 || limit > MaxTeamArtifactTaskScan {
		limit = MaxTeamArtifactTaskScan
	}
	query, args, err := sqlx.In(`SELECT board_id, id, title, created_at, completed_at, assigned_to, completed_by, session_id, goal_id, goal_title, data FROM (
			SELECT t.board_id AS board_id, t.id AS id, t.title AS title, t.created_at AS created_at, t.completed_at AS completed_at, t.assigned_to AS assigned_to, t.completed_by AS completed_by, t.session_id AS session_id,
			       t.goal_id AS goal_id, COALESCE(g.title, '') AS goal_title, w.lst_art_refs AS data,
			       ROW_NUMBER() OVER (PARTITION BY t.board_id ORDER BY w.task_id DESC) AS rn
			FROM task_workflows w INDEXED BY idx_task_workflows_artifacts CROSS JOIN board_tasks t ON t.id = w.task_id
			LEFT JOIN board_goals g ON g.board_id = t.board_id AND g.id = t.goal_id
			WHERE t.board_id IN (?) AND w.has_artifacts = 1)
		WHERE rn <= ? ORDER BY board_id, rn`, projects, limit+1)
	if err != nil {
		return ctx
	}
	var rows []struct {
		BoardID string `db:"board_id"`
		teamArtifactRow
	}
	if err := s.reader().SelectContext(ctx, &rows, s.reader().Rebind(query), args...); err != nil {
		return ctx // each board then runs its own scan
	}
	got := make(map[string]*teamScan, len(projects))
	for _, p := range projects {
		got[p] = &teamScan{}
	}
	counted := map[string]int{}
	for _, row := range rows {
		sc := got[row.BoardID]
		if sc == nil {
			continue
		}
		counted[row.BoardID]++
		if counted[row.BoardID] > limit {
			sc.truncated = true
			continue
		}
		if t, ok := row.task(); ok {
			sc.tasks = append(sc.tasks, t)
		}
	}
	scans := map[teamScanID]teamScan{}
	for p, sc := range got {
		scans[teamScanID{project: p, limit: limit}] = *sc
	}
	if prior, ok := ctx.Value(teamScanKey{}).(map[teamScanID]teamScan); ok {
		for k, v := range prior {
			if _, dup := scans[k]; !dup {
				scans[k] = v
			}
		}
	}
	return context.WithValue(ctx, teamScanKey{}, scans)
}

type teamScanID struct {
	project string
	limit   int
}

// TeamArtifactQuery bounds a team artifact scan. SessionID, when set, narrows
// the scan itself (before the limit) to tasks the session's subscribers
// could have produced; exact attribution is then checked per artifact by
// ArtifactProducer. Subscribers is the TeamSubscriberSessions map.
type TeamArtifactQuery struct {
	Project     string
	Limit       int
	SessionID   string
	Subscribers map[string]string
}

// ListTeamArtifactTasks returns up to limit of the project's most recent tasks
// that reference artifacts, newest task first. Tasks from other projects are
// never returned. truncated reports that older matching tasks exist.
func (s *Store) ListTeamArtifactTasks(ctx context.Context, project string, limit int) (tasks []TeamArtifactTask, truncated bool, err error) {
	return s.ListTeamArtifactTasksQuery(ctx, TeamArtifactQuery{Project: project, Limit: limit})
}

func likeEscape(v string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(v)
}

// ListTeamArtifactTasksQuery is ListTeamArtifactTasks with an optional session
// filter applied inside the bounded SQL scan.
func (s *Store) ListTeamArtifactTasksQuery(ctx context.Context, q TeamArtifactQuery) (tasks []TeamArtifactTask, truncated bool, err error) {
	limit, project := q.Limit, q.Project
	if limit <= 0 || limit > MaxTeamArtifactTaskScan {
		limit = MaxTeamArtifactTaskScan
	}
	if q.SessionID == "" {
		if scans, ok := ctx.Value(teamScanKey{}).(map[teamScanID]teamScan); ok {
			if sc, ok := scans[teamScanID{project: project, limit: limit}]; ok {
				return sc.tasks, sc.truncated, nil
			}
		}
	}
	var rows []teamArtifactRow
	// Prefilter in SQL so tasks without any artifacts are not read at all: has_artifacts is kept by saveWorkflow and indexed (#9114).
	// The flagged rows lead (CROSS JOIN fixes the order of the loops, INDEXED BY the index): the walk is down the partial index of tasks that have artifacts, joining each to its task and keeping this board's,
	// not over every task of the board with a lookup of its workflow blob each.
	query := `SELECT t.id, t.title, t.created_at, t.completed_at, t.assigned_to, t.completed_by, t.session_id, t.goal_id, COALESCE(g.title, '') AS goal_title, w.lst_art_refs AS data
		FROM task_workflows w INDEXED BY idx_task_workflows_artifacts CROSS JOIN board_tasks t ON t.id = w.task_id
		LEFT JOIN board_goals g ON g.board_id = t.board_id AND g.id = t.goal_id
		WHERE t.board_id = ? AND w.has_artifacts = 1`
	args := []any{project}
	if q.SessionID != "" {
		// Only tasks this session could own: recorded at claim, completed by
		// one of its subscribers, or holding a review submitted by one.
		preds := []string{"t.session_id = ?"}
		args = append(args, q.SessionID)
		for id, session := range q.Subscribers {
			if session != q.SessionID {
				continue
			}
			preds = append(preds, "t.completed_by = ?", `w.data LIKE ? ESCAPE '\'`)
			quoted, _ := json.Marshal(id)
			args = append(args, id, `%"submitted_by":`+likeEscape(string(quoted))+`%`)
		}
		query += " AND (" + strings.Join(preds, " OR ") + ")"
	}
	query += " ORDER BY w.task_id DESC LIMIT ?"
	args = append(args, limit+1)
	err = s.reader().SelectContext(ctx, &rows, query, args...)
	if err != nil {
		return nil, false, err
	}
	if len(rows) > limit {
		truncated = true
		rows = rows[:limit]
	}
	for _, row := range rows {
		if t, ok := row.task(); ok {
			tasks = append(tasks, t)
		}
	}
	return tasks, truncated, nil
}

// OwnerPersonKey is the person key of the machine's owner on a personal computer: the stars and opened versions kept before there were people (#13910) belong to it, so an upgrade loses nothing.
const OwnerPersonKey = "owner"

// StarredArtifactTimes is the artifacts the person starred with the time of each star (RFC 3339), for the series-following star (#13910). The owner key's stars are the original artifact_stars table (an upgrade
// loses none); another person's are in artifact_person_stars, and never include the owner key's. Empty when the sessions database is not attached.
func (s *Store) StarredArtifactTimes(ctx context.Context, person string) (map[string]string, error) {
	out := map[string]string{}
	if s.sessionsDB == nil {
		return out, nil
	}
	var rows []struct {
		Hex string `db:"hex"`
		At  string `db:"starred_at"`
	}
	var err error
	if person == "" || person == OwnerPersonKey {
		err = s.sessionsDB.SelectContext(ctx, &rows, "SELECT hex, starred_at FROM artifact_stars")
	} else {
		err = s.sessionsDB.SelectContext(ctx, &rows, "SELECT hex, starred_at FROM artifact_person_stars WHERE person = ?", person)
	}
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.Hex] = r.At
	}
	return out, nil
}

// OpenedVersions is the newest version of each series the person has opened (#13910), keyed "board_id|series_id", for the given series. Empty when the sessions database is not attached or none was opened.
func (s *Store) OpenedVersions(ctx context.Context, person string, seriesIDs []string) (map[string]int, error) {
	out := map[string]int{}
	if s.sessionsDB == nil || len(seriesIDs) == 0 {
		return out, nil
	}
	marks := make([]string, len(seriesIDs))
	args := []any{person}
	for i, id := range seriesIDs {
		marks[i] = "?"
		args = append(args, id)
	}
	var rows []struct {
		Board   string `db:"board_id"`
		Series  string `db:"series_id"`
		Version int    `db:"version"`
	}
	if err := s.sessionsDB.SelectContext(ctx, &rows, "SELECT board_id, series_id, version FROM artifact_series_opened WHERE person = ? AND series_id IN ("+strings.Join(marks, ",")+")", args...); err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.Board+"|"+r.Series] = r.Version
	}
	return out, nil
}

// StarredArtifactIDs is the set of artifact ids (64 hex) the person starred (see StarredArtifactTimes). Empty when the sessions database is not attached.
func (s *Store) StarredArtifactIDs(ctx context.Context, person string) (map[string]bool, error) {
	times, err := s.StarredArtifactTimes(ctx, person)
	if err != nil {
		return nil, err
	}
	starred := make(map[string]bool, len(times))
	for id := range times {
		starred[id] = true
	}
	return starred, nil
}

// KeptArtifactIDs is the set of artifact ids (64 hex) the Operator marked Keep (the artifact_keep table of the main sessions
// database; the prune never removes them). Empty when that database is not attached (#4572).
func (s *Store) KeptArtifactIDs(ctx context.Context) (map[string]bool, error) {
	kept := map[string]bool{}
	if s.sessionsDB == nil {
		return kept, nil
	}
	var ids []string
	if err := s.sessionsDB.SelectContext(ctx, &ids, "SELECT hex FROM artifact_keep"); err != nil {
		return nil, err
	}
	for _, id := range ids {
		kept[id] = true
	}
	return kept, nil
}
