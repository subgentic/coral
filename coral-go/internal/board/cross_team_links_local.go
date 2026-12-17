package board

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
)

// Same-computer team links (#9893, the design note of #9875): a link is an entry {server: "local", cross_team_id: <sender>} on the TARGET board's cross_team_allowed list, one direction per
// entry ("A may message B" lives on B). coral-board link writes both directions in one transaction by default. Every function here works on the same list the settings route edits, so the
// dashboard, the settings route and the command line see one set of links; nothing here changes whether the list is enforced (the global switch cross_team_allowlist does that).

// LocalLinkEdit adds or removes one sender on one target board's list.
type LocalLinkEdit struct {
	Target string        // the board whose list changes (its id)
	Sender AllowedSender // the sender on this Coral: Server is forced to LocalServer; Files is the grant (nil leaves an existing entry's as it is, and a new entry's absent)
	Remove bool
	// launched marks the entry as written by a team launch (#27312). Unexported: no route can set it; Sender.Launched is never read.
	launched bool
}

// LocalLinkChange is one board's list before and after an ApplyLocalLinks, for the audit log.
type LocalLinkChange struct {
	Target        string
	Before, After []AllowedSender
}

// ErrLinkListFull is a target board whose list is at MaxAllowedSenders.
var ErrLinkListFull = errors.New("the board's list of senders is full")

// ApplyLocalLinks applies edits in ONE transaction: all of them or none. An entry already there is updated (its files grant, its label), never duplicated; removing one that is not there is
// fine. A board is not linked to itself (selfIDs maps a target to its own cross-team id). Only the boards whose list changed are returned.
func (s *Store) ApplyLocalLinks(ctx context.Context, edits []LocalLinkEdit, selfIDs map[string]string) ([]LocalLinkChange, error) {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	lists := map[string][]AllowedSender{}
	before := map[string][]AllowedSender{}
	var order []string
	load := func(target string) error {
		if _, ok := lists[target]; ok {
			return nil
		}
		var raw string
		err := tx.GetContext(ctx, &raw, `SELECT value FROM board_settings WHERE project = ? AND key = ?`, target, settingCrossTeamAllowed)
		var list []AllowedSender
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil {
			if jerr := json.Unmarshal([]byte(raw), &list); jerr != nil {
				return fmt.Errorf("the stored list of senders of %q cannot be read, so it is not changed: %w", target, jerr) // never replace what cannot be read
			}
		}
		lists[target] = list
		before[target] = append([]AllowedSender(nil), list...)
		order = append(order, target)
		return nil
	}
	for _, e := range edits {
		if !ValidCrossTeamID(e.Sender.CrossTeamID) {
			return nil, fmt.Errorf("%q is not a board's cross-team id", e.Sender.CrossTeamID)
		}
		if selfIDs[e.Target] == e.Sender.CrossTeamID {
			return nil, errors.New("a board is not linked to itself")
		}
		if err := load(e.Target); err != nil {
			return nil, err
		}
		list := lists[e.Target]
		at := -1
		for i, x := range list {
			if x.Server == LocalServer && x.CrossTeamID == e.Sender.CrossTeamID {
				at = i
				break
			}
		}
		switch {
		case e.Remove && at >= 0:
			list = append(list[:at:at], list[at+1:]...)
		case e.Remove:
		case at >= 0:
			if e.Sender.Files != nil {
				v := *e.Sender.Files
				list[at].Files = &v
			}
			if l := CleanClaimedLabel(e.Sender.Label); l != "" {
				list[at].Label = l
			}
			list[at].Launched = list[at].Launched || e.launched
		default:
			if len(list) >= MaxAllowedSenders {
				return nil, ErrLinkListFull
			}
			n := AllowedSender{Server: LocalServer, CrossTeamID: e.Sender.CrossTeamID, Label: CleanClaimedLabel(e.Sender.Label), Launched: e.launched}
			if e.Sender.Files != nil {
				v := *e.Sender.Files
				n.Files = &v
			}
			list = append(list, n)
		}
		lists[e.Target] = list
	}
	var changes []LocalLinkChange
	for _, target := range order {
		raw, err := json.Marshal(nonNilList(lists[target]))
		if err != nil {
			return nil, err
		}
		old, _ := json.Marshal(nonNilList(before[target]))
		if string(raw) == string(old) {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO board_settings (project, key, value) VALUES (?, ?, ?)
			ON CONFLICT (project, key) DO UPDATE SET value = excluded.value`, target, settingCrossTeamAllowed, string(raw)); err != nil {
			return nil, err
		}
		changes = append(changes, LocalLinkChange{Target: target, Before: before[target], After: lists[target]})
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return changes, nil
}

func nonNilList(l []AllowedSender) []AllowedSender {
	if l == nil {
		return []AllowedSender{}
	}
	return l
}

// LocalLinkTo is one board that lists a sender, for a view of who a team may message.
type LocalLinkTo struct {
	Target string // the board that lists the sender (its id)
	Files  *bool
}

// BoardsListing returns the boards (by id) whose list holds the local sender id, with the entry's files grant: the teams that sender may message.
func (s *Store) BoardsListing(ctx context.Context, senderID string) ([]LocalLinkTo, error) {
	if !ValidCrossTeamID(senderID) {
		return nil, nil
	}
	var rows []struct {
		Project string `db:"project"`
		Value   string `db:"value"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT project, value FROM board_settings WHERE key = ? AND instr(value, ?) > 0`, settingCrossTeamAllowed, senderID); err != nil {
		return nil, err
	}
	var out []LocalLinkTo
	for _, r := range rows {
		var list []AllowedSender
		if json.Unmarshal([]byte(r.Value), &list) != nil {
			continue
		}
		for _, e := range list {
			if e.Server == LocalServer && e.CrossTeamID == senderID {
				out = append(out, LocalLinkTo{Target: r.Project, Files: e.Files})
				break
			}
		}
	}
	return out, nil
}

// LinkLaunchedTeams writes the link a team launch makes (#27312): both entries, files off, both marked launched, in one transaction, and each logged on its board as actor's edit. Only the launch route calls it,
// before the first member starts: when it fails no entry is written and nothing should be started. Both boards must exist.
func (s *Store) LinkLaunchedTeams(ctx context.Context, parent, child, actor string) error {
	if parent == "" || child == "" || parent == child {
		return errors.New("a launch link needs two different teams")
	}
	// Only a team that parent's launch reserved (ReserveTeamChild) is linked this way: never two teams that already existed (#27313, Security's note on #27312).
	if recorded, ok, err := s.TeamParent(ctx, child); err != nil {
		return err
	} else if !ok || recorded != parent {
		return fmt.Errorf("%w: %q was not started by %q", ErrNotLaunchedTeam, child, parent)
	}
	parentID, ok, err := s.CrossTeamID(ctx, parent)
	if err != nil || !ok {
		return fmt.Errorf("team %q has no cross-team id to link: %w", parent, errors.Join(err, errNoCrossTeamID))
	}
	childID, ok, err := s.CrossTeamID(ctx, child)
	if err != nil || !ok {
		return fmt.Errorf("team %q has no cross-team id to link: %w", child, errors.Join(err, errNoCrossTeamID))
	}
	off := false
	changes, err := s.ApplyLocalLinks(ctx, []LocalLinkEdit{
		{Target: child, Sender: AllowedSender{CrossTeamID: parentID, Label: parent, Files: &off}, launched: true},
		{Target: parent, Sender: AllowedSender{CrossTeamID: childID, Label: child, Files: &off}, launched: true},
	}, map[string]string{parent: parentID, child: childID})
	if err != nil {
		return err
	}
	for _, c := range changes {
		before, _ := json.Marshal(nonNilList(c.Before))
		after, _ := json.Marshal(nonNilList(c.After))
		if err := s.AppendEditLog(ctx, c.Target, actor, settingCrossTeamAllowed, string(before), string(after)); err != nil {
			log.Printf("board: could not log the launch link of %q: %v", c.Target, err)
		}
	}
	return nil
}

var errNoCrossTeamID = errors.New("no such team")

// ErrNotLaunchedTeam is a launch link asked for between teams whose launch record does not say one started the other.
var ErrNotLaunchedTeam = errors.New("not a team this team started")

// UnlinkLaunchedTeams takes back LinkLaunchedTeams for a launch that started nobody: both entries go, and each changed list is logged. It takes the ids the link was written with, since the child's board may be gone.
func (s *Store) UnlinkLaunchedTeams(ctx context.Context, parent, parentID, child, childID, actor string) error {
	changes, err := s.ApplyLocalLinks(ctx, []LocalLinkEdit{
		{Target: child, Sender: AllowedSender{CrossTeamID: parentID}, Remove: true},
		{Target: parent, Sender: AllowedSender{CrossTeamID: childID}, Remove: true},
	}, map[string]string{parent: parentID, child: childID})
	if err != nil {
		return err
	}
	for _, c := range changes {
		before, _ := json.Marshal(nonNilList(c.Before))
		after, _ := json.Marshal(nonNilList(c.After))
		if err := s.AppendEditLog(ctx, c.Target, actor, settingCrossTeamAllowed, string(before), string(after)); err != nil {
			log.Printf("board: could not log the removal of the launch link of %q: %v", c.Target, err)
		}
	}
	return nil
}

// LaunchedPair reports whether from and target are linked by a team launch: EACH board's list holds the other's entry marked launched, so removing either entry (the Messaging tab, coral-board unlink) ends it.
// It says nothing about the teams' switches; a caller still refuses a team the Operator turned off. Anything that cannot be read is not a pair.
func (s *Store) LaunchedPair(ctx context.Context, from, target string) bool {
	marked := func(board, sender string) bool {
		id, ok, err := s.CrossTeamID(ctx, sender)
		if err != nil || !ok {
			return false
		}
		settings, err := s.GetBoardSettings(ctx, board)
		if err != nil {
			return false
		}
		for _, e := range settings.CrossTeamAllowed {
			if e.Server == LocalServer && e.CrossTeamID == id {
				return e.Launched
			}
		}
		return false
	}
	return from != target && marked(target, from) && marked(from, target)
}
