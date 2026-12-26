// Every team's task pools in one read (task #29054): the Queues page's Task pools section.

package board

import (
	"context"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/sqlmarks"
)

// PoolQueuedMax is how many waiting tasks one pool lists; QueuedCount is all of them.
const PoolQueuedMax = 50

// The states of a pool member in the overview.
const (
	PoolMemberWorking  = "working"  // has a task in progress
	PoolMemberIdle     = "idle"     // awake with no task in progress
	PoolMemberSleeping = "sleeping" // asleep (put to sleep, or asleep after sitting idle)
	PoolMemberOffline  = "offline"  // no session, or its session is archived or ended
)

// PoolMemberOverview is one member of a pool with what they are doing now.
type PoolMemberOverview struct {
	Name      string `json:"name"`
	State     string `json:"state"`
	TaskID    int64  `json:"task_id,omitempty"`
	TaskTitle string `json:"task_title,omitempty"`
}

// PoolQueuedTask is a task that waits in a pool for a free member.
type PoolQueuedTask struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	Priority  string `json:"priority"`
	GoalID    int64  `json:"goal_id,omitempty"`
	GoalTitle string `json:"goal_title,omitempty"`
	CreatedAt string `json:"created_at"`
}

// PoolHistoryMax is how many of a pool's latest pickups the overview lists; PickedUpCount is all of them.
const PoolHistoryMax = 30

// PoolPickedTask is a task a member of the pool took from it: who, when, and how it stands now (task #29527).
type PoolPickedTask struct {
	ID          int64  `json:"id"`
	Title       string `json:"title"`
	Priority    string `json:"priority"`
	Agent       string `json:"agent"`
	Status      string `json:"status"`
	Outcome     string `json:"outcome,omitempty"`
	GoalID      int64  `json:"goal_id,omitempty"`
	GoalTitle   string `json:"goal_title,omitempty"`
	PickedUpAt  string `json:"picked_up_at"`
	CompletedAt string `json:"completed_at,omitempty"`
}

// PoolOverview is one pool of one board: its members and their states, the tasks that are ready and wait for a free member (highest priority first, then oldest; at most PoolQueuedMax, QueuedCount is all of them),
// how many of its tasks are parked or held in a backlog goal (ParkedCount: nobody is given those), and how many tasks its members have in progress. ID is 0 for a board's built-in Team pool that has no row
// yet: the row is made by the board's first pools read, and this read writes nothing.
type PoolOverview struct {
	Board           string               `json:"board"`
	ID              int64                `json:"id"`
	Name            string               `json:"name"`
	Builtin         bool                 `json:"builtin"`
	Template        string               `json:"launch_template"`
	AutoLaunch      bool                 `json:"auto_launch"`
	Members         []PoolMemberOverview `json:"members"`
	QueuedTasks     []PoolQueuedTask     `json:"queued_tasks"`
	QueuedCount     int                  `json:"queued_count"`
	ParkedCount     int                  `json:"parked_count"`
	InProgressCount int                  `json:"in_progress_count"`
	// The history (task #29527): the pool's latest PoolHistoryMax pickups, newest first ([] when none), and how many pickups it has had in all, how many of those tasks are completed and how many failed.
	RecentPickups  []PoolPickedTask `json:"recent_pickups"`
	PickedUpCount  int              `json:"picked_up_count"`
	CompletedCount int              `json:"completed_count"`
	FailedCount    int              `json:"failed_count"`
}

// PoolsOverview reads every board's pools (archived boards left out), ordered by board, then Team first, then name. It reads through the read pool, in a fixed number of statements whatever the number of
// boards, pools, members or tasks (the session states are asked in chunks of ids), and writes nothing.
func (s *Store) PoolsOverview(ctx context.Context) ([]PoolOverview, error) {
	rd := s.reader()
	var pools []struct {
		ID         int64  `db:"id"`
		Board      string `db:"board_id"`
		Name       string `db:"name"`
		Builtin    bool   `db:"builtin"`
		Template   string `db:"template"`
		AutoLaunch bool   `db:"auto_launch"`
	}
	if err := rd.SelectContext(ctx, &pools, `SELECT id, board_id, name, builtin, template, auto_launch FROM board_pools ORDER BY board_id COLLATE NOCASE, board_id, builtin DESC, name COLLATE NOCASE, id`); err != nil {
		return nil, err
	}
	var links []struct {
		PoolID int64  `db:"pool_id"`
		Member string `db:"subscriber_id"`
	}
	if err := rd.SelectContext(ctx, &links, `SELECT pool_id, subscriber_id FROM board_pool_members ORDER BY subscriber_id COLLATE NOCASE`); err != nil {
		return nil, err
	}
	var subs []struct {
		Board       string  `db:"project"`
		ID          string  `db:"subscriber_id"`
		SessionName *string `db:"session_name"`
		JobTitle    string  `db:"job_title"`
		CanPeek     int     `db:"can_peek"`
	}
	if err := rd.SelectContext(ctx, &subs, `SELECT project, subscriber_id, session_name, COALESCE(job_title, '') AS job_title, COALESCE(can_peek, 0) AS can_peek FROM board_subscribers WHERE is_active = 1 ORDER BY project, subscribed_at, id`); err != nil {
		return nil, err
	}
	var working []struct {
		Board    string `db:"board_id"`
		Assignee string `db:"assigned_to"`
		ID       int64  `db:"id"`
		Title    string `db:"title"`
	}
	if err := rd.SelectContext(ctx, &working, `SELECT board_id, assigned_to, id, title FROM board_tasks WHERE `+holdsSlotSQL+` AND COALESCE(assigned_to, '') <> '' ORDER BY id`); err != nil {
		return nil, err
	}
	var waiting []struct {
		PoolID    int64   `db:"pool_id"`
		ID        int64   `db:"id"`
		Title     string  `db:"title"`
		Priority  string  `db:"priority"`
		GoalID    *int64  `db:"goal_id"`
		GoalTitle *string `db:"goal_title"`
		CreatedAt string  `db:"created_at"`
		Quiet     bool    `db:"quiet"`
	}
	if err := rd.SelectContext(ctx, &waiting,
		`SELECT tp.pool_id AS pool_id, board_tasks.id AS id, board_tasks.title AS title, board_tasks.priority AS priority, board_tasks.goal_id AS goal_id, g.title AS goal_title,
		        board_tasks.created_at AS created_at, (`+parkedSQLOf("board_tasks")+` OR `+heldSQL+`) AS quiet
		 FROM board_tasks
		 JOIN board_task_pools tp ON tp.task_id = board_tasks.id
		 JOIN board_pools p ON p.id = tp.pool_id AND p.board_id = board_tasks.board_id
		 LEFT JOIN board_goals g ON g.id = board_tasks.goal_id AND g.board_id = board_tasks.board_id
		 WHERE board_tasks.status = 'pending' AND COALESCE(board_tasks.assigned_to, '') = ''
		 ORDER BY CASE board_tasks.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, board_tasks.created_at, board_tasks.id`); err != nil {
		return nil, err
	}
	var picked []struct {
		PoolID      int64   `db:"pool_id"`
		ID          int64   `db:"id"`
		Title       string  `db:"title"`
		Priority    string  `db:"priority"`
		Agent       string  `db:"agent"`
		Status      string  `db:"status"`
		Outcome     string  `db:"outcome"`
		GoalID      *int64  `db:"goal_id"`
		GoalTitle   *string `db:"goal_title"`
		PickedUpAt  string  `db:"picked_up_at"`
		CompletedAt *string `db:"completed_at"`
		Total       int     `db:"total"`
		Completed   int     `db:"completed"`
		Failed      int     `db:"failed"`
	}
	// One statement for every pool: the window functions number each pool's pickups newest first and count its totals, so the cap cuts the list and not the counts.
	if err := rd.SelectContext(ctx, &picked,
		`SELECT pool_id, id, title, priority, agent, status, outcome, goal_id, goal_title, picked_up_at, completed_at, total, completed, failed FROM (
		   SELECT pp.pool_id AS pool_id, t.id AS id, t.title AS title, t.priority AS priority, pp.agent AS agent, t.status AS status, COALESCE(w.lst_outcome, '') AS outcome,
		          t.goal_id AS goal_id, g.title AS goal_title, pp.picked_up_at AS picked_up_at, t.completed_at AS completed_at,
		          ROW_NUMBER() OVER (PARTITION BY pp.pool_id ORDER BY pp.picked_up_at DESC, pp.id DESC) AS rn,
		          COUNT(*) OVER (PARTITION BY pp.pool_id) AS total,
		          SUM(CASE WHEN t.status = 'completed' AND COALESCE(w.lst_outcome, '') <> 'failed' THEN 1 ELSE 0 END) OVER (PARTITION BY pp.pool_id) AS completed,
		          SUM(CASE WHEN COALESCE(w.lst_outcome, '') = 'failed' THEN 1 ELSE 0 END) OVER (PARTITION BY pp.pool_id) AS failed
		   FROM board_pool_pickups pp
		   JOIN board_tasks t ON t.id = pp.task_id
		   LEFT JOIN task_workflows w ON w.task_id = t.id
		   LEFT JOIN board_goals g ON g.id = t.goal_id AND g.board_id = t.board_id
		 ) WHERE rn <= `+strconv.Itoa(PoolHistoryMax)+` ORDER BY pool_id, rn`); err != nil {
		return nil, err
	}
	archived, err := s.ArchivedBoards(ctx)
	if err != nil {
		return nil, err
	}

	// Who is asleep and whose session is gone, from the sessions database when it is attached.
	sessionOf := map[string]string{} // board + "\x00" + lower(member) -> session id
	var uuids []string
	seen := map[string]bool{}
	key := func(board, member string) string { return board + "\x00" + strings.ToLower(member) }
	for _, sub := range subs {
		if sub.SessionName == nil || strings.TrimSpace(*sub.SessionName) == "" {
			continue
		}
		id := naming.SessionIDFromName(*sub.SessionName)
		sessionOf[key(sub.Board, sub.ID)] = id
		if !seen[id] {
			seen[id] = true
			uuids = append(uuids, id)
		}
	}
	asleep, gone := map[string]bool{}, map[string]bool{}
	if s.sessionsDB != nil {
		for start := 0; start < len(uuids); start += idChunkSize {
			chunk := uuids[start:min(start+idChunkSize, len(uuids))]
			args := make([]any, len(chunk))
			for i, id := range chunk {
				args[i] = id
			}
			var rows []struct {
				ID     string `db:"session_id"`
				Asleep bool   `db:"asleep"`
				Gone   bool   `db:"gone"`
			}
			if err := s.sessionsDB.SelectContext(ctx, &rows, `SELECT session_id, COALESCE(is_sleeping, 0) = 1 AS asleep, (COALESCE(is_archived, 0) = 1 OR (status = 'inactive' AND stopped_at IS NOT NULL)) AS gone
				FROM live_sessions WHERE session_id IN (`+sqlmarks.Marks(len(chunk))+`)`, args...); err != nil {
				return nil, err
			}
			for _, r := range rows {
				asleep[r.ID], gone[r.ID] = r.Asleep, r.Gone
			}
		}
	}

	type task struct {
		id    int64
		title string
		n     int
	}
	doing := map[string]*task{} // the member's oldest task in progress, and how many they have
	for _, w := range working {
		k := key(w.Board, w.Assignee)
		if t := doing[k]; t != nil {
			t.n++
			continue
		}
		doing[k] = &task{id: w.ID, title: w.Title, n: 1}
	}
	team := map[string][]string{}   // board -> its Team pool's members: every active member but the Orchestrators
	active := map[string]bool{}     // key(board, member): an active member of the board
	boardsWithMembers := []string{} // in the order read
	for _, sub := range subs {
		if _, ok := team[sub.Board]; !ok {
			team[sub.Board] = []string{}
			boardsWithMembers = append(boardsWithMembers, sub.Board)
		}
		active[key(sub.Board, sub.ID)] = true
		if !isOrchestrator(sub.ID, sub.JobTitle, sub.CanPeek) {
			team[sub.Board] = append(team[sub.Board], sub.ID)
		}
	}
	explicit := map[int64][]string{}
	for _, l := range links {
		explicit[l.PoolID] = append(explicit[l.PoolID], l.Member)
	}
	member := func(board, name string) PoolMemberOverview {
		m := PoolMemberOverview{Name: name, State: PoolMemberIdle}
		k := key(board, name)
		sid, has := sessionOf[k]
		switch {
		case !active[k] || !has || gone[sid]:
			m.State = PoolMemberOffline
		case asleep[sid]:
			m.State = PoolMemberSleeping
		}
		if t := doing[k]; t != nil {
			m.TaskID, m.TaskTitle = t.id, t.title
			if m.State == PoolMemberIdle {
				m.State = PoolMemberWorking
			}
		}
		return m
	}
	build := func(board string, id int64, name string, builtin bool, template string, auto bool) PoolOverview {
		o := PoolOverview{Board: board, ID: id, Name: name, Builtin: builtin, Template: template, AutoLaunch: auto, Members: []PoolMemberOverview{}, QueuedTasks: []PoolQueuedTask{}, RecentPickups: []PoolPickedTask{}}
		names := explicit[id]
		if builtin {
			names = team[board]
		}
		for _, n := range names {
			o.Members = append(o.Members, member(board, n))
			if t := doing[key(board, n)]; t != nil {
				o.InProgressCount += t.n
			}
		}
		return o
	}

	out := make([]PoolOverview, 0, len(pools))
	at := map[int64]int{} // pool id -> index in out
	hasTeam := map[string]bool{}
	for _, p := range pools {
		if _, gone := archived[p.Board]; gone {
			continue
		}
		if p.Builtin {
			hasTeam[p.Board] = true
		}
		at[p.ID] = len(out)
		out = append(out, build(p.Board, p.ID, p.Name, p.Builtin, p.Template, p.AutoLaunch))
	}
	for _, w := range waiting {
		i, ok := at[w.PoolID]
		if !ok {
			continue
		}
		if w.Quiet {
			out[i].ParkedCount++
			continue
		}
		out[i].QueuedCount++
		if len(out[i].QueuedTasks) >= PoolQueuedMax {
			continue
		}
		q := PoolQueuedTask{ID: w.ID, Title: w.Title, Priority: w.Priority, CreatedAt: w.CreatedAt}
		if w.GoalID != nil {
			q.GoalID = *w.GoalID
		}
		if w.GoalTitle != nil {
			q.GoalTitle = *w.GoalTitle
		}
		out[i].QueuedTasks = append(out[i].QueuedTasks, q)
	}
	for _, p := range picked {
		i, ok := at[p.PoolID]
		if !ok {
			continue
		}
		o := &out[i]
		o.PickedUpCount, o.CompletedCount, o.FailedCount = p.Total, p.Completed, p.Failed
		e := PoolPickedTask{ID: p.ID, Title: p.Title, Priority: p.Priority, Agent: p.Agent, Status: p.Status, Outcome: p.Outcome, PickedUpAt: p.PickedUpAt}
		if p.GoalID != nil {
			e.GoalID = *p.GoalID
		}
		if p.GoalTitle != nil {
			e.GoalTitle = *p.GoalTitle
		}
		if p.CompletedAt != nil {
			e.CompletedAt = *p.CompletedAt
		}
		o.RecentPickups = append(o.RecentPickups, e)
	}
	// A board with members whose Team row is not made yet still has a Team pool: it goes first among that board's pools.
	for _, b := range boardsWithMembers {
		if _, gone := archived[b]; gone || hasTeam[b] {
			continue
		}
		t := build(b, 0, TeamPoolName, true, "", false)
		i := 0
		for i < len(out) && boardLess(out[i].Board, b) {
			i++
		}
		out = append(out, PoolOverview{})
		copy(out[i+1:], out[i:])
		out[i] = t
	}
	return out, nil
}

// boardLess orders board ids as the pools query does: without regard to case, then by the bytes.
func boardLess(a, b string) bool {
	if la, lb := strings.ToLower(a), strings.ToLower(b); la != lb {
		return la < lb
	}
	return a < b
}
