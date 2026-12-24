package board

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// A team that asks for it has its board posts read for the heavy-run baseline (#13671): HEAVY RUN START and END posts, and the phrases people used to ask for a machine before the resource queue. It is OFF by
// default (design-14170 Area 7): a team that never turns it on has no posts read, and the words below are not looked for. The words are the team's own to change; the defaults are what the Coral team posted.

// settingHeavyPosts holds a team's HeavyRules as one JSON value in board_settings.
const settingHeavyPosts = "heavy_post_matching"

// MachineWord says that a post with Word in it is about Machine.
type MachineWord struct {
	Word    string `json:"word"`
	Machine string `json:"machine"`
}

// HeavyRules is a team's opt-in to the post baseline and its words. Enabled is the only switch: a list left empty takes the default when it is on.
type HeavyRules struct {
	Enabled bool `json:"enabled"`
	// Marker is the words a start or end post has before START or END ("heavy run": HEAVY RUN START, HEAVY RUN END).
	Marker string `json:"marker"`
	// SlotPhrases are the words that make a post a request for a machine slot (lower case, matched anywhere in the post).
	SlotPhrases []string `json:"slot_phrases"`
	// Machines name the machine a post is about by a word in it; the longest word that appears wins. The machines the resource queue knows (a resource's name and its machine) are found without being listed.
	Machines []MachineWord `json:"machines"`
	// DefaultMachine is the machine of a start post that names none.
	DefaultMachine string `json:"default_machine"`
	// ResourceMachines are the words of the resource queue's own resources (a resource's key and machine) and the machine each means. Not stored: the server fills it from the queue it has now, so a post that
	// names a resource is counted on that resource's machine, derived from the claim and never from a word list.
	ResourceMachines map[string]string `json:"-"`
}

const (
	maxHeavyPhrases = 50
	maxHeavyWords   = 50
	maxHeavyLen     = 100
)

// DefaultHeavyRules are the words an enabled setting reads when a team fills nothing else in. They name no machine of anyone's: a team that wants its runs counted by machine lists its machine words, or names its
// resources in its posts (the machine is then derived from the queue).
func DefaultHeavyRules() HeavyRules {
	return HeavyRules{
		Enabled:        true,
		Marker:         "heavy run",
		SlotPhrases:    []string{"slot request", "need a heavy run", "need the next slot", "waiting for your call", "may i run"},
		DefaultMachine: "unknown",
	}
}

// Validate refuses a list that is too long or a word that is empty or too long. What it keeps is trimmed and lower-cased where matching is by lower case.
func (r HeavyRules) Validate() (HeavyRules, error) {
	r.Marker = strings.ToLower(strings.TrimSpace(r.Marker))
	r.DefaultMachine = strings.TrimSpace(r.DefaultMachine)
	if len(r.Marker) > maxHeavyLen || len(r.DefaultMachine) > maxHeavyLen {
		return r, fmt.Errorf("marker and default_machine are at most %d characters", maxHeavyLen)
	}
	if len(r.SlotPhrases) > maxHeavyPhrases || len(r.Machines) > maxHeavyWords {
		return r, fmt.Errorf("at most %d slot phrases and %d machine words", maxHeavyPhrases, maxHeavyWords)
	}
	phrases := make([]string, 0, len(r.SlotPhrases))
	for _, p := range r.SlotPhrases {
		p = strings.ToLower(strings.TrimSpace(p))
		if p == "" || len(p) > maxHeavyLen {
			return r, fmt.Errorf("a slot phrase is 1 to %d characters", maxHeavyLen)
		}
		phrases = append(phrases, p)
	}
	r.SlotPhrases = phrases
	words := make([]MachineWord, 0, len(r.Machines))
	for _, m := range r.Machines {
		m.Word, m.Machine = strings.ToLower(strings.TrimSpace(m.Word)), strings.TrimSpace(m.Machine)
		if m.Word == "" || m.Machine == "" || len(m.Word) > maxHeavyLen || len(m.Machine) > maxHeavyLen {
			return r, fmt.Errorf("a machine word needs a word and a machine, each up to %d characters", maxHeavyLen)
		}
		words = append(words, m)
	}
	r.Machines = words
	return r, nil
}

// HeavyMatcher is HeavyRules ready to read posts: its patterns are compiled once.
type HeavyMatcher struct {
	markerText string // the marker, lower case: the posts query pre-filters on it
	marker     *regexp.Regexp
	slots      []string
	words      []machineRe
	def        string
}

type machineRe struct {
	re      *regexp.Regexp
	machine string
	n       int  // the word's length: the longest word that appears wins
	team    bool // from the team's own list: the queue's resources are tried first
}

// Matcher is r made ready to use, with the defaults for what is left empty, or nil when the team has not turned the baseline on: a nil matcher reads nothing, finds no runs and counts no requests.
func (r HeavyRules) Matcher() *HeavyMatcher {
	if !r.Enabled {
		return nil
	}
	d := DefaultHeavyRules()
	if r.Marker == "" {
		r.Marker = d.Marker
	}
	if len(r.SlotPhrases) == 0 {
		r.SlotPhrases = d.SlotPhrases
	}
	if r.DefaultMachine == "" {
		r.DefaultMachine = d.DefaultMachine
	}
	m := &HeavyMatcher{
		markerText: r.Marker,
		marker:     regexp.MustCompile(`(?i)` + regexp.QuoteMeta(r.Marker) + ` (start|end)`),
		slots:      r.SlotPhrases,
		def:        r.DefaultMachine,
	}
	add := func(word, machine string, team bool) {
		m.words = append(m.words, machineRe{re: regexp.MustCompile(`(?i)\b` + regexp.QuoteMeta(word) + `\b`), machine: machine, n: len(word), team: team})
	}
	for w, machine := range r.ResourceMachines {
		add(strings.ToLower(w), machine, false)
	}
	for _, mw := range r.Machines {
		add(mw.Word, mw.Machine, true)
	}
	sort.SliceStable(m.words, func(i, j int) bool {
		a, b := m.words[i], m.words[j]
		if a.team != b.team {
			return !a.team // the claim's resource first, the team's words after
		}
		return a.n > b.n
	})
	return m
}

// machineOf is the machine a start post is about: the longest word it names, else the default.
func (m *HeavyMatcher) machineOf(text string) string {
	for _, w := range m.words {
		if w.re.MatchString(text) {
			return w.machine
		}
	}
	return m.def
}

// kind is "start", "end" or "" for a post: the words must not be quoted (a rule that tells people what to post) nor a pair written as START/END or a template with <what>.
func (m *HeavyMatcher) kind(text string) string {
	for _, h := range m.marker.FindAllStringSubmatchIndex(text, -1) {
		if h[0] > 0 && strings.ContainsRune("'\"`", rune(text[h[0]-1])) {
			continue
		}
		if h[1] < len(text) && (text[h[1]] == '/' || text[h[1]] == '<') {
			continue
		}
		return strings.ToLower(text[h[2]:h[3]])
	}
	return ""
}

func (m *HeavyMatcher) isSlotRequest(text string) bool {
	l := strings.ToLower(text)
	for _, p := range m.slots {
		if strings.Contains(l, p) {
			return true
		}
	}
	return false
}

// GetHeavyRules reads the team's setting; a team that never saved one has the baseline off. A value that cannot be read is an error, never "off" by accident.
func (s *Store) GetHeavyRules(ctx context.Context, project string) (HeavyRules, error) {
	raw, err := s.boardSettingValue(ctx, project, settingHeavyPosts)
	if err != nil || raw == "" {
		return HeavyRules{}, err
	}
	var r HeavyRules
	if err := json.Unmarshal([]byte(raw), &r); err != nil {
		return HeavyRules{}, err
	}
	return r.Validate()
}

// SetHeavyRules validates and saves the team's setting, and returns what was saved.
func (s *Store) SetHeavyRules(ctx context.Context, project string, r HeavyRules) (HeavyRules, error) {
	r, err := r.Validate()
	if err != nil {
		return r, err
	}
	b, err := json.Marshal(r)
	if err != nil {
		return r, err
	}
	return r, s.SetBoardSetting(ctx, project, settingHeavyPosts, string(b))
}

// HeavyRulesByTeam is the setting of each team that turned the baseline on, by team. A team whose value cannot be read is left out and the rest are read: one bad value costs that team's numbers only.
func (s *Store) HeavyRulesByTeam(ctx context.Context) (map[string]HeavyRules, error) {
	var rows []struct {
		Project string `db:"project"`
		Value   string `db:"value"`
	}
	if err := s.db.SelectContext(ctx, &rows, `SELECT project, value FROM board_settings WHERE key = ?`, settingHeavyPosts); err != nil {
		return nil, err
	}
	out := map[string]HeavyRules{}
	for _, row := range rows {
		var r HeavyRules
		if json.Unmarshal([]byte(row.Value), &r) != nil {
			continue
		}
		if r, err := r.Validate(); err == nil && r.Enabled {
			out[row.Project] = r
		}
	}
	return out, nil
}
