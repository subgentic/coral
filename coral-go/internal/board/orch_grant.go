package board

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"log"
	"strings"
	"time"
)

// The Operator's grant to a board's Orchestrator (#11432): a switch, off by default, that lets ONE session, the one the Operator names as the board's orchestrator seat, wake and sleep the agents seated on its own
// board and launch onto it, within caps; and the log of what agents did to the board's agents (launches by any agent, wakes and sleeps by the seat), kept whether the switch is on or off. The grant is written
// only by the Operator (the route checks the verified actor). The seat is a SESSION the Operator picked, not a member whose job title says "orchestrator": a title is chosen by whoever subscribes.

// Defaults and bounds of the grant.
const (
	DefaultOrchMaxPerHour = 10 // launches and wakes per hour on the board
	DefaultOrchMaxLive    = 8  // live agents on the board
	DefaultOrchIdleMin    = 5  // minutes an agent must have been idle before it may be put to sleep
	// TeamLaunchOrchMaxLive is the live cap of the grant a team launch seeds (#13891): five helpers besides the seat. The default of a board that has no row stays DefaultOrchMaxLive, and a
	// board with no row stays OFF: only a row written at creation turns the grant on by itself.
	TeamLaunchOrchMaxLive = 5
	// TeamLaunchSetBy is what the row of a seeded grant says wrote it.
	TeamLaunchSetBy   = "team launch"
	MaxOrchMaxPerHour = 100
	MaxOrchMaxLive    = 50
	MaxOrchIdleMin    = 120
	// DefaultOrchMaxTeams and MaxOrchMaxTeams: the teams the seat may have started and not archived at once (#27311, "Start new teams").
	DefaultOrchMaxTeams = 2
	MaxOrchMaxTeams     = 5
	// The defaults of the automations guardrails, and the bound a number setting takes (a day).
	DefaultAutomationsMax         = 10
	DefaultAutomationsMinInterval = 5
	MaxAutomationsMax             = 1000
	MaxAutomationsMinInterval     = 1440
)

// Lifecycle kinds in the log.
const (
	LifecycleLaunch  = "launch"
	LifecycleWake    = "wake"
	LifecycleSleep   = "sleep"
	LifecycleRestart = "restart" // counts toward the hour's cap like a wake (#15112)
	LifecycleStop    = "stop"    // the orchestrator stopped an agent's current turn
)

// OrchGrant is a board's grant: off unless Enabled, and then only for SeatSession.
type OrchGrant struct {
	Project string `json:"project"`
	Enabled bool   `json:"enabled"`
	// AutoWakeOnAssign wakes a sleeping assignee automatically when the Orchestrator seat assigns or reassigns a task to it (#28366). ON by default; counts only while Enabled is on.
	AutoWakeOnAssign bool `json:"auto_wake_on_assign"`
	StopEnabled      bool `json:"stop_enabled"` // separate switch for stop, off by default (#17348)
	// TeamsEnabled is the switch for starting new teams (#27311): off by default, on upgrade and for every new team (no seed sets it), and only ever on while Enabled is on.
	TeamsEnabled bool `json:"teams_enabled"`
	MaxTeams     int  `json:"max_teams"` // teams started by this board and not archived at once, 1 to MaxOrchMaxTeams
	// ResourcesEnabled lets the seat set a resource's runner fact and prelude and approve or deny its cleanup line, which were the Operator's alone (task #27682, the Operator 2026-12-18:
	// "you should also be able to set all of the resource queue stuff up"). ON by default, for every team (the Operator's call); it needs the main switch and counts for the seat only.
	ResourcesEnabled bool `json:"resources_enabled"`
	// AutomationsEnabled lets the seat make and manage its own team's scheduled jobs and workflows (#27679); off by default, and it counts only while Enabled is on.
	AutomationsEnabled bool `json:"automations_enabled"`
	// The guardrails of the switch above are settings, not rules (#27679, the Operator): how many automations the seat may hold (0: no limit), the least minutes between two runs of one it makes (0: none),
	// and whether a shell step it adds waits for the Operator's approval of its exact text (off: the seat may put shell steps in its own team's workflows).
	AutomationsMax                int    `json:"automations_max"`
	AutomationsMinIntervalMin     int    `json:"automations_min_interval"`
	AutomationsShellNeedsApproval bool   `json:"automations_shell_needs_approval"`
	SeatSession                   string `json:"seat_session,omitempty"`
	MaxPerHour                    int    `json:"max_per_hour"`
	MaxLive                       int    `json:"max_live"`
	IdleMin                       int    `json:"idle_minutes"`
	SetBy                         string `json:"set_by,omitempty"`
	SetAt                         string `json:"set_at,omitempty"`
}

// ErrOrchGrantInvalid: a value outside its bounds, or a switch turned on with no seat.
var ErrOrchGrantInvalid = errors.New("the grant is not valid")

func defaultOrchGrant(project string) OrchGrant {
	return OrchGrant{Project: project, AutoWakeOnAssign: true, ResourcesEnabled: true, MaxPerHour: DefaultOrchMaxPerHour, MaxLive: DefaultOrchMaxLive, IdleMin: DefaultOrchIdleMin, MaxTeams: DefaultOrchMaxTeams,
		AutomationsMax: DefaultAutomationsMax, AutomationsMinIntervalMin: DefaultAutomationsMinInterval, AutomationsShellNeedsApproval: true}
}

func (s *Store) ensureOrchSchema(ctx context.Context) error {
	for _, stmt := range []string{
		`CREATE TABLE IF NOT EXISTS board_orch_grant (
			project      TEXT PRIMARY KEY,
			enabled      INTEGER NOT NULL DEFAULT 0,
			seat_session TEXT NOT NULL DEFAULT '',
			max_per_hour INTEGER NOT NULL,
			max_live     INTEGER NOT NULL,
			idle_min     INTEGER NOT NULL,
			set_by       TEXT NOT NULL DEFAULT '',
			set_at       TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE TABLE IF NOT EXISTS board_lifecycle_log (
			id      INTEGER PRIMARY KEY AUTOINCREMENT,
			project TEXT NOT NULL,
			kind    TEXT NOT NULL,
			actor   TEXT NOT NULL,
			target  TEXT NOT NULL,
			status  TEXT NOT NULL,
			note    TEXT NOT NULL DEFAULT '',
			at      TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_lifecycle_project ON board_lifecycle_log(project, at)`,
		// Which team started which (#27311): one row per team an Orchestrator started. A team has one parent. The row is the record of who started it and what the parent's cap counts.
		`CREATE TABLE IF NOT EXISTS board_team_child (
			child        TEXT PRIMARY KEY,
			parent       TEXT NOT NULL,
			seat_session TEXT NOT NULL DEFAULT '',
			at           TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_team_child_parent ON board_team_child(parent)`,
		// The manager's private mark on an artifact (#11457): a guide never reads it, whatever board it is on. Keyed by the artifact's digest alone: the mark follows the content.
		// A clash between two people's directions on one target (#11457, S6): the ask Coral put to the Operator for it. While that ask is open, the same target is not filed again.
		`CREATE TABLE IF NOT EXISTS board_clashes (
			id         INTEGER PRIMARY KEY AUTOINCREMENT,
			project    TEXT NOT NULL,
			target     TEXT NOT NULL,
			ask_id     INTEGER NOT NULL,
			a_msg      INTEGER NOT NULL,
			b_msg      INTEGER NOT NULL,
			filed_by   TEXT NOT NULL,
			filed_at   TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_board_clashes_target ON board_clashes(project, target)`,
		// Who the seat is (task #28698): the session and the member (the agent's name) the Operator named, written by the server when the Operator saves the grant, when a team seeds it and when a restart moves it. It is the
		// one thing the seat's rebind after a restart trusts; a row without it, or whose seat is not the grant's, gets no rebind.
		`CREATE TABLE IF NOT EXISTS board_orch_seat_identity (
			project      TEXT PRIMARY KEY,
			seat_session TEXT NOT NULL,
			member       TEXT NOT NULL,
			set_at       TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS artifact_private (
			artifact_id TEXT PRIMARY KEY,
			set_by      TEXT NOT NULL DEFAULT '',
			set_at      TEXT NOT NULL DEFAULT ''
		)`,
	} {
		if _, err := s.db.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	if _, err := s.db.ExecContext(ctx, `ALTER TABLE board_orch_grant ADD COLUMN stop_enabled INTEGER NOT NULL DEFAULT 0`); err != nil && !strings.Contains(err.Error(), "duplicate column") {
		log.Printf("board: ALTER board_orch_grant ADD stop_enabled: %v", err)
	}
	for _, col := range []string{
		`ALTER TABLE board_orch_grant ADD COLUMN teams_enabled INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE board_orch_grant ADD COLUMN max_teams INTEGER NOT NULL DEFAULT 2`,
		`ALTER TABLE board_orch_grant ADD COLUMN automations_enabled INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE board_orch_grant ADD COLUMN automations_max INTEGER NOT NULL DEFAULT 10`,
		`ALTER TABLE board_orch_grant ADD COLUMN automations_min_interval INTEGER NOT NULL DEFAULT 5`,
		`ALTER TABLE board_orch_grant ADD COLUMN automations_shell_approval INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE board_orch_grant ADD COLUMN resources_enabled INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE board_orch_grant ADD COLUMN auto_wake_on_assign INTEGER NOT NULL DEFAULT 1`,
	} {
		if _, err := s.db.ExecContext(ctx, col); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			log.Printf("board: %s: %v", col, err)
		}
	}
	return nil
}

// GetOrchGrant is the board's grant; a board that has none has the switch off with the default caps. There is no default ON for an existing team: only a new team's launch seeds a grant (SeedOrchGrant, #13891;
// #19507, narrowed 2026-11-18 by the Operator: current teams' permissions do not change).
func (s *Store) GetOrchGrant(ctx context.Context, project string) (OrchGrant, error) {
	g := defaultOrchGrant(project)
	var row struct {
		Enabled            int    `db:"enabled"`
		AutoWakeOnAssign   int    `db:"auto_wake_on_assign"`
		StopEnabled        int    `db:"stop_enabled"`
		TeamsEnabled       int    `db:"teams_enabled"`
		MaxTeams           int    `db:"max_teams"`
		AutomationsEnabled int    `db:"automations_enabled"`
		AutoMax            int    `db:"automations_max"`
		AutoMinInterval    int    `db:"automations_min_interval"`
		AutoShellApproval  int    `db:"automations_shell_approval"`
		Resources          int    `db:"resources_enabled"`
		SeatSession        string `db:"seat_session"`
		MaxPerHour         int    `db:"max_per_hour"`
		MaxLive            int    `db:"max_live"`
		IdleMin            int    `db:"idle_min"`
		SetBy              string `db:"set_by"`
		SetAt              string `db:"set_at"`
	}
	err := s.reader().GetContext(ctx, &row, `SELECT enabled, auto_wake_on_assign, stop_enabled, teams_enabled, max_teams, automations_enabled, automations_max, automations_min_interval, automations_shell_approval, resources_enabled, seat_session, max_per_hour, max_live, idle_min, set_by, set_at FROM board_orch_grant WHERE project = ?`, project)
	if errors.Is(err, sql.ErrNoRows) {
		return g, nil
	}
	if err != nil {
		return g, err
	}
	g.TeamsEnabled, g.MaxTeams = row.TeamsEnabled != 0 && row.Enabled != 0, row.MaxTeams // never on without the main switch, whatever a row says
	if g.MaxTeams < 1 || g.MaxTeams > MaxOrchMaxTeams {
		g.MaxTeams = DefaultOrchMaxTeams
	}
	g.AutomationsEnabled, g.AutomationsMax, g.AutomationsMinIntervalMin, g.AutomationsShellNeedsApproval = row.AutomationsEnabled != 0, row.AutoMax, row.AutoMinInterval, row.AutoShellApproval != 0
	g.Enabled, g.AutoWakeOnAssign, g.StopEnabled, g.ResourcesEnabled, g.SeatSession, g.MaxPerHour, g.MaxLive, g.IdleMin, g.SetBy, g.SetAt = row.Enabled != 0, row.AutoWakeOnAssign != 0, row.StopEnabled != 0, row.Resources != 0, row.SeatSession, row.MaxPerHour, row.MaxLive, row.IdleMin, row.SetBy, row.SetAt
	return g, nil
}

// SetOrchGrant writes the grant. The caller (the route) has decided the writer is the verified Operator; by is who is recorded. Turning it on needs a seat; values outside their bounds are refused.
func (s *Store) SetOrchGrant(ctx context.Context, g OrchGrant, by string) error {
	g.SeatSession = strings.TrimSpace(g.SeatSession)
	if g.MaxPerHour < 1 || g.MaxPerHour > MaxOrchMaxPerHour || g.MaxLive < 1 || g.MaxLive > MaxOrchMaxLive || g.IdleMin < 1 || g.IdleMin > MaxOrchIdleMin {
		return fmt.Errorf("%w: caps out of range", ErrOrchGrantInvalid)
	}
	if g.MaxTeams == 0 {
		g.MaxTeams = DefaultOrchMaxTeams
	}
	if g.MaxTeams < 1 || g.MaxTeams > MaxOrchMaxTeams {
		return fmt.Errorf("%w: teams at once out of range", ErrOrchGrantInvalid)
	}
	if g.AutomationsMax < 0 || g.AutomationsMax > MaxAutomationsMax || g.AutomationsMinIntervalMin < 0 || g.AutomationsMinIntervalMin > MaxAutomationsMinInterval {
		return fmt.Errorf("%w: automations limits out of range", ErrOrchGrantInvalid)
	}
	if g.Enabled && g.SeatSession == "" {
		return fmt.Errorf("%w: a seat is required to turn it on", ErrOrchGrantInvalid)
	}
	enabled := 0
	if g.Enabled {
		enabled = 1
	}
	autoWakeOnAssign := 0
	if g.AutoWakeOnAssign {
		autoWakeOnAssign = 1
	}
	stopEnabled := 0
	if g.StopEnabled {
		stopEnabled = 1
	}
	resources := 0
	if g.ResourcesEnabled {
		resources = 1
	}
	teamsEnabled := 0
	if g.TeamsEnabled && g.Enabled { // starting teams needs the main switch: with it off the switch is stored off
		teamsEnabled = 1
	}
	automationsEnabled := 0
	if g.AutomationsEnabled {
		automationsEnabled = 1
	}
	shellApproval := 0
	if g.AutomationsShellNeedsApproval {
		shellApproval = 1
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_orch_grant (project, enabled, auto_wake_on_assign, stop_enabled, teams_enabled, max_teams, automations_enabled, automations_max, automations_min_interval, automations_shell_approval, resources_enabled, seat_session, max_per_hour, max_live, idle_min, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(project) DO UPDATE SET enabled = excluded.enabled, auto_wake_on_assign = excluded.auto_wake_on_assign, stop_enabled = excluded.stop_enabled, teams_enabled = excluded.teams_enabled, max_teams = excluded.max_teams, automations_enabled = excluded.automations_enabled, automations_max = excluded.automations_max, automations_min_interval = excluded.automations_min_interval, automations_shell_approval = excluded.automations_shell_approval, resources_enabled = excluded.resources_enabled, seat_session = excluded.seat_session, max_per_hour = excluded.max_per_hour, max_live = excluded.max_live, idle_min = excluded.idle_min, set_by = excluded.set_by, set_at = excluded.set_at`,
		g.Project, enabled, autoWakeOnAssign, stopEnabled, teamsEnabled, g.MaxTeams, automationsEnabled, g.AutomationsMax, g.AutomationsMinIntervalMin, shellApproval, resources, g.SeatSession, g.MaxPerHour, g.MaxLive, g.IdleMin, by, nowUTC())
	return err
}

// MoveOrchSeat points the board's seat at the session the Operator's Restart made, but only while the seat is still the session it replaced: one compare-and-set, so a seat the Operator re-pointed meanwhile is
// never overwritten. It reports whether the seat moved. Every other setting of the grant stays as it was (#23852).
func (s *Store) MoveOrchSeat(ctx context.Context, project, from, to, by string) (bool, error) {
	from, to = strings.TrimSpace(from), strings.TrimSpace(to)
	if project == "" || from == "" || to == "" || from == to {
		return false, nil
	}
	res, err := s.db.ExecContext(ctx, `UPDATE board_orch_grant SET seat_session = ?, set_by = ?, set_at = ? WHERE project = ? AND seat_session = ?`, to, by, nowUTC(), project, from)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err == nil && n > 0 { // the identity follows the seat; one that was not the seat's stays as it was and so gets no rebind
		if _, ierr := s.db.ExecContext(ctx, `UPDATE board_orch_seat_identity SET seat_session = ?, set_at = ? WHERE project = ? AND seat_session = ?`, to, nowUTC(), project, from); ierr != nil {
			log.Printf("board: the seat identity of %s did not follow the seat: %v", project, ierr)
		}
	}
	return n > 0, err
}

// OrchSeatIdentity is the recorded identity of a board's seat.
type OrchSeatIdentity struct {
	SeatSession string
	Member      string
}

// RecordOrchSeatIdentity stores who the seat is: the session and its member (the agent's name). Called only where the Operator's own act names or seeds the seat (task #28698).
func (s *Store) RecordOrchSeatIdentity(ctx context.Context, project, seatSession, member string) error {
	project, seatSession, member = strings.TrimSpace(project), strings.TrimSpace(seatSession), strings.TrimSpace(member)
	if project == "" || seatSession == "" || member == "" {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_orch_seat_identity (project, seat_session, member, set_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(project) DO UPDATE SET seat_session = excluded.seat_session, member = excluded.member, set_at = excluded.set_at`, project, seatSession, member, nowUTC())
	return err
}

// GetOrchSeatIdentity is the recorded identity of the board's seat; ok is false when none was recorded.
func (s *Store) GetOrchSeatIdentity(ctx context.Context, project string) (OrchSeatIdentity, bool, error) {
	var row struct {
		Seat   string `db:"seat_session"`
		Member string `db:"member"`
	}
	err := s.reader().GetContext(ctx, &row, `SELECT seat_session, member FROM board_orch_seat_identity WHERE project = ?`, project)
	if errors.Is(err, sql.ErrNoRows) {
		return OrchSeatIdentity{}, false, nil
	}
	if err != nil {
		return OrchSeatIdentity{}, false, err
	}
	return OrchSeatIdentity{SeatSession: row.Seat, Member: row.Member}, true, nil
}

// OrchSeatProjects are the boards whose grant is ON and has a seat: the ones a restart can leave with a stale seat (task #28698). An OFF grant is never looked at.
func (s *Store) OrchSeatProjects(ctx context.Context) ([]string, error) {
	var out []string
	err := s.reader().SelectContext(ctx, &out, `SELECT project FROM board_orch_grant WHERE enabled = 1 AND seat_session != '' ORDER BY project`)
	return out, err
}

// SeedOrchGrant writes the grant a new team starts with (#13891): the switch ON, the Orchestrator the Operator's own launch started as the seat, five live helpers and the usual hourly and idle caps, set by "team
// launch". It is ONE insert that does nothing when the board already has a row, so it never overwrites a grant the Operator saved (off included) or a seat they chose, and a re-launch, a join or a title never
// changes the seat. It reports whether it wrote the row. The caller has decided the launch is the Operator's own (a person, never an agent token) and that the team is new.
func (s *Store) SeedOrchGrant(ctx context.Context, project, seatSession string) (bool, error) {
	seatSession = strings.TrimSpace(seatSession)
	if project == "" || seatSession == "" {
		return false, nil
	}
	res, err := s.db.ExecContext(ctx, `INSERT INTO board_orch_grant (project, enabled, stop_enabled, seat_session, max_per_hour, max_live, idle_min, set_by, set_at) VALUES (?, 1, 1, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(project) DO NOTHING`, project, seatSession, DefaultOrchMaxPerHour, TeamLaunchOrchMaxLive, DefaultOrchIdleMin, TeamLaunchSetBy, nowUTC())
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// NotOperatorLaunchSetBy is what the row of a team made by someone other than the Operator says wrote it (#19507).
const NotOperatorLaunchSetBy = "team launch (not the Operator)"

// SeedOrchGrantOff writes the OFF grant a new team starts with when the Operator did not launch it (an agent, or a Hub user at the Launch tier): the default that gives a board's one Orchestrator the
// agent-management switches (#19507) is for the Operator's own teams, so a team someone else makes starts with none, until the Operator turns it on. Insert-if-absent: a grant already there is kept.
func (s *Store) SeedOrchGrantOff(ctx context.Context, project string) error {
	if project == "" {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_orch_grant (project, enabled, stop_enabled, resources_enabled, seat_session, max_per_hour, max_live, idle_min, set_by, set_at) VALUES (?, 0, 0, 0, '', ?, ?, ?, ?, ?)
		ON CONFLICT(project) DO NOTHING`, project, DefaultOrchMaxPerHour, DefaultOrchMaxLive, DefaultOrchIdleMin, NotOperatorLaunchSetBy, nowUTC())
	return err
}

// LaunchedSessionNotePrefix starts the note of a finished launch row that names the session the launch made (#13903), so a team's live cap can count the agents its members started wherever they were placed.
const LaunchedSessionNotePrefix = "session "

// LaunchedSessionIDs are the sessions the team's finished launches made, newest first (at most limit): the ids in the notes of its 'ok' launch rows.
func (s *Store) LaunchedSessionIDs(ctx context.Context, project string, limit int) ([]string, error) {
	var notes []string
	if err := s.reader().SelectContext(ctx, &notes, `SELECT note FROM board_lifecycle_log WHERE project = ? AND kind = 'launch' AND status = 'ok' AND note LIKE ? ORDER BY id DESC LIMIT ?`, project, LaunchedSessionNotePrefix+"%", limit); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(notes))
	for _, n := range notes {
		if id := strings.TrimSpace(strings.TrimPrefix(n, LaunchedSessionNotePrefix)); id != "" {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// LifecycleEntry is one row of the log.
type LifecycleEntry struct {
	ID      int64  `db:"id" json:"id"`
	Project string `db:"project" json:"project"`
	Kind    string `db:"kind" json:"kind"`
	Actor   string `db:"actor" json:"actor"`
	Target  string `db:"target" json:"target"`
	Status  string `db:"status" json:"status"` // reserved (in flight), ok, failed
	Note    string `db:"note" json:"note,omitempty"`
	At      string `db:"at" json:"at"`
}

// The caps a reservation is checked against.
var (
	ErrLifecycleCapHour = errors.New("the hourly limit of launches and wakes on this board is used up")
	ErrLifecycleCapLive = errors.New("the limit of live agents on this board is reached")
)

// LifecycleCaps are what a reservation must stay within: launches and wakes in the last hour, and the live agents of the board (Live is read by the caller just before; reservations still in flight count too).
type LifecycleCaps struct {
	MaxPerHour int
	MaxLive    int
	Live       int
}

// inFlightFor is how long a reservation that was never finished counts as an agent about to be live.
const inFlightFor = 2 * time.Minute

// ReserveLifecycle writes a log row for an action about to be taken and, when caps is not nil, only if the caps allow it: the check and the write are ONE statement, so two requests at once cannot both pass the same
// cap. A launch or a wake counts toward both; a refused one writes nothing and says which cap (ErrLifecycleCapHour, ErrLifecycleCapLive). The row is 'reserved' until FinishLifecycle says how it went. Names are cleaned
// and cut by the caller; the log keeps what it is given.
func (s *Store) ReserveLifecycle(ctx context.Context, project, kind, actor, target string, caps *LifecycleCaps) (int64, error) {
	now := time.Now().UTC()
	if caps == nil {
		res, err := s.db.ExecContext(ctx, `INSERT INTO board_lifecycle_log (project, kind, actor, target, status, at) VALUES (?, ?, ?, ?, 'reserved', ?)`, project, kind, actor, target, now.UTC().Format(timefmt.Layout))
		if err != nil {
			return 0, err
		}
		return res.LastInsertId()
	}
	hourAgo := now.Add(-time.Hour).UTC().Format(timefmt.Layout)
	flightAgo := now.Add(-inFlightFor).UTC().Format(timefmt.Layout)
	res, err := s.db.ExecContext(ctx, `INSERT INTO board_lifecycle_log (project, kind, actor, target, status, at)
		SELECT ?, ?, ?, ?, 'reserved', ?
		WHERE (SELECT COUNT(*) FROM board_lifecycle_log WHERE project = ? AND kind IN ('launch', 'wake', 'restart', 'stop') AND status != 'failed' AND at > ?) < ?
		  AND ? + (SELECT COUNT(*) FROM board_lifecycle_log WHERE project = ? AND kind IN ('launch', 'wake') AND status = 'reserved' AND at > ?) < ?`,
		project, kind, actor, target, now.UTC().Format(timefmt.Layout),
		project, hourAgo, caps.MaxPerHour,
		caps.Live, project, flightAgo, caps.MaxLive)
	if err != nil {
		return 0, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		var inHour int
		_ = s.reader().GetContext(ctx, &inHour, `SELECT COUNT(*) FROM board_lifecycle_log WHERE project = ? AND kind IN ('launch', 'wake', 'restart', 'stop') AND status != 'failed' AND at > ?`, project, hourAgo)
		if inHour >= caps.MaxPerHour {
			return 0, ErrLifecycleCapHour
		}
		return 0, ErrLifecycleCapLive
	}
	return res.LastInsertId()
}

// FinishLifecycle records how a reserved action went: "ok" or "failed" (a failed one stops counting against the hourly cap), with a short note.
func (s *Store) FinishLifecycle(ctx context.Context, id int64, status, note string) error {
	if status != "ok" && status != "failed" {
		status = "failed"
	}
	if r := []rune(note); len(r) > 200 {
		note = string(r[:200])
	}
	_, err := s.db.ExecContext(ctx, `UPDATE board_lifecycle_log SET status = ?, note = ? WHERE id = ?`, status, note, id)
	return err
}

// LifecycleLog is the newest rows of a board's log, newest first.
func (s *Store) LifecycleLog(ctx context.Context, project string, limit int) ([]LifecycleEntry, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var rows []LifecycleEntry
	err := s.reader().SelectContext(ctx, &rows, `SELECT id, project, kind, actor, target, status, note, at FROM board_lifecycle_log WHERE project = ? ORDER BY id DESC LIMIT ?`, project, limit)
	return rows, err
}

// The record of which team started which (#27311). A team an Orchestrator starts has ONE parent, written in the same statement that reserves the parent's slot, so two requests at once cannot both pass the cap.
var (
	// ErrTeamLimit: the parent already has its limit of teams it started that are not archived.
	ErrTeamLimit = errors.New("this team has already started as many teams as the Operator allows")
	// ErrTeamChildExists: the team already has a parent (or is itself recorded); a team is started once.
	ErrTeamChildExists = errors.New("that team was already started by a team")
)

// TeamChild is one row: child was started by parent, from the session seat_session.
type TeamChild struct {
	Child       string `db:"child" json:"child"`
	Parent      string `db:"parent" json:"parent"`
	SeatSession string `db:"seat_session" json:"seat_session,omitempty"`
	At          string `db:"at" json:"at"`
}

// ReserveTeamChild records that parent starts child, only while parent has fewer than max teams it started that are not archived: the count and the write are ONE statement. An archived child frees its slot; a
// removed child's row is deleted with it. The slot is held until ReleaseTeamChild (the launch failed before any agent started) or for good.
func (s *Store) ReserveTeamChild(ctx context.Context, parent, child, seatSession string, max int) error {
	parent, child = strings.TrimSpace(parent), strings.TrimSpace(child)
	if parent == "" || child == "" || parent == child || max < 1 {
		return fmt.Errorf("%w: a parent, a different child and a limit of one or more are needed", ErrOrchGrantInvalid)
	}
	res, err := s.db.ExecContext(ctx, `INSERT INTO board_team_child (child, parent, seat_session, at)
		SELECT ?, ?, ?, ?
		WHERE (SELECT COUNT(*) FROM board_team_child WHERE parent = ? AND child NOT IN (SELECT project FROM board_settings WHERE key = 'archived' AND value = 'true')) < ?
		ON CONFLICT(child) DO NOTHING`, child, parent, seatSession, nowUTC(), parent, max)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		var exists int
		if err := s.reader().GetContext(ctx, &exists, `SELECT COUNT(*) FROM board_team_child WHERE child = ?`, child); err == nil && exists > 0 {
			return ErrTeamChildExists
		}
		return ErrTeamLimit
	}
	return nil
}

// ReleaseTeamChild frees a slot reserved for child: the launch failed before it made anything.
func (s *Store) ReleaseTeamChild(ctx context.Context, child string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM board_team_child WHERE child = ?`, child)
	return err
}

// TeamParent is the team that started child; ok is false for a team the Operator made.
func (s *Store) TeamParent(ctx context.Context, child string) (parent string, ok bool, err error) {
	err = s.reader().GetContext(ctx, &parent, `SELECT parent FROM board_team_child WHERE child = ?`, child)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return parent, err == nil, err
}

// TeamChildrenSince are the linked teams started at or after since, oldest first, archived ones left out.
func (s *Store) TeamChildrenSince(ctx context.Context, since time.Time) ([]TeamChild, error) {
	var rows []TeamChild
	err := s.reader().SelectContext(ctx, &rows, `SELECT child, parent, seat_session, at FROM board_team_child
		WHERE at >= ? AND child NOT IN (SELECT project FROM board_settings WHERE key = 'archived' AND value = 'true') ORDER BY at, child`, since.UTC().Format(timefmt.Layout))
	return rows, err
}

// TeamChildren are the teams parent started, oldest first, archived ones included.
func (s *Store) TeamChildren(ctx context.Context, parent string) ([]TeamChild, error) {
	var rows []TeamChild
	err := s.reader().SelectContext(ctx, &rows, `SELECT child, parent, seat_session, at FROM board_team_child WHERE parent = ? ORDER BY at, child`, parent)
	return rows, err
}

// OrchSeatMayDefineResources reports whether sessionID is the seat of project's grant with the main switch and the resources switch on (task #27682): the one session that may set a resource's runner
// fact and prelude and decide its cleanup line besides the Operator. Fail closed: no row, no seat, a switch off or a read error all answer false.
func (s *Store) OrchSeatMayDefineResources(ctx context.Context, project, sessionID string) bool {
	if project == "" || strings.TrimSpace(sessionID) == "" {
		return false
	}
	g, err := s.GetOrchGrant(ctx, project)
	return err == nil && g.Enabled && g.ResourcesEnabled && g.SeatSession != "" && g.SeatSession == sessionID
}

// ErrTeamParentCycle: linking child under parent would make a team its own ancestor.
var ErrTeamParentCycle = errors.New("a team cannot be started by a team it started")

// SetTeamParent is the Operator's record that parent started child (task #30721): it links a team that was launched before the link was kept, or launched by hand, so the launching team's Orchestrator can
// manage it (within the launching team's own grant). An empty parent clears the link. It never takes a slot of the parent's start limit and never links a team to itself or to one of its own descendants.
func (s *Store) SetTeamParent(ctx context.Context, child, parent string) error {
	child, parent = strings.TrimSpace(child), strings.TrimSpace(parent)
	if child == "" {
		return fmt.Errorf("%w: a team is needed", ErrOrchGrantInvalid)
	}
	if parent == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM board_team_child WHERE child = ?`, child)
		return err
	}
	if parent == child {
		return fmt.Errorf("%w: a team cannot be started by itself", ErrOrchGrantInvalid)
	}
	for at, hops := parent, 0; at != "" && hops < 64; hops++ { // walk up from the new parent: meeting child would close a loop
		if at == child {
			return ErrTeamParentCycle
		}
		up, _, err := s.TeamParent(ctx, at)
		if err != nil {
			return err
		}
		at = up
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_team_child (child, parent, seat_session, at) VALUES (?, ?, '', ?)
		ON CONFLICT(child) DO UPDATE SET parent = excluded.parent, seat_session = '', at = excluded.at`, child, parent, nowUTC())
	return err
}
