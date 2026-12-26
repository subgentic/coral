package board

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"github.com/subgentic/coral/internal/timefmt"
	"strings"
	"time"
)

// Who did it, per record (task #25364, slice (a) of who-sent-what, #25340). A board post keeps the Hub pair that made it (via_link, via_hub_user); the other records a person can make had nowhere to say who: a task edit,
// a review verdict, the Operator's decision on a file (which also answers the question its upload asked). One additive table keeps it, written in the same transaction as the record where there is one, and read back as the
// same opaque key a post carries (PersonKey), never a name and never the pair. Nothing here changes a record that already exists: a row made before this table has no actor, and shows none.
//
// Who is recorded: a request a Hub connector stamped (ActionVia in the context) is that Hub person; an action by the Operator at this computer is PersonLocal; an agent, Coral itself or any other actor is not a
// person and leaves no row. The stamp is set only on a person's tunneled write, so an agent never gets one.

// The kinds of record whose maker is kept. Ref names the record inside its kind: a task id for a task step or edit, a digest for a file.
const (
	ActorTaskEdit         = "task_edit"         // a text edit of a task; Ref is the task id, Detail the version number it made
	ActorTaskVerdict      = "task_verdict"      // a reviewer's approve or reject; Ref is the task id, Detail "approve" or "reject"
	ActorArtifactDecision = "artifact_decision" // the Operator's decision on a file waiting for review; Ref is the digest, Detail the state decided (an answer to the question its upload asked)
	ActorTaskCreate       = "task_create"       // a person made the task; Ref is the task id (task #25367: the Inbox row says who created it)
	ActorGoalCreate       = "goal_create"       // a person made the goal; Ref is the goal id
	ActorArtifactVersion  = "artifact_version"  // a person shared this file version; Ref is the digest, the board the team it was shared with (task #25368: the version list says who uploaded it)
	ActorArtifactComment  = "artifact_comment"  // a person wrote this file comment; Ref is the comment id, the board "" (a comment is the file's, not a team's)
	ActorTerminalInput    = "terminal_input"    // a person's message to an agent from the dashboard (the chat composer or the terminal); Ref is the session id, Detail InputTextKey of what was typed (a hash: the text is never kept), At when it was sent.
)

// RecordActor is one record's maker. Person is the opaque key (PersonKey, or PersonLocal), "" is no one.
type RecordActor struct {
	Kind   string `json:"kind"`
	Ref    string `json:"ref"`
	Detail string `json:"detail,omitempty"`
	At     string `json:"at"`
	Person string `json:"person,omitempty"`
}

func (s *Store) ensureRecordActorsSchema(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS record_actors (
		id           INTEGER PRIMARY KEY AUTOINCREMENT,
		board_id     TEXT NOT NULL,
		kind         TEXT NOT NULL,
		ref          TEXT NOT NULL,
		detail       TEXT NOT NULL DEFAULT '',
		at           TEXT NOT NULL,
		via_link     TEXT,
		via_hub_user TEXT,
		local        INTEGER NOT NULL DEFAULT 0
	)`); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_record_actors_ref ON record_actors(board_id, kind, ref, id)`)
	return err
}

// actorExec is what a record's maker is written through: the store's database or a transaction of the record it belongs to.
type actorExec interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// actorFields says who a request's actor is: the Hub pair the context carries, else local for the Operator at this computer, else no one (ok false).
func actorFields(ctx context.Context, actor string) (link, user *string, local int, ok bool) {
	if v, has := ActionViaFrom(ctx); has && v.LinkID != "" {
		l, u := v.LinkID, v.PersonID()
		return &l, &u, 0, true
	}
	if strings.EqualFold(strings.TrimSpace(actor), "Operator") {
		return nil, nil, 1, true
	}
	return nil, nil, 0, false
}

// noteActor records who made one record, through ex (a transaction when the record is written in one). It writes nothing for an actor that is not a person (see the top of this file).
func noteActor(ctx context.Context, ex actorExec, boardID, kind, ref, detail, actor string) error {
	_, err := noteActorID(ctx, ex, boardID, kind, ref, detail, actor)
	return err
}

// noteActorID is noteActor that also says the row's id (0 when the actor is no person and nothing was written): a stable number for the record.
func noteActorID(ctx context.Context, ex actorExec, boardID, kind, ref, detail, actor string) (int64, error) {
	link, user, local, ok := actorFields(ctx, actor)
	if !ok {
		return 0, nil
	}
	res, err := ex.ExecContext(ctx, `INSERT INTO record_actors (board_id, kind, ref, detail, at, via_link, via_hub_user, local) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		boardID, kind, ref, detail, time.Now().UTC().Format(timefmt.Layout), link, user, local)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// NoteActor is noteActor on the store's own database, for a record that is not written in a transaction.
func (s *Store) NoteActor(ctx context.Context, boardID, kind, ref, detail, actor string) error {
	return noteActor(ctx, s.db, boardID, kind, ref, detail, actor)
}

// ActorsOf reads who made the records of one kind and ref, oldest first.
func (s *Store) ActorsOf(ctx context.Context, boardID, kind, ref string) ([]RecordActor, error) {
	var rows []struct {
		Detail string  `db:"detail"`
		At     string  `db:"at"`
		Link   *string `db:"via_link"`
		User   *string `db:"via_hub_user"`
		Local  int     `db:"local"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT detail, at, via_link, via_hub_user, local FROM record_actors WHERE board_id = ? AND kind = ? AND ref = ? ORDER BY id`, boardID, kind, ref); err != nil {
		return nil, err
	}
	out := make([]RecordActor, 0, len(rows))
	for _, r := range rows {
		a := RecordActor{Kind: kind, Ref: ref, Detail: r.Detail, At: r.At}
		switch {
		case r.Link != nil && *r.Link != "":
			user := ""
			if r.User != nil {
				user = *r.User
			}
			k, err := s.PersonKey(ctx, *r.Link, user)
			if err != nil {
				return nil, err
			}
			a.Person = k
		case r.Local == 1:
			a.Person = PersonLocal
		}
		out = append(out, a)
	}
	return out, nil
}

// terminalInputKept is how many of a session's inputs keep their maker: the newest ones, so the table does not grow with a long chat.
const terminalInputKept = 2000

// NoteInputActor records who sent one message to an agent's session (ActorTerminalInput), and drops the session's oldest rows past terminalInputKept. The board is "": a session is not a team's. It says the row's
// id and the person's key, or 0 and "" when the sender is no person (nothing is written then). The detail is InputTextKey(text); an input with no text (keys pressed) passes the word it is by, such as "keys".
func (s *Store) NoteInputActor(ctx context.Context, session, actor, text string) (id int64, person string, err error) {
	if session == "" {
		return 0, "", nil
	}
	id, err = noteActorID(ctx, s.db, "", ActorTerminalInput, session, InputTextKey(text), actor)
	if err != nil || id == 0 {
		return 0, "", err
	}
	if _, err = s.db.ExecContext(ctx, `DELETE FROM record_actors WHERE kind = ? AND board_id = '' AND ref = ? AND id < (SELECT id FROM record_actors WHERE kind = ? AND board_id = '' AND ref = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`,
		ActorTerminalInput, session, ActorTerminalInput, session, terminalInputKept-1); err != nil {
		return id, "", err
	}
	var link, user *string
	var local int
	if err = s.db.QueryRowxContext(ctx, `SELECT via_link, via_hub_user, local FROM record_actors WHERE id = ?`, id).Scan(&link, &user, &local); err != nil {
		return id, "", err
	}
	if link != nil && *link != "" {
		u := ""
		if user != nil {
			u = *user
		}
		person, err = s.PersonKey(ctx, *link, u)
		return id, person, err
	}
	return id, PersonLocal, nil
}

// InputTextKey is what a person's input is matched by: "h:" and 16 hex of the SHA-256 of its text with the line ends and the outer spaces trimmed. The dashboard computes the same from a chat message's text to find its
// maker; the text itself is never stored.
func InputTextKey(text string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(strings.ReplaceAll(text, "\r\n", "\n"))))
	return "h:" + hex.EncodeToString(sum[:])[:16]
}

// ForgetInputActor drops one input's record (it was held or refused after it was announced); only a terminal_input row.
func (s *Store) ForgetInputActor(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM record_actors WHERE id = ? AND kind = ?`, id, ActorTerminalInput)
	return err
}

// InputPeople is the distinct people who sent a message to the session: their opaque keys, in the order they first did (PersonLocal for the Operator at this computer). It reads every kept input of the session,
// so a page of a chat does not change it. A dashboard shows who wrote only when there are two or more.
func (s *Store) InputPeople(ctx context.Context, session string) ([]string, error) {
	got, err := s.ActorsOf(ctx, "", ActorTerminalInput, session)
	if err != nil {
		return nil, err
	}
	out := []string{}
	seen := map[string]bool{}
	for _, a := range got {
		if a.Person != "" && !seen[a.Person] {
			seen[a.Person] = true
			out = append(out, a.Person)
		}
	}
	return out, nil
}
