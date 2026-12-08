package board

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"unicode"
)

// The glossary (task #24907, goal #385): words that mean something only on a team ("slice", "gate"), each with a one-line meaning that the dashboard shows where the word is used. A team's words are that team's data, kept per board;
// the words built into Coral belong to no team and cannot be changed. Coral never writes a meaning: an agent or the Operator does. Nothing here is added to an agent's prompt.

// The limits of one word (the spec's part 7).
const (
	GlossaryTermMax    = 40
	GlossaryMeaningMax = 140
	GlossaryNoteMax    = 400
	GlossaryExampleMax = 200
	GlossaryAliasesMax = 12
	GlossaryWordsMax   = 500 // the most words one team keeps
)

// Glossary scopes: a word built into Coral, or one team's.
const (
	GlossaryBuiltIn = "builtin"
	GlossaryTeam    = "team"
)

// GlossaryWord is one entry.
type GlossaryWord struct {
	ID             int64    `json:"id"` // built-in words have a negative id, fixed by their place in the code
	Scope          string   `json:"scope"`
	Project        string   `json:"project"` // the team's board; "" for a built-in word
	Term           string   `json:"term"`
	Meaning        string   `json:"meaning"`
	Note           string   `json:"note"`
	Example        string   `json:"example"`
	Aliases        []string `json:"aliases"`
	MatchCase      bool     `json:"match_case"`
	AddedBy        string   `json:"added_by"`
	EditedBy       string   `json:"edited_by"`
	OperatorEdited bool     `json:"operator_edited"` // once true only the Operator changes the word
	New            bool     `json:"new"`             // an agent added it and the Operator has not opened it yet
	CreatedAt      string   `json:"created_at"`
	UpdatedAt      string   `json:"updated_at"`
}

// GlossaryMark is what the page needs to mark a word in text, one cached read: the forms to find (the term and its other forms, lowercased unless the word matches capitals exactly) and whether capitals count.
type GlossaryMark struct {
	ID        int64    `json:"id"`
	Term      string   `json:"term"`
	Forms     []string `json:"forms"`
	MatchCase bool     `json:"match_case"`
	Scope     string   `json:"scope"`
}

// GlossaryPatch is what an edit names; what it leaves out stays.
type GlossaryPatch struct {
	Term      *string
	Meaning   *string
	Note      *string
	Example   *string
	Aliases   *[]string
	MatchCase *bool
}

// What a refused glossary call says.
var (
	ErrGlossaryInvalid = errors.New("invalid glossary word")
	ErrGlossaryMissing = errors.New("glossary word not found")
	ErrGlossaryBuiltIn = errors.New("a word built into Coral cannot be changed")
	ErrGlossaryLocked  = errors.New("the Operator has edited this word")
	ErrGlossaryExists  = errors.New("the word is already in the glossary")
	ErrGlossaryFull    = errors.New("the glossary holds the most words it may")
)

// GlossaryExistsError carries the word that is already there, so the caller can print its meaning.
type GlossaryExistsError struct{ Word GlossaryWord }

func (e *GlossaryExistsError) Error() string { return ErrGlossaryExists.Error() }
func (e *GlossaryExistsError) Unwrap() error { return ErrGlossaryExists }

func glossaryInvalid(msg string) error { return fmt.Errorf("%w: %s", ErrGlossaryInvalid, msg) }

// glossaryBuiltIns are the words that come with Coral: its own names for things. Read-only, in every team's list.
var glossaryBuiltIns = []GlossaryWord{
	{Term: "Needs you", Meaning: "The Inbox list of what waits for you: questions, files to review and approvals.", Note: "", Example: ""},
}

// glossarySeeds are the first words of a team, taken from how teams on this board use them. They are written once per team, the first time its glossary is read, and are then the team's own: an agent or the Operator may correct them
// and the Operator may remove them.
var glossarySeeds = []GlossaryWord{
	{Term: "slice", Meaning: "One small part of a bigger piece of work, built and reviewed on its own.", Note: "A big task is cut into slices so each one can be reviewed and landed without waiting for the rest.", Aliases: []string{"slices", "sliced"}},
	{Term: "gate", Meaning: "The full set of tests a release must pass before it gets its tag.", Note: "It takes about 40 minutes. A \"gated\" commit has passed it.", Aliases: []string{"gates", "gated", "gating"}},
	{Term: "fail-fast", Meaning: "A short run of the riskiest tests first, so a problem shows in minutes and not after the full gate.", Aliases: []string{"fail fast"}},
	{Term: "pick list", Meaning: "The list of approved changes that go into one release.", Note: "Each line names the task and its commit.", Aliases: []string{"pick", "picks"}},
	{Term: "mover", Meaning: "An agent that is allowed to move changes through the merge queue.", Aliases: []string{"movers"}},
	{Term: "batch", Meaning: "Several approved changes that are tested and landed together in one run.", Note: "We do not test each change alone; a red run is traced to the change that caused it.", Aliases: []string{"batches", "batched"}},
	{Term: "flake", Meaning: "A test that fails now and then with no change that explains it.", Note: "On this team: it has failed more than once. A failure seen only once is closed.", Aliases: []string{"flakes", "flaky"}},
	{Term: "MUST", Meaning: "A reviewer's three levels. MUST: fix before it lands. SHOULD: fix in a later change. INFO: a note only.", Note: "Matched in capitals only, so the plain words \"must\" and \"should\" are never underlined.", Aliases: []string{"SHOULD", "INFO", "MUSTs", "SHOULDs"}, MatchCase: true},
	{Term: "red-first", Meaning: "A new test is run before the fix and seen to fail, so we know it really tests the fix.", Aliases: []string{"red first"}},
	{Term: "mutant", Meaning: "A small break put into the code on purpose, to prove that a test catches it. It is removed afterwards.", Aliases: []string{"mutants"}},
	{Term: "golden", Meaning: "A saved copy of the expected output. A test compares the real output with it.", Aliases: []string{"goldens", "golden file"}},
	{Term: "census", Meaning: "A test that counts every item of one kind (pages, cards, routes), so nothing is added without being noticed.", Aliases: []string{"censuses"}},
	{Term: "start bytes", Meaning: "The size of the code and styles the dashboard loads when it opens. A test keeps it under a limit.", Aliases: []string{"start-bytes"}},
	{Term: "provenance", Meaning: "Signed proof that a release file was built from the tagged commit by the release workflow."},
	{Term: "rebase onto the tag", Meaning: "Move a branch's changes so they sit on top of the released commit.", Aliases: []string{"rebased onto the tag"}},
	{Term: "release branch", Meaning: "The branch that collects the changes for the next release while main is frozen for the current one.", Aliases: []string{"release/vNEXT"}},
}

// GlossarySeedCount is how many words come with Coral in all: the built-in ones and a team's starting ones.
func GlossarySeedCount() int { return len(glossaryBuiltIns) + len(glossarySeeds) }

func (s *Store) initGlossary(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS glossary_words (
			id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, term TEXT NOT NULL, term_key TEXT NOT NULL,
			meaning TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', example TEXT NOT NULL DEFAULT '', aliases TEXT NOT NULL DEFAULT '[]',
			match_case INTEGER NOT NULL DEFAULT 0, added_by TEXT NOT NULL DEFAULT '', edited_by TEXT NOT NULL DEFAULT '',
			operator_edited INTEGER NOT NULL DEFAULT 0, is_new INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (project, term_key))`,
		`CREATE TABLE IF NOT EXISTS glossary_seeded (project TEXT PRIMARY KEY, seeded_at TEXT NOT NULL)`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

type glossaryRow struct {
	ID             int64  `db:"id"`
	Project        string `db:"project"`
	Term           string `db:"term"`
	Meaning        string `db:"meaning"`
	Note           string `db:"note"`
	Example        string `db:"example"`
	Aliases        string `db:"aliases"`
	MatchCase      bool   `db:"match_case"`
	AddedBy        string `db:"added_by"`
	EditedBy       string `db:"edited_by"`
	OperatorEdited bool   `db:"operator_edited"`
	IsNew          bool   `db:"is_new"`
	CreatedAt      string `db:"created_at"`
	UpdatedAt      string `db:"updated_at"`
}

const glossaryCols = `id, project, term, meaning, note, example, aliases, match_case, added_by, edited_by, operator_edited, is_new, created_at, updated_at`

func (r glossaryRow) word() GlossaryWord {
	var al []string
	_ = json.Unmarshal([]byte(r.Aliases), &al)
	if al == nil {
		al = []string{}
	}
	return GlossaryWord{ID: r.ID, Scope: GlossaryTeam, Project: r.Project, Term: r.Term, Meaning: r.Meaning, Note: r.Note, Example: r.Example, Aliases: al, MatchCase: r.MatchCase,
		AddedBy: r.AddedBy, EditedBy: r.EditedBy, OperatorEdited: r.OperatorEdited, New: r.IsNew, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt}
}

func glossaryKey(term string) string { return strings.ToLower(strings.Join(strings.Fields(term), " ")) }

// cleanGlossaryText trims a one-line field and refuses a control character or a line break in it.
func cleanGlossaryText(field, v string, max int, multi bool) (string, error) {
	v = strings.TrimSpace(v)
	for _, r := range v {
		if unicode.IsControl(r) && !(multi && r == '\n') {
			return "", glossaryInvalid(field + " may not hold a control character or a line break")
		}
		if unicode.Is(unicode.Cf, r) { // zero-width and bidi format characters: the Operator would read something other than what is stored
			return "", glossaryInvalid(field + " may not hold an invisible or text-direction character")
		}
	}
	if len([]rune(v)) > max {
		return "", glossaryInvalid(fmt.Sprintf("%s is longer than %d characters", field, max))
	}
	return v, nil
}

func cleanGlossaryAliases(al []string, term string) ([]string, error) {
	out := []string{}
	seen := map[string]bool{glossaryKey(term): true}
	for _, a := range al {
		a, err := cleanGlossaryText("another form", a, GlossaryTermMax, false)
		if err != nil {
			return nil, err
		}
		if a == "" || seen[glossaryKey(a)] {
			continue
		}
		seen[glossaryKey(a)] = true
		out = append(out, a)
	}
	if len(out) > GlossaryAliasesMax {
		return nil, glossaryInvalid(fmt.Sprintf("a word has at most %d other forms", GlossaryAliasesMax))
	}
	return out, nil
}

// builtInWord is the fixed word with its negative id.
func builtInWord(i int) GlossaryWord {
	w := glossaryBuiltIns[i]
	w.ID = int64(-(i + 1))
	w.Scope = GlossaryBuiltIn
	w.AddedBy = "Coral"
	if w.Aliases == nil {
		w.Aliases = []string{}
	}
	return w
}

// seedGlossary writes a team's first words once; a team that removes them all does not get them back.
func (s *Store) seedGlossary(ctx context.Context, project string) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM glossary_seeded WHERE project = ?`, project); err != nil {
		return err
	}
	if n > 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	now := nowUTC()
	res, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO glossary_seeded (project, seeded_at) VALUES (?, ?)`, project, now)
	if err != nil {
		return err
	}
	if c, _ := res.RowsAffected(); c == 0 {
		return nil // another request seeded it
	}
	for _, w := range glossarySeeds {
		al, _ := json.Marshal(append([]string{}, w.Aliases...))
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO glossary_words (project, term, term_key, meaning, note, example, aliases, match_case, added_by, edited_by, operator_edited, is_new, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Coral', '', 0, 0, ?, ?)`, project, w.Term, glossaryKey(w.Term), w.Meaning, w.Note, w.Example, string(al), w.MatchCase, now, now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// GlossaryWords is the board's glossary: the built-in words, then the team's, by term. A team's first read writes its starting words.
func (s *Store) GlossaryWords(ctx context.Context, project string) ([]GlossaryWord, error) {
	if err := s.seedGlossary(ctx, project); err != nil {
		return nil, err
	}
	var rows []glossaryRow
	if err := s.db.SelectContext(ctx, &rows, `SELECT `+glossaryCols+` FROM glossary_words WHERE project = ? ORDER BY term_key`, project); err != nil {
		return nil, err
	}
	out := make([]GlossaryWord, 0, len(rows)+len(glossaryBuiltIns))
	for i := range glossaryBuiltIns {
		out = append(out, builtInWord(i))
	}
	for _, r := range rows {
		out = append(out, r.word())
	}
	return out, nil
}

// GlossaryWord is one word of the board: a negative id is a built-in word.
func (s *Store) GlossaryWord(ctx context.Context, project string, id int64) (*GlossaryWord, error) {
	if id < 0 {
		if i := int(-id) - 1; i < len(glossaryBuiltIns) {
			w := builtInWord(i)
			return &w, nil
		}
		return nil, nil
	}
	var r glossaryRow
	err := s.db.GetContext(ctx, &r, `SELECT `+glossaryCols+` FROM glossary_words WHERE id = ? AND project = ?`, id, project)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	w := r.word()
	return &w, nil
}

// GlossaryMarks is the shape the page marks text with, and a version that changes when any word does (an ETag for one cached read). A team's word wins over a built-in one with the same term.
func GlossaryMarks(words []GlossaryWord) ([]GlossaryMark, string) {
	team := map[string]bool{}
	for _, w := range words {
		if w.Scope == GlossaryTeam {
			team[glossaryKey(w.Term)] = true
		}
	}
	marks := []GlossaryMark{}
	for _, w := range words {
		if w.Scope == GlossaryBuiltIn && team[glossaryKey(w.Term)] {
			continue
		}
		forms := []string{}
		for _, f := range append([]string{w.Term}, w.Aliases...) {
			if !w.MatchCase {
				f = strings.ToLower(f)
			}
			forms = append(forms, f)
		}
		marks = append(marks, GlossaryMark{ID: w.ID, Term: w.Term, Forms: forms, MatchCase: w.MatchCase, Scope: w.Scope})
	}
	sort.SliceStable(marks, func(i, j int) bool { return marks[i].ID < marks[j].ID })
	b, _ := json.Marshal(marks)
	sum := sha256.Sum256(b)
	return marks, hex.EncodeToString(sum[:6])
}

// AddGlossaryWord adds a team's word, live at once and marked new when an agent added it. A word already there is not replaced: the error carries it.
func (s *Store) AddGlossaryWord(ctx context.Context, project string, in GlossaryWord, by string, operator bool) (*GlossaryWord, error) {
	term, err := cleanGlossaryText("the word", in.Term, GlossaryTermMax, false)
	if err != nil {
		return nil, err
	}
	if term == "" {
		return nil, glossaryInvalid("the word is empty")
	}
	meaning, err := cleanGlossaryText("the meaning", in.Meaning, GlossaryMeaningMax, false)
	if err != nil {
		return nil, err
	}
	if meaning == "" {
		return nil, glossaryInvalid("the meaning is empty: one line in plain words")
	}
	note, err := cleanGlossaryText("the note", in.Note, GlossaryNoteMax, true)
	if err != nil {
		return nil, err
	}
	example, err := cleanGlossaryText("the example", in.Example, GlossaryExampleMax, false)
	if err != nil {
		return nil, err
	}
	aliases, err := cleanGlossaryAliases(in.Aliases, term)
	if err != nil {
		return nil, err
	}
	if err := s.seedGlossary(ctx, project); err != nil {
		return nil, err
	}
	var count int
	if err := s.db.GetContext(ctx, &count, `SELECT COUNT(*) FROM glossary_words WHERE project = ?`, project); err != nil {
		return nil, err
	}
	if count >= GlossaryWordsMax {
		return nil, ErrGlossaryFull
	}
	if ex, err := s.glossaryClash(ctx, project, 0, term, aliases); err != nil {
		return nil, err
	} else if ex != nil {
		return nil, &GlossaryExistsError{Word: *ex}
	}
	al, _ := json.Marshal(aliases)
	now := nowUTC()
	res, err := s.db.ExecContext(ctx, `INSERT INTO glossary_words (project, term, term_key, meaning, note, example, aliases, match_case, added_by, edited_by, operator_edited, is_new, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`, project, term, glossaryKey(term), meaning, note, example, string(al), in.MatchCase, by, operator, !operator, now, now)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.GlossaryWord(ctx, project, id)
}

// glossaryClash finds a team word, other than id, that already has the term or one of the forms as its term or form.
func (s *Store) glossaryClash(ctx context.Context, project string, id int64, term string, aliases []string) (*GlossaryWord, error) {
	words, err := s.GlossaryWords(ctx, project)
	if err != nil {
		return nil, err
	}
	want := map[string]bool{glossaryKey(term): true}
	for _, a := range aliases {
		want[glossaryKey(a)] = true
	}
	for _, w := range words {
		if w.Scope != GlossaryTeam || w.ID == id {
			continue
		}
		forms := append([]string{w.Term}, w.Aliases...)
		for _, f := range forms {
			if want[glossaryKey(f)] {
				w := w
				return &w, nil
			}
		}
	}
	return nil, nil
}

// EditGlossaryWord changes a team word: an agent until the Operator has edited it, the Operator always. The Operator's edit marks it seen.
func (s *Store) EditGlossaryWord(ctx context.Context, project string, id int64, p GlossaryPatch, by string, operator bool) (*GlossaryWord, error) {
	cur, err := s.GlossaryWord(ctx, project, id)
	if err != nil {
		return nil, err
	}
	if cur == nil {
		return nil, ErrGlossaryMissing
	}
	if cur.Scope == GlossaryBuiltIn {
		return nil, ErrGlossaryBuiltIn
	}
	if !operator && cur.OperatorEdited {
		return nil, ErrGlossaryLocked
	}
	w := *cur
	if p.Term != nil {
		if w.Term, err = cleanGlossaryText("the word", *p.Term, GlossaryTermMax, false); err != nil {
			return nil, err
		}
		if w.Term == "" {
			return nil, glossaryInvalid("the word is empty")
		}
	}
	if p.Meaning != nil {
		if w.Meaning, err = cleanGlossaryText("the meaning", *p.Meaning, GlossaryMeaningMax, false); err != nil {
			return nil, err
		}
		if w.Meaning == "" {
			return nil, glossaryInvalid("the meaning is empty: one line in plain words")
		}
	}
	if p.Note != nil {
		if w.Note, err = cleanGlossaryText("the note", *p.Note, GlossaryNoteMax, true); err != nil {
			return nil, err
		}
	}
	if p.Example != nil {
		if w.Example, err = cleanGlossaryText("the example", *p.Example, GlossaryExampleMax, false); err != nil {
			return nil, err
		}
	}
	if p.Aliases != nil {
		w.Aliases = *p.Aliases
	}
	if w.Aliases, err = cleanGlossaryAliases(w.Aliases, w.Term); err != nil {
		return nil, err
	}
	if p.MatchCase != nil {
		w.MatchCase = *p.MatchCase
	}
	if ex, err := s.glossaryClash(ctx, project, id, w.Term, w.Aliases); err != nil {
		return nil, err
	} else if ex != nil {
		return nil, &GlossaryExistsError{Word: *ex}
	}
	al, _ := json.Marshal(w.Aliases)
	isNew := w.New && !operator
	opEdited := w.OperatorEdited || operator
	if _, err := s.db.ExecContext(ctx, `UPDATE glossary_words SET term = ?, term_key = ?, meaning = ?, note = ?, example = ?, aliases = ?, match_case = ?, edited_by = ?, operator_edited = ?, is_new = ?, updated_at = ?
		WHERE id = ? AND project = ?`, w.Term, glossaryKey(w.Term), w.Meaning, w.Note, w.Example, string(al), w.MatchCase, by, opEdited, isNew, nowUTC(), id, project); err != nil {
		return nil, err
	}
	return s.GlossaryWord(ctx, project, id)
}

// MarkGlossaryWordSeen clears "new" on a word: the Operator has opened it. It changes nothing else, so an agent may still edit it.
func (s *Store) MarkGlossaryWordSeen(ctx context.Context, project string, id int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE glossary_words SET is_new = 0 WHERE id = ? AND project = ?`, id, project)
	return err
}

// RemoveGlossaryWord deletes a team word; a built-in word is refused. Posts and tasks do not change.
func (s *Store) RemoveGlossaryWord(ctx context.Context, project string, id int64) error {
	if id < 0 {
		return ErrGlossaryBuiltIn
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM glossary_words WHERE id = ? AND project = ?`, id, project)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrGlossaryMissing
	}
	return nil
}
