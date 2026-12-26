package board

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"github.com/jmoiron/sqlx"
	"github.com/subgentic/coral/internal/timefmt"
	"regexp"
	"sort"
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

// Who gave a stored name.
const (
	NameSetBySelf = "self"
	NameSetHere   = "here"
)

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
	SetBy     string `db:"set_by"` // NameSetBySelf or NameSetHere; "" with no name
	// What HubPeopleAll adds from the posts and the Hub actions record (since bylines): the first and the last time the person did something, and how many posts and actions since today began.
	First string `db:"first_at"`
	Last  string `db:"last_at"`
	Today int    `db:"today"`
}

// ErrNameSetHere is the answer to a person's own write over a name the person at this computer set (task #29611): here beats self, and only that computer's dashboard changes or clears it.
var ErrNameSetHere = errors.New("people: the name was set at this computer")

// ErrNameTaken is the answer to a name another person on this computer already goes by, or one that looks like it. It never says whose.
var ErrNameTaken = errors.New("people: that name is taken")

// ErrPersonName is the answer to a name that breaks the rules; its text says which rule and may be shown to the person.
type ErrPersonName struct{ Why string }

func (e ErrPersonName) Error() string { return e.Why }

// peopleKey is this install's random secret for PersonKey, made once and kept in the board file. It is apart from the API key and every token, and is never logged or sent.
type peopleKey struct {
	mu    sync.Mutex
	key   []byte
	since int64 // posts with this id or lower were made before bylines and carry no person key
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
	// Who gave the name: "self" (the person, through their Hub) or "here" (the person at this computer, in Settings).
	if _, err := s.db.ExecContext(ctx, `ALTER TABLE hub_people ADD COLUMN set_by TEXT NOT NULL DEFAULT 'self'`); err != nil && !strings.Contains(err.Error(), "duplicate column") {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS hub_people_key (
		id     INTEGER PRIMARY KEY CHECK (id = 1),
		secret BLOB NOT NULL
	)`); err != nil {
		return err
	}
	// The newest message when this install first had bylines (mock part 10: posts made before stay "Operator"): written once, at the first open of a build that has them, and never moved.
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS hub_people_since (
		id       INTEGER PRIMARY KEY CHECK (id = 1),
		after_id INTEGER NOT NULL
	)`); err != nil {
		return err
	}
	// The senders through a link and when they wrote (HubPeopleAll): a seek over the Hub posts only, not a scan of the board.
	if _, err := s.db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_board_messages_via ON board_messages(via_link, via_hub_user, created_at) WHERE via_link IS NOT NULL`); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO hub_people_since (id, after_id) SELECT 1, COALESCE(MAX(id), 0) FROM board_messages`); err != nil {
		return err
	}
	return s.db.GetContext(ctx, &s.people.since, `SELECT after_id FROM hub_people_since WHERE id = 1`)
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
// post made before bylines (hub_people_since).
func (s *Store) personOf(ctx context.Context, m *Message) string {
	if m.IsSystem || m.ID <= s.people.since || (m.Origin != nil && *m.Origin == OriginHubGuide) { // a guide posts under their own label (guide_names.js), not a byline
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
	if looksLikeAddress(n) { // task #29611: no email address, no link, no site name: a name is never somewhere to go or someone's account
		return "", ErrPersonName{"A name can't be an email address or a web address."}
	}
	switch c := utf8.RuneCountInString(n); {
	case c == 0:
		return "", ErrPersonName{"Type a name."}
	case c > PersonNameMax:
		return "", ErrPersonName{"A name is at most 40 characters."}
	}
	return n, nil
}

// domainLike is a word with a dot inside it and letters after the last dot: "foo.com", "a.co.uk", "sub.domain.org". "J. R. Smith" and "Mr." are not (a space follows each dot).
var domainLike = regexp.MustCompile(`^[^\s.]+(\.[^\s.]+)*\.\pL{2,}$`)

// looksLikeAddress reports whether a name (already NFKC) has an @, a "://" or a word that reads as a site name. The ideographic full stop is read as a dot (NFKC leaves it).
func looksLikeAddress(n string) bool {
	if strings.ContainsAny(n, "@\uFF20") || strings.Contains(n, "://") {
		return true
	}
	for _, w := range strings.Fields(strings.NewReplacer("\u3002", ".", "\uFF61", ".").Replace(n)) {
		if domainLike.MatchString(w) {
			return true
		}
	}
	return false
}

// ValidDisplayName reports whether a stored name may still be shown (task #29611): it passes the static name rules today (the characters, the address rule, the reserved names and their look-alikes), whatever
// the rules were when it was stored. A name that fails is shown as no name, so the reader falls back to "Operator". It does not look at agents or other people (a stored name is not refused for those).
func ValidDisplayName(name string) bool {
	if name == "" {
		return false
	}
	n, err := CleanPersonName(name)
	if err != nil || n != name {
		return false
	}
	sk := nameSkeleton(n)
	for _, r := range reservedPersonNames {
		if sk == nameSkeleton(r) {
			return false
		}
	}
	return !IsReservedName(n)
}

// reservedPersonNames may never be a person's name, nor a look-alike of one (nameSkeleton): the names Coral and its agents speak as, written as Coral shows them.
var reservedPersonNames = []string{"Operator", "Orchestrator", "Coral", "Coral Hub", "this computer", "System", "unknown",
	"Admin", "Administrator", "Owner", "Hub", "Guide", "Collaborator", "Moderator", "Everyone", "You"} // the last nine: roles a person could pass themselves off as (task #29611)

// nameSkeleton is the form two names are compared in to see whether one passes for the other (task #25376): normalizeName (case, spacing, invisible characters, fullwidth letters and letters of other
// scripts that look like Latin ones, from Unicode's confusables table, with combining marks dropped), after NFKC and asciiLookalikes (a capital I, a 1 and a bar read as l; a 0 as o), and "rn" read as "m"
// and "vv" as "w". "0perator", "Orchestrat0r", "Оperator" (Cyrillic О) and "Lead Deve1oper" have the skeleton of the name they imitate.
func nameSkeleton(s string) string {
	return strings.NewReplacer("rn", "m", "vv", "w").Replace(normalizeName(asciiLookalikes(norm.NFKC.String(s))))
}

// CheckPersonName is CleanPersonName and the reserved-name rule: no Coral name and no name an agent on this computer goes by (its member name or role on any board), nor a look-alike of one (nameSkeleton),
// so a person cannot pose as one. A refusal says which name it clashes with, and that it only looks like it when it is not the same.
func (s *Store) CheckPersonName(ctx context.Context, raw string) (string, error) {
	n, err := CleanPersonName(raw)
	if err != nil {
		return "", err
	}
	sk := nameSkeleton(n)
	clash := func(other, whose string) error {
		if strings.EqualFold(n, other) {
			return ErrPersonName{fmt.Sprintf("That name is %s. Pick another.", whose)}
		}
		return ErrPersonName{fmt.Sprintf("%q looks like %q, %s. Pick another.", n, other, whose)}
	}
	for _, r := range reservedPersonNames {
		if sk == nameSkeleton(r) {
			return "", clash(r, "Coral's own")
		}
	}
	if IsReservedName(n) {
		return "", ErrPersonName{"That name is Coral's own. Pick another."}
	}
	var agents []string
	if err := s.db.SelectContext(ctx, &agents, `SELECT DISTINCT subscriber_id FROM board_subscribers UNION SELECT DISTINCT job_title FROM board_subscribers WHERE COALESCE(job_title, '') != ''`); err != nil {
		return "", err
	}
	for _, a := range agents {
		if a != "" && nameSkeleton(a) == sk {
			return "", clash(a, "the name of an agent here")
		}
	}
	return n, nil
}

// CheckPersonNameFor is CheckPersonName and one rule more: no other person on this computer, at any link or at this one, goes by the name or a look-alike of it (nameSkeleton). The person behind (linkID, hubUser)
// may keep or change their own name. The refusal is ErrNameTaken: it never says whose name it is.
func (s *Store) CheckPersonNameFor(ctx context.Context, raw, linkID, hubUser string) (string, error) {
	n, err := s.CheckPersonName(ctx, raw)
	if err != nil {
		return "", err
	}
	var rows []HubPerson
	if err := s.db.SelectContext(ctx, &rows, `SELECT link_id, hub_user, name FROM hub_people WHERE name != ''`); err != nil {
		return "", err
	}
	sk := nameSkeleton(n)
	for _, p := range rows {
		if p.LinkID == linkID && p.HubUser == hubUser {
			continue
		}
		if nameSkeleton(p.Name) == sk {
			return "", ErrNameTaken
		}
	}
	return n, nil
}

// SetSelfPersonName stores the name a person gave themselves (task #29611). A name the person at this computer set (set_by here) is never replaced by it: ErrNameSetHere. The name must already have passed
// CheckPersonNameFor.
func (s *Store) SetSelfPersonName(ctx context.Context, linkID, hubUser, name string) error {
	if linkID == "" || hubUser == "" {
		return errors.New("people: no person")
	}
	if strings.HasPrefix(hubUser, HubPersonPrefix) { // a person's own row by their 128-bit id: the number of such rows is bounded (task #29631)
		if err := s.checkSelfNamedRoom(ctx, linkID, hubUser); err != nil {
			return err
		}
	}
	res, err := s.db.ExecContext(ctx, `INSERT INTO hub_people (link_id, hub_user, name, updated_at, set_by) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (link_id, hub_user) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at, set_by = excluded.set_by WHERE hub_people.set_by != ?`,
		linkID, hubUser, name, time.Now().UTC().Format(timefmt.Layout), NameSetBySelf, NameSetHere)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNameSetHere
	}
	return nil
}

// HubPersonRow is the stored row of one pair: its name and who gave it ("" with none).
func (s *Store) HubPersonRow(ctx context.Context, linkID, hubUser string) (name, setBy string, err error) {
	var r struct {
		Name  string `db:"name"`
		SetBy string `db:"set_by"`
	}
	err = s.reader().GetContext(ctx, &r, `SELECT name, set_by FROM hub_people WHERE link_id = ? AND hub_user = ?`, linkID, hubUser)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", nil
	}
	return r.Name, r.SetBy, err
}

// PersonNameTaken reports whether name, or a look-alike of it (nameSkeleton), is the name a person set on this Coral (task #25376): an agent made later may not go by it. It does not say whose name it is.
func (s *Store) PersonNameTaken(ctx context.Context, name string) (bool, error) {
	sk := nameSkeleton(name)
	if sk == "" {
		return false, nil
	}
	var names []string
	if err := s.db.SelectContext(ctx, &names, `SELECT name FROM hub_people WHERE name != ''`); err != nil {
		return false, err
	}
	for _, p := range names {
		if nameSkeleton(p) == sk {
			return true, nil
		}
	}
	return false, nil
}

// PersonNameRefusal is the answer to an agent name PersonNameTaken refuses. It names the name that was asked for, never the person's stored name (an agent must not learn a person's name, task #25340 rule 3).
func PersonNameRefusal(name string) string {
	return fmt.Sprintf("An agent can't be named %q: a person on this Coral goes by that name, or one that looks like it. Pick another name.", name)
}

// IsMemberName reports whether an agent already goes by memberID on any board (with role "": any role; else with that role, exactly): a restart or a re-join of an agent that had the name before a person
// took it is not refused.
func (s *Store) IsMemberName(ctx context.Context, memberID, role string) (bool, error) {
	var n int
	err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_subscribers WHERE subscriber_id = ? AND (? = '' OR COALESCE(job_title, '') = ?)`, memberID, role, role)
	return n > 0, err
}

// SetHubPersonName stores the name of the person behind (linkID, hubUser). The name must already have passed CheckPersonName.
func (s *Store) SetHubPersonName(ctx context.Context, linkID, hubUser, name, setBy string) error {
	if linkID == "" {
		return errors.New("people: no link")
	}
	if setBy != NameSetHere {
		setBy = NameSetBySelf
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO hub_people (link_id, hub_user, name, updated_at, set_by) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (link_id, hub_user) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at, set_by = excluded.set_by`,
		linkID, hubUser, name, time.Now().UTC().Format(timefmt.Layout), setBy)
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
	err := s.db.SelectContext(ctx, &out, `SELECT link_id, hub_user, name, updated_at, set_by FROM hub_people ORDER BY updated_at, rowid`)
	return out, err
}

// HubPeopleAll returns everyone who has a name or has done something since bylines: each stored name, each sender of a post through a link and each Hub person in the actions record, with First,
// Last and Today (counted from todayStart, an RFC 3339 time). The person at this computer is the row whose link is PersonLocal: always there, their activity is their own posts since bylines.
// Ordered by First (a person with no activity last), so a person's place is the order they first appeared in.
func (s *Store) HubPeopleAll(ctx context.Context, todayStart string) ([]HubPerson, error) {
	return s.hubPeople(ctx, todayStart, nil, false)
}

// HubPeopleOnBoards is HubPeopleAll for a caller whose grant covers only these boards (task #29404): a person is listed only for what they did on one of them (a message, a recorded
// action or a decision on a file of the board). The person at this computer is always listed (their name is the "Operator" every byline carries), and a person's name, whoever gave it, is
// shown only if they appear. An empty list is a caller with no board: only the person at this computer.
func (s *Store) HubPeopleOnBoards(ctx context.Context, todayStart string, boards []string) ([]HubPerson, error) {
	return s.hubPeople(ctx, todayStart, boards, true)
}

func (s *Store) hubPeople(ctx context.Context, todayStart string, boards []string, scoped bool) ([]HubPerson, error) {
	named, err := s.HubPeople(ctx)
	if err != nil {
		return nil, err
	}
	var seen []HubPerson
	if scoped && len(boards) == 0 { // a caller with no board: nobody but the person at this computer
		return s.hubPeopleFinish(named, nil, true), nil
	}
	proj, rec := "", ""
	if scoped { // each read keeps only the rows of the grant's boards; the marks follow the text
		proj, rec = "project IN (?) AND ", "board_id IN (?) AND "
	}
	query := fmt.Sprintf(`SELECT link_id, hub_user, MIN(first_at) AS first_at, MAX(last_at) AS last_at, SUM(today) AS today, '' AS name, '' AS updated_at, '' AS set_by FROM (
			SELECT via_link AS link_id, COALESCE(via_hub_user, '') AS hub_user, MIN(created_at) AS first_at, MAX(created_at) AS last_at, SUM(created_at >= ?) AS today
			  FROM board_messages WHERE %[1]svia_link IS NOT NULL AND via_link != '' AND id > ? GROUP BY 1, 2
			UNION ALL
			SELECT via_link, via_hub_user, MIN(at), MAX(at), SUM(at >= ?) FROM hub_operator_actions WHERE %[1]svia_link != '' GROUP BY 1, 2
			UNION ALL
			SELECT via_link, COALESCE(via_hub_user, ''), MIN(at), MAX(at), SUM(at >= ?) FROM record_actors WHERE %[2]svia_link IS NOT NULL AND via_link != '' GROUP BY 1, 2
			UNION ALL
			SELECT ?, '', MIN(created_at), MAX(created_at), SUM(created_at >= ?) FROM board_messages
			  WHERE %[1]sid > ? AND origin IS NULL AND is_system = 0 AND subscriber_id = 'Operator' HAVING COUNT(*) > 0
		) GROUP BY link_id, hub_user`, proj, rec)
	args := []any{todayStart, s.people.since, todayStart, todayStart, PersonLocal, todayStart, s.people.since}
	if scoped {
		args = []any{todayStart, boards, s.people.since, todayStart, boards, todayStart, boards, PersonLocal, todayStart, boards, s.people.since}
		q, a, err := sqlx.In(query, args...)
		if err != nil {
			return nil, err
		}
		query, args = q, a
	}
	if err := s.reader().SelectContext(ctx, &seen, query, args...); err != nil { // a person who only edited, reviewed or decided (record_actors, #25366) is someone too
		return nil, err
	}
	return s.hubPeopleFinish(named, seen, scoped), nil
}

// hubPeopleFinish puts the named people and the seen ones together, in the order they first appeared, with the person at this computer always there.
func (s *Store) hubPeopleFinish(named, seen []HubPerson, scoped bool) []HubPerson {
	byPair := map[[2]string]int{}
	out := make([]HubPerson, 0, len(named)+len(seen)+1)
	for _, p := range seen {
		byPair[[2]string{p.LinkID, p.HubUser}] = len(out)
		out = append(out, p)
	}
	for _, p := range named {
		if i, ok := byPair[[2]string{p.LinkID, p.HubUser}]; ok {
			out[i].Name, out[i].UpdatedAt, out[i].SetBy = p.Name, p.UpdatedAt, p.SetBy
			continue
		}
		if scoped { // a name alone does not list a person: they appear only for what they did on the grant's boards
			continue
		}
		byPair[[2]string{p.LinkID, p.HubUser}] = len(out)
		out = append(out, p)
	}
	if _, ok := byPair[[2]string{PersonLocal, ""}]; !ok {
		out = append(out, HubPerson{LinkID: PersonLocal})
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i].First, out[j].First
		if (a == "") != (b == "") {
			return a != ""
		}
		return a < b
	})
	return out
}

// HubPersonByKey finds the pair behind a person key among HubPeopleAll; ok is false when none has that key.
func (s *Store) HubPersonByKey(ctx context.Context, key string) (HubPerson, bool, error) {
	ps, err := s.HubPeopleAll(ctx, time.Now().UTC().Format(timefmt.Layout))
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

// HubPersonPrefix starts a Hub person's 128-bit id (hub-person-v1-<32 hex>); a hub_people row whose person starts with it is keyed by that id, never by the 8-hex label.
const HubPersonPrefix = "hub-person-v1-"

// The most self-named rows keyed by a person id: per link, and over every link (task #29631). A Hub that makes up ids cannot grow the table without bound; a row that is there can always be renamed.
const (
	MaxSelfNamedPerLink = 500
	MaxSelfNamedOverall = 2000
)

// ErrTooManyPeople is code too_many_people: the room for self-named people on a link, or over every link, is used up.
var ErrTooManyPeople = errors.New("people: too many named people")

// checkSelfNamedRoom refuses a new id-keyed self-named row when the caps are reached. A row that already exists (a rename, or one the person at this computer named) needs no room. Only id-keyed rows set by self are counted.
func (s *Store) checkSelfNamedRoom(ctx context.Context, linkID, person string) error {
	var have int
	if err := s.db.GetContext(ctx, &have, `SELECT COUNT(*) FROM hub_people WHERE link_id = ? AND hub_user = ?`, linkID, person); err != nil {
		return err
	}
	if have > 0 {
		return nil
	}
	var perLink, overall int
	if err := s.db.GetContext(ctx, &perLink, `SELECT COUNT(*) FROM hub_people WHERE link_id = ? AND hub_user LIKE 'hub-person-v1-%' AND set_by = ?`, linkID, NameSetBySelf); err != nil {
		return err
	}
	if err := s.db.GetContext(ctx, &overall, `SELECT COUNT(*) FROM hub_people WHERE hub_user LIKE 'hub-person-v1-%' AND set_by = ?`, NameSetBySelf); err != nil {
		return err
	}
	if perLink >= MaxSelfNamedPerLink || overall >= MaxSelfNamedOverall {
		return ErrTooManyPeople
	}
	return nil
}
