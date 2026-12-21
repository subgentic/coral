package live

import (
	"bytes"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/subgentic/coral/pkg/redact"
	"golang.org/x/text/unicode/norm"
)

// AgentFacts is the input for one agent: the named facts the builder may read, filled by the caller from whatever store it has (LiveSource, a later
// slice). It is not a session row, so nothing else can reach a frame. Shown is the owner's choice at this computer; a new agent starts false.
type AgentFacts struct {
	RealName  string
	Role      string
	Status    Status
	TaskTitle string
	Shown     bool
	Chat      []ChatRow // the chosen agent's newest messages, when it is the one with chat on
}

// PostFacts is one board post: the author's real name, its text and its time.
type PostFacts struct {
	Author string
	Text   string
	At     time.Time
}

// Input is everything a frame is built from.
type Input struct {
	Team   string // the team's name (task #28207)
	Agents []AgentFacts
	Posts  []PostFacts
}

// Options are the builder's settings. Seq is the frame's sequence, held by the caller.
type Options struct{ Seq uint64 }

const (
	windowPosts     = 3
	minBoundaryName = 4
	maxPosts        = 50
	maxChat         = 12 // the chat window: the last 12 messages
	maxText         = 500
	maxTask         = 120
	maxLabel        = 40
	maxName         = 40 // a team's or an agent's display name (task #28207)
	hitNeigh        = 5  // posts withheld before and after a post that was withheld for a secret (design note section 4)
	ownerLabel      = "Operator"
)

var (
	idRE        = regexp.MustCompile(`coral://\S*`)
	pathRE      = regexp.MustCompile(`(/Users/|/home/|[A-Za-z]:\\|~/)`)
	mentionRE   = regexp.MustCompile(`@[\p{L}\p{N}_][\p{L}\p{N}_.\- ]*`)
	nameCharsRE = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} _.\-]*$`) // a display name's closed charset (task #28207)
)

// clean drops control, bidirectional and zero-width characters, and cuts to max characters.
func clean(s string, max int) string {
	var b strings.Builder
	for _, r := range s {
		if unicode.Is(unicode.Cc, r) && r != '\n' && r != '\t' {
			continue
		}
		if unicode.Is(unicode.Cf, r) || r == '\u2028' || r == '\u2029' {
			continue
		}
		b.WriteRune(r)
	}
	rs := []rune(b.String())
	if len(rs) > max {
		rs = rs[:max]
	}
	return string(rs)
}

// scan reports whether text is safe to show: the redactor found nothing to change and did not fail. A failure, a refusing redactor or an overrun budget
// is "not safe": nothing goes out that no rule could judge (MUST 3).
func scan(red redact.Redactor, text string) bool {
	if text == "" {
		return true
	}
	out, err := red.Text([]byte(text))
	return err == nil && bytes.Equal(out, []byte(text))
}

// Build makes the frame. Every public field is set by name; a string that cannot be judged is left out or withheld.
func Build(in Input, opt Options, red redact.Redactor) Frame {
	f := Frame{V: 1, Seq: opt.Seq, Team: teamName(red, in), Agents: []Agent{}, Posts: []Post{}}
	label := map[string]string{} // real name (lower case) -> public label, "" when hidden
	roles := make([]string, len(in.Agents))
	n := 0
	for i, a := range in.Agents {
		key := strings.ToLower(strings.TrimSpace(a.RealName))
		if !a.Shown {
			if key != "" {
				label[key] = ""
			}
			continue
		}
		n++
		l := roleLabel(red, a, in.Agents) // "" when no rule lets it through: Agent N instead
		if l == "" {
			l = "Agent " + itoa(n)
		}
		roles[i] = l
		if key != "" {
			label[key] = l
		}
	}
	// names no public text may carry in any equivalent form (task #28500): a hidden agent's, and a shown agent's whose display name is left out (the owner did not choose to show it)
	names := make([]string, len(in.Agents)) // display name per agent, "" when left out
	var protected [][]string
	for i, a := range in.Agents {
		nm := displayName(red, a.RealName)
		if nm != "" && namesAnyoneBut(nm, in.Agents, a.RealName) {
			nm = "" // a display name that holds another agent's name is left out
		}
		names[i] = nm
		if !a.Shown || nm == "" {
			if w := canonWords(a.RealName); len(w) > 0 {
				protected = append(protected, w)
			}
		}
	}
	for i, a := range in.Agents {
		if !a.Shown {
			continue
		}
		name := names[i]
		own := "" // only a name that is shown on purpose stays as it is in its agent's task and chat (task #28207); a left-out name is replaced by the agent's label like any other
		if name != "" {
			own = strings.ToLower(strings.TrimSpace(a.RealName))
		}
		task := ""
		if t, ok := publicText(a.TaskTitle, label, own, maxTask, protected); ok && scan(red, t) && scan(red, a.TaskTitle) {
			task = t
		}
		f.Agents = append(f.Agents, Agent{Role: roles[i], Name: name, Status: statusWord(a.Status), Task: task, Chat: buildChat(a.Chat, label, own, red, protected)})
	}
	posts := in.Posts
	if len(posts) > maxPosts {
		posts = posts[len(posts)-maxPosts:]
	}
	items := make([]Post, len(posts))
	hit := make([]bool, len(posts))
	for i, p := range posts {
		author, ok := publicAuthor(p.Author, label)
		text, ok2 := publicText(p.Text, label, "", maxText, protected)
		if !ok || !ok2 {
			items[i] = Post{W: true}
			continue
		}
		if !scan(red, text) || !scan(red, p.Text) {
			items[i] = Post{W: true}
			hit[i] = true
			continue
		}
		items[i] = Post{From: author, Text: text, At: p.At.Unix()}
	}
	raws := make([]string, len(posts))
	for i, p := range posts {
		raws[i] = p.Text
	}
	for i, w := range spreadHits(red, raws, hit) {
		if w {
			items[i] = Post{W: true}
		}
	}
	for _, it := range items {
		if it.W && len(f.Posts) > 0 && f.Posts[len(f.Posts)-1].W {
			continue // a run of withheld posts is one marker: a count does not leak
		}
		f.Posts = append(f.Posts, it)
	}
	return f
}

// spreadHits is the rule both posts and chat messages follow: a secret can be cut across neighbouring items, so the joined text of each run of windowPosts items is scanned too, and a run that holds a hit, with
// no item in it a hit already, is a hit at every item of the run; then every item within hitNeigh before and after a hit is withheld (design note section 4). hit is changed; the result says which items to withhold.
// unixOrZero is a time's unix seconds, 0 for a message with no readable time (omitted from the frame).
func unixOrZero(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.Unix()
}

func spreadHits(red redact.Redactor, raws []string, hit []bool) []bool {
	for i := 0; i+1 < len(raws); i++ {
		for size := 2; size <= windowPosts; size++ { // runs of 2 and of 3: a token cut in two ends where the next item begins
			end := i + size
			if end > len(raws) {
				break
			}
			var parts []string
			explained := false // an item in the run that is a hit on its own already explains a hit of the run
			for j, r := range raws[i:end] {
				parts = append(parts, r)
				explained = explained || hit[i+j]
			}
			if explained {
				continue
			}
			for _, sep := range []string{"\n", ""} {
				if !scan(red, strings.Join(parts, sep)) {
					for j := i; j < end; j++ {
						hit[j] = true
					}
					break
				}
			}
		}
	}
	w := make([]bool, len(raws))
	for i := range hit {
		if !hit[i] {
			continue
		}
		for j := i - hitNeigh; j <= i+hitNeigh; j++ {
			if j >= 0 && j < len(w) {
				w[j] = true
			}
		}
	}
	return w
}

// buildChat makes the chosen agent's chat: the last maxChat messages, each cut at maxText, a real name replaced by its label, scanned whole (cut and uncut), the joined neighbours scanned too, and a hit withholds
// the messages around it (spreadHits). A message nobody can judge is {w:true}; a run of them is one marker.
func buildChat(rows []ChatRow, label map[string]string, own string, red redact.Redactor, protected [][]string) []Chat {
	if len(rows) > maxChat {
		rows = rows[len(rows)-maxChat:]
	}
	if len(rows) == 0 {
		return nil
	}
	items := make([]Chat, len(rows))
	hit := make([]bool, len(rows))
	raws := make([]string, len(rows))
	for i, r := range rows {
		raws[i] = r.Text
		from := "agent"
		if r.From == "person" {
			from = "person"
		}
		text, ok := publicText(r.Text, label, own, maxText, protected)
		if !ok || text == "" {
			items[i] = Chat{W: true}
			continue
		}
		if !scan(red, text) || !scan(red, r.Text) {
			items[i] = Chat{W: true}
			hit[i] = true
			continue
		}
		items[i] = Chat{From: from, Text: text, At: unixOrZero(r.At)}
	}
	for i, w := range spreadHits(red, raws, hit) {
		if w {
			items[i] = Chat{W: true}
		}
	}
	var out []Chat
	for _, it := range items {
		if it.W && len(out) > 0 && out[len(out)-1].W {
			continue
		}
		out = append(out, it)
	}
	return out
}

// statusWord maps to the four words the public sees; anything else is idle.
func statusWord(s Status) string {
	switch s {
	case StatusWorking, StatusIdle, StatusWaiting, StatusAsleep:
		return string(s)
	}
	return string(StatusIdle)
}

// namesAnyoneBut reports whether text holds the real name of any agent other than own (task #28207: an agent's own name is not hidden from its own role, task and chat).
func namesAnyoneBut(t string, agents []AgentFacts, own string) bool {
	own = strings.ToLower(strings.TrimSpace(own))
	for _, a := range agents {
		if r := strings.TrimSpace(a.RealName); r != "" && strings.ToLower(r) != own && len(nameSpans(nameRE(r), r, t)) > 0 {
			return true
		}
	}
	return false
}

// namesLongestFirst orders the real names longest first, so "Ada Lovelace" is replaced before "Ada" and no half of a name is left behind (QA's SHOULD).
func namesLongestFirst(label map[string]string) []string {
	var names []string
	for real := range label {
		if real != "" {
			names = append(names, real)
		}
	}
	sort.Slice(names, func(i, j int) bool {
		if len(names[i]) != len(names[j]) {
			return len(names[i]) > len(names[j])
		}
		return names[i] < names[j]
	})
	return names
}

func safeText(s string) bool { return !pathRE.MatchString(s) && !idRE.MatchString(s) }

// publicAuthor is the label of a shown agent. A hidden agent's post is withheld (MUST 5). Someone who is no agent is the Operator, never a real name.
func publicAuthor(real string, label map[string]string) (string, bool) {
	l, known := label[strings.ToLower(strings.TrimSpace(real))]
	if !known {
		return ownerLabel, true
	}
	return l, l != ""
}

// publicText cleans a post (own: the lower-cased name of the shown agent whose task or chat this is, kept as it is, "" when that name is not shown on purpose or for a post), cuts a coral:// id, and replaces a real agent name or
// @mention with its public label, then cuts to max characters (task #28500: names are replaced BEFORE any cut, and a name cut in two at the end is dropped, so no prefix of one is left, the agent's own shown name too, task #28503). A post naming a hidden agent, an
// unknown @mention or a path is withheld (the owner's label rule would be void otherwise), and so is one holding, as whole words in any equivalent Unicode form or case, a protected name (hidden, or not shown on purpose).
func publicText(text string, label map[string]string, own string, max int, protected [][]string) (string, bool) {
	t := cutAtName(clean(text, len(text)), 4*maxText, label) // names are replaced below, so cut after
	t = idRE.ReplaceAllString(t, "")
	if pathRE.MatchString(t) {
		return "", false
	}
	for _, m := range mentionRE.FindAllString(t, -1) {
		if !startsWithKnown(strings.TrimPrefix(m, "@"), label) {
			return "", false // an @mention of nobody we know
		}
	}
	for _, real := range namesLongestFirst(label) {
		if real == own {
			continue // the shown agent's own name is kept as it is (task #28207)
		}
		l := label[real]
		spans := nameSpans(nameRE(real), real, t)
		if len(spans) == 0 {
			continue
		}
		if l == "" {
			return "", false
		}
		t = replaceSpans(t, spans, l)
	}
	for _, real := range namesLongestFirst(label) {
		if real == own {
			continue
		}
		var ok bool
		if t, ok = replaceEquivalent(t, real, label[real]); !ok {
			return "", false
		}
	}
	if len(protected) > 0 {
		tw := canonWords(t)
		for _, w := range protected {
			if holdsWords(tw, w) {
				return "", false // a name no literal match found: cleaned, composed, folded or fullwidth
			}
		}
	}
	t = cutAtName(clean(t, len([]rune(t))), max, label)
	// nothing a real name is left: a name the replacement missed withholds the post (the owner's label rule would be void otherwise)
	for real := range label {
		if real != "" && real != own && len(nameSpans(nameRE(real), real, t)) > 0 {
			return "", false
		}
	}
	return t, true
}

// replaceEquivalent replaces every whole-word occurrence of another agent's real name written in an equivalent Unicode form (composed or decomposed, compatibility forms such as fullwidth, any case incl. Greek final sigma;
// the same comparison as canonWords) with its public label, as a literal match is (task #28520, Hub #28486). A hidden name (label "") withholds the text. ok is false only then.
func replaceEquivalent(t, real, label string) (string, bool) {
	nw := canonWords(real)
	if len(nw) == 0 {
		return t, true
	}
	type word struct {
		w          string
		start, end int // byte span of the token (a run of letters, digits and marks) the word came from
	}
	var flat []word
	rs := []rune(t)
	pos := make([]int, len(rs)+1) // byte offset of each rune
	for i, r := range rs {
		pos[i+1] = pos[i] + utf8.RuneLen(r)
	}
	for i := 0; i < len(rs); {
		if !isTokRune(rs[i]) {
			i++
			continue
		}
		j := i
		for j < len(rs) && isTokRune(rs[j]) {
			j++
		}
		for _, w := range canonWords(string(rs[i:j])) {
			flat = append(flat, word{w, pos[i], pos[j]})
		}
		i = j
	}
	var spans [][2]int
	for i := 0; i+len(nw) <= len(flat); {
		ok := true
		for j := range nw {
			if flat[i+j].w != nw[j] {
				ok = false
				break
			}
		}
		if !ok {
			i++
			continue
		}
		if sp := [2]int{flat[i].start, flat[i+len(nw)-1].end}; len(spans) == 0 || sp[0] >= spans[len(spans)-1][1] {
			spans = append(spans, sp) // two words of one token never overlap a span
		}
		i += len(nw)
	}
	if len(spans) == 0 {
		return t, true
	}
	if label == "" {
		return "", false
	}
	return replaceSpans(t, spans, label), true
}

// cutAtName cuts t to max characters. A name cut in two at the cut, inside a word or between the words of a multi-word name, leaves nothing of it: the words of the name seen before the cut (every real name of the label
// table, the agent's own shown one too, compared by canonWords) are dropped with the partial word, so no prefix of a name survives (tasks #28500, #28503). A whole name that ends at the cut is kept, and so are
// unrelated words.
func cutAtName(t string, max int, label map[string]string) string {
	rs := []rune(t)
	if len(rs) <= max {
		return t
	}
	cut := rs[:max]
	midWord := isTokRune(rs[max])
	type tok struct {
		start, end int
		canon      string
	}
	var toks []tok
	for i := 0; i < len(cut); {
		if !isTokRune(cut[i]) {
			i++
			continue
		}
		j := i
		for j < len(cut) && isTokRune(cut[j]) {
			j++
		}
		toks = append(toks, tok{i, j, norm.NFD.String(strings.Join(canonWords(string(cut[i:j])), ""))})
		i = j
	}
	drop := len(cut)
	for real := range label {
		nw := canonWords(real)
		m := len(nw)
		if m == 0 {
			continue
		}
		for i := range nw {
			nw[i] = norm.NFD.String(nw[i]) // a cut between a letter and its combining mark leaves the bare letter: compare decomposed
		}
		for k := 1; k <= m && k <= len(toks); k++ {
			first := len(toks) - k
			ok := true
			for j := 0; j < k-1; j++ {
				if toks[first+j].canon != nw[j] {
					ok = false
					break
				}
			}
			if !ok {
				continue
			}
			last := toks[len(toks)-1]
			atEnd := last.end == len(cut)
			incomplete := false
			switch {
			case atEnd && midWord:
				incomplete = last.canon != "" && len(last.canon) < len(nw[k-1]) && strings.HasPrefix(nw[k-1], last.canon)
			case last.canon == nw[k-1]:
				incomplete = k < m // the words so far are the start of a longer name
			}
			if incomplete && toks[first].start < drop {
				drop = toks[first].start
			}
		}
	}
	return strings.TrimRightFunc(string(cut[:drop]), unicode.IsSpace)
}

// isTokRune is a letter, digit or combining mark: what a word of a name is made of (canonWords).
func isTokRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r) }

// startsWithKnown reports whether s begins with a known real name (a mention may be followed by more words), ignoring case.
func startsWithKnown(s string, label map[string]string) bool {
	for real := range label {
		if real != "" && strings.HasPrefix(s, "") && prefixName(s, real) {
			return true
		}
	}
	return false
}

// prefixName reports whether s begins with the real name on a word boundary.
func prefixName(s, real string) bool {
	for _, sp := range nameSpans(nameRE(real), real, s) {
		if sp[0] == 0 || (sp[0] == 1 && s[0] == '@') {
			return true
		}
	}
	return false
}

// nameRE matches a real name, with an optional @ before it, ignoring case, with any run of white space (double spaces, line breaks, no-break spaces)
// between its words. The text is never sliced by an index found in a lower-cased copy: the indexes below are the original string's.
func nameRE(real string) *regexp.Regexp {
	words := strings.Fields(real)
	for i, w := range words {
		words[i] = regexp.QuoteMeta(w)
	}
	return regexp.MustCompile(`(?i)@?` + strings.Join(words, `[\s\p{Z}]+`))
}

func isWord(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' }

// nameSpans are the matches of re in t. A short name (under minBoundaryName characters) must stand on word boundaries, so "al" does not garble "also";
// a longer one is matched anywhere, so a name run into a word is still found.
func nameSpans(re *regexp.Regexp, real, t string) [][2]int {
	var out [][2]int
	short := utf8.RuneCountInString(real) < minBoundaryName
	for _, m := range re.FindAllStringIndex(t, -1) {
		if !short {
			out = append(out, [2]int{m[0], m[1]}) // a long name is matched anywhere: a name run into a word still names someone
			continue
		}
		if m[0] > 0 {
			if r, _ := utf8.DecodeLastRuneInString(t[:m[0]]); isWord(r) {
				continue
			}
		}
		if m[1] < len(t) {
			if r, _ := utf8.DecodeRuneInString(t[m[1]:]); isWord(r) {
				continue
			}
		}
		out = append(out, [2]int{m[0], m[1]})
	}
	return out
}

func replaceSpans(t string, spans [][2]int, repl string) string {
	var b strings.Builder
	last := 0
	for _, sp := range spans {
		b.WriteString(t[last:sp[0]])
		b.WriteString(repl)
		last = sp[1]
	}
	b.WriteString(t[last:])
	return b.String()
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var d []byte
	for n > 0 {
		d = append([]byte{byte('0' + n%10)}, d...)
		n /= 10
	}
	return string(d)
}

// roleLabel is an agent's role as the frame carries it, or "" for Agent N (task #28487, aligned with the Hub's own check of every role, which cannot tell where a title came from: v1 carries no provenance).
// Every role, a display name a team launch copied into the job title and a title an agent chose when it joined alike, passes displayName on its RAW text, before any cleaning or cut: 1 to maxName characters
// (counted in runes) of the closed charset, nothing a redaction rule changes, no path and no id. A role over 40 characters is left out, never truncated, and a control or format character is outside the charset,
// so it is refused rather than stripped into something that passes. On top of that, as before: a role that holds another agent's real name is left out, and so is a role that holds the agent's OWN name while
// that name fails displayName (it was withheld, so its text does not leave through the role). The names are compared as whole words after cleaning, NFKC and case folding (holdsAgentName), on top of the older
// raw-text check. The label table gets the fallback
// "Agent N", never the refused text, so a task or chat line that names the agent comes out as "Agent N" too.
func roleLabel(red redact.Redactor, a AgentFacts, agents []AgentFacts) string {
	r := displayName(red, a.Role)
	if r == "" {
		return ""
	}
	if namesAnyoneBut(r, agents, a.RealName) {
		return "" // the existing check, kept: another agent's real name anywhere in the text
	}
	own := strings.TrimSpace(a.RealName)
	withheld := own != "" && displayName(red, own) == "" // the agent's own name is shown nowhere, so its text must not leave through the role
	if holdsAgentName(r, agents, own, withheld) {
		return ""
	}
	return r
}

// canonWords is a text as a list of words for comparing names: control and format characters taken out (a zero-width space inside a name), canonically and compatibility equivalent forms made one (NFKC), every
// letter reduced to one member of its Unicode simple case-folding class (so Greek final sigma, capital sigma and sigma are one letter), split on anything that is not a letter, digit or combining mark ("_" and "-"
// separate words).
func canonWords(s string) []string {
	s = norm.NFKC.String(clean(s, len(s)))
	s = strings.Map(foldRune, s)
	return strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) && !unicode.IsMark(r) })
}

// foldRune is the smallest rune of r's simple case-folding class, the same for every case form of a letter.
func foldRune(r rune) rune {
	m := r
	for f := unicode.SimpleFold(r); f != r; f = unicode.SimpleFold(f) {
		if f < m {
			m = f
		}
	}
	return m
}

// holdsWords reports whether text holds name's words, whole and in order.
func holdsWords(text, name []string) bool {
	if len(name) == 0 {
		return false
	}
	for i := 0; i+len(name) <= len(text); i++ {
		ok := true
		for j := range name {
			if text[i+j] != name[j] {
				ok = false
				break
			}
		}
		if ok {
			return true
		}
	}
	return false
}

// holdsAgentName reports whether t holds, as whole words after cleaning, NFKC and case folding, the real name of any agent other than own, or own's when ownWithheld (task #28487). A name that is only part of a longer
// word ("Alicetown" for "Alice") is not held.
func holdsAgentName(t string, agents []AgentFacts, own string, ownWithheld bool) bool {
	tw := canonWords(t)
	ownw := canonWords(own)
	for _, a := range agents {
		nw := canonWords(a.RealName)
		if len(nw) == 0 {
			continue
		}
		if strings.Join(nw, " ") == strings.Join(ownw, " ") && !ownWithheld {
			continue // a shown name of its own agent stays in its own role
		}
		if holdsWords(tw, nw) {
			return true
		}
	}
	return false
}

// displayName is a team's or an agent's name as the frame carries it (task #28207): 1 to maxName characters of letters, digits, spaces, "_", "." and "-", nothing a
// redaction rule changes, no path and no id. Anything else is "" (left out, never repaired).
func displayName(red redact.Redactor, s string) string {
	s = strings.TrimSpace(s)
	if n := utf8.RuneCountInString(s); n == 0 || n > maxName || !nameCharsRE.MatchString(s) || !safeText(s) || !scan(red, s) {
		return ""
	}
	return s
}

// teamName is the team's display name, left out when it holds the name of any agent of the team, a hidden one included: the owner hid that name (task #28244).
func teamName(red redact.Redactor, in Input) string {
	name := displayName(red, in.Team)
	if name != "" && (namesAnyoneBut(name, in.Agents, "") || holdsAgentName(name, in.Agents, "", true)) {
		return "" // a hidden agent's name included, whole-word and in any equivalent Unicode form or case (task #28487)
	}
	return name
}
