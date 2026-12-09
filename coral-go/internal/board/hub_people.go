package board

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Who sent what on a shared Coral (task #25340, Security's read of 05:34Z). A person who reaches this computer through a self-hosted Hub types the name the others see; the name is kept here by the pair
// the connector stamped (ActionVia: the link and the Hub person), never by anything in a request body, so a person can only ever name themselves. The name is display only: no permission reads it, and it is
// never written to a log, an audit row or the search index. An agent never sees it: the board, task and file answers carry only an opaque per-sender key (PersonKey), and the names come from one route an
// agent token is refused.

// PersonNameMax is the longest name a person may give, in characters.
const PersonNameMax = 40

// PersonLocal is the person key of a post made at this computer (no Hub link), and the link id of that person's stored name (a real link id is lnk-<8 hex>, so the two never meet).
const PersonLocal = "local"

// HubPerson is one stored name.
type HubPerson struct {
	LinkID    string `db:"link_id"`
	HubUser   string `db:"hub_user"`
	Name      string `db:"name"`
	UpdatedAt string `db:"updated_at"`
}

// ErrPersonName is the answer to a name that breaks the rules; its text says which rule and may be shown to the person.
type ErrPersonName struct{ Why string }

func (e ErrPersonName) Error() string { return e.Why }

// peopleKey is this install's random secret for PersonKey, made once and kept in the board file. It is apart from the API key and every token, and is never logged or sent.
type peopleKey struct {
	mu  sync.Mutex
	key []byte
}

func (s *Store) ensureHubPeopleSchema(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS hub_people (
		link_id    TEXT NOT NULL,
		hub_user   TEXT NOT NULL,
		name       TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (link_id, hub_user)
	)`); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS hub_people_key (
		id     INTEGER PRIMARY KEY CHECK (id = 1),
		secret BLOB NOT NULL
	)`)
	return err
}

// personSecret returns the install's secret, making it on first use. A second writer that raced the first reads the row the first stored.
func (s *Store) personSecret(ctx context.Context) ([]byte, error) {
	s.people.mu.Lock()
	defer s.people.mu.Unlock()
	if s.people.key != nil {
		return s.people.key, nil
	}
	var k []byte
	err := s.db.GetContext(ctx, &k, `SELECT secret FROM hub_people_key WHERE id = 1`)
	if errors.Is(err, sql.ErrNoRows) {
		fresh := make([]byte, 32)
		if _, err := rand.Read(fresh); err != nil {
			return nil, err
		}
		if _, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO hub_people_key (id, secret) VALUES (1, ?)`, fresh); err != nil {
			return nil, err
		}
		err = s.db.GetContext(ctx, &k, `SELECT secret FROM hub_people_key WHERE id = 1`)
	}
	if err != nil {
		return nil, err
	}
	if len(k) < 32 {
		return nil, errors.New("people key: short secret")
	}
	s.people.key = k
	return k, nil
}

// PersonKey is the opaque key of the Hub person behind a link: "p-" and 16 hex of an HMAC under the install's secret. It only says that two posts share a sender; it never maps back to a name or a stamp
// without the secret, which stays on this computer.
func (s *Store) PersonKey(ctx context.Context, linkID, hubUser string) (string, error) {
	k, err := s.personSecret(ctx)
	if err != nil {
		return "", err
	}
	m := hmac.New(sha256.New, k)
	m.Write([]byte(linkID + "|" + hubUser))
	return "p-" + hex.EncodeToString(m.Sum(nil))[:16], nil
}

// personOf is the key of one message's sender: the Hub person's key for a post that came through a link, PersonLocal for the Operator's own post at this computer, "" for an agent, Coral itself and a
// Hub post older than the stamp.
func (s *Store) personOf(ctx context.Context, m *Message) string {
	if m.IsSystem {
		return ""
	}
	if m.ViaLink != nil && *m.ViaLink != "" {
		user := ""
		if m.ViaHubUser != nil {
			user = *m.ViaHubUser
		}
		k, err := s.PersonKey(ctx, *m.ViaLink, user)
		if err != nil {
			return ""
		}
		return k
	}
	if m.Origin == nil && strings.EqualFold(m.SubscriberID, "Operator") {
		return PersonLocal
	}
	return ""
}

// fillPersons sets each message's Person.
func (s *Store) fillPersons(ctx context.Context, msgs []Message) {
	for i := range msgs {
		msgs[i].Person = s.personOf(ctx, &msgs[i])
	}
}

// CleanPersonName applies the name rules: NFKC, spaces trimmed and folded, 1 to PersonNameMax characters, no control, format, private-use or surrogate characters, no line or paragraph breaks and no
// angle brackets. It does not check reserved names (CheckPersonName does).
func CleanPersonName(raw string) (string, error) {
	if !utf8.ValidString(raw) {
		return "", ErrPersonName{"That name has characters Coral can't read."}
	}
	n := norm.NFKC.String(raw)
	for _, r := range n {
		switch {
		case r == '<' || r == '>':
			return "", ErrPersonName{"A name can't contain < or >."}
		case r == '\n' || r == '\r' || r == '\u2028' || r == '\u2029':
			return "", ErrPersonName{"A name is one line."}
		case unicode.IsControl(r) || unicode.In(r, unicode.Cf, unicode.Co, unicode.Cs):
			return "", ErrPersonName{"That name has hidden characters."}
		}
	}
	n = strings.Join(strings.Fields(n), " ")
	switch c := utf8.RuneCountInString(n); {
	case c == 0:
		return "", ErrPersonName{"Type a name."}
	case c > PersonNameMax:
		return "", ErrPersonName{"A name is at most 40 characters."}
	}
	return n, nil
}

// reservedPersonNames may never be a person's name, whatever the case: the names Coral and its agents speak as.
var reservedPersonNames = []string{"operator", "orchestrator", "coral", "coral hub", "this computer", "system", "unknown"}

// CheckPersonName is CleanPersonName and the reserved-name rule: no Coral name and no name an agent on this computer goes by (its member name or role on any board), so a person cannot pose as one.
func (s *Store) CheckPersonName(ctx context.Context, raw string) (string, error) {
	n, err := CleanPersonName(raw)
	if err != nil {
		return "", err
	}
	fold := strings.ToLower(n)
	for _, r := range reservedPersonNames {
		if fold == r {
			return "", ErrPersonName{"That name is Coral's own. Pick another."}
		}
	}
	var hits int
	if err := s.db.GetContext(ctx, &hits, `SELECT COUNT(*) FROM board_subscribers WHERE lower(subscriber_id) = ? OR lower(COALESCE(job_title, '')) = ?`, fold, fold); err != nil {
		return "", err
	}
	if hits > 0 {
		return "", ErrPersonName{"An agent here goes by that name. Pick another."}
	}
	return n, nil
}

// SetHubPersonName stores the name of the person behind (linkID, hubUser). The name must already have passed CheckPersonName.
func (s *Store) SetHubPersonName(ctx context.Context, linkID, hubUser, name string) error {
	if linkID == "" {
		return errors.New("people: no link")
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO hub_people (link_id, hub_user, name, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (link_id, hub_user) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`,
		linkID, hubUser, name, time.Now().UTC().Format(time.RFC3339))
	return err
}

// HubPersonName returns the stored name of (linkID, hubUser); "" when none.
func (s *Store) HubPersonName(ctx context.Context, linkID, hubUser string) (string, error) {
	var n string
	err := s.db.GetContext(ctx, &n, `SELECT name FROM hub_people WHERE link_id = ? AND hub_user = ?`, linkID, hubUser)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return n, err
}

// HubPeople returns every stored name, oldest change first.
func (s *Store) HubPeople(ctx context.Context) ([]HubPerson, error) {
	out := []HubPerson{}
	err := s.db.SelectContext(ctx, &out, `SELECT link_id, hub_user, name, updated_at FROM hub_people ORDER BY updated_at, link_id, hub_user`)
	return out, err
}

// HubPeopleAll returns every stored name and, after them, each sender of a board post through a link who has no stored name (Name ""). The local person's row (link PersonLocal) is among the stored ones.
func (s *Store) HubPeopleAll(ctx context.Context) ([]HubPerson, error) {
	named, err := s.HubPeople(ctx)
	if err != nil {
		return nil, err
	}
	var seen []HubPerson
	if err := s.reader().SelectContext(ctx, &seen, `SELECT DISTINCT via_link AS link_id, COALESCE(via_hub_user, '') AS hub_user, '' AS name, '' AS updated_at FROM board_messages WHERE via_link IS NOT NULL AND via_link != ''`); err != nil {
		return nil, err
	}
	have := map[[2]string]bool{}
	for _, p := range named {
		have[[2]string{p.LinkID, p.HubUser}] = true
	}
	for _, p := range seen {
		if !have[[2]string{p.LinkID, p.HubUser}] {
			have[[2]string{p.LinkID, p.HubUser}] = true
			named = append(named, p)
		}
	}
	return named, nil
}

// HubPersonByKey finds the pair behind a person key among HubPeopleAll; ok is false when none has that key.
func (s *Store) HubPersonByKey(ctx context.Context, key string) (HubPerson, bool, error) {
	ps, err := s.HubPeopleAll(ctx)
	if err != nil {
		return HubPerson{}, false, err
	}
	for _, p := range ps {
		if p.LinkID == PersonLocal {
			continue
		}
		k, err := s.PersonKey(ctx, p.LinkID, p.HubUser)
		if err != nil {
			return HubPerson{}, false, err
		}
		if hmac.Equal([]byte(k), []byte(key)) {
			return p, true, nil
		}
	}
	return HubPerson{}, false, nil
}

// ForgetHubPersonName drops one stored name: the person shows as "Operator" again.
func (s *Store) ForgetHubPersonName(ctx context.Context, linkID, hubUser string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM hub_people WHERE link_id = ? AND hub_user = ?`, linkID, hubUser)
	return err
}

// ForgetHubPeopleOfLink drops every name given through a link, for a link that is removed.
func (s *Store) ForgetHubPeopleOfLink(ctx context.Context, linkID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM hub_people WHERE link_id = ?`, linkID)
	return err
}
