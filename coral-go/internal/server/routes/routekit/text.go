package routekit

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// MaxSavedField is the longest a saved short field (a team, an agent, an author) or a cleaned remote answer is kept (#4510).
const MaxSavedField = 300

// LinkRequestSecretHeader carries a link request's poll secret (#21220): the computer's routes read it, a Hub's join sends it.
const LinkRequestSecretHeader = "X-Link-Request-Secret"

// CleanSavedField trims s, cuts it to MaxSavedField bytes on a character boundary and drops invisible characters (stripInvisible).
func CleanSavedField(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > MaxSavedField {
		s = s[:MaxSavedField]
		for !utf8.ValidString(s) {
			s = s[:len(s)-1]
		}
	}
	return stripInvisible(s)
}

// joinerRun is the most joiners kept in one run: one. Emoji sequences and Persian words put a single joiner between two characters; two or more in a row carry nothing visible (agreed with coral-hub, #20336).
const joinerRun = 1

// joinerRune is a character that is format (Cf) but has a visible use between two characters of a script: ZWJ and ZWNJ (emoji sequences, Persian and Indic words).
func joinerRune(r rune) bool { return r == 0x200C || r == 0x200D }

// flagBase is the black flag that starts a subdivision flag.
const flagBase = 0x1F3F4

// subdivisionFlags are the only three tag sequences that make a flag: England (gbeng), Scotland (gbsct) and Wales (gbwls), each as tag characters (U+E0000 plus the ASCII letter) and ended
// by the cancel tag U+E007F. Any other tag sequence is not a flag and is dropped (agreed with coral-hub, #20339).
var subdivisionFlags = []string{"gbeng", "gbsct", "gbwls"}

const cancelTag = 0xE007F

// flagLen is how many runes from rs[i] make one of the three flags, or 0 when rs[i:] does not start with one.
func flagLen(rs []rune, i int) int {
	if rs[i] != flagBase {
		return 0
	}
next:
	for _, name := range subdivisionFlags {
		n := 1 + len(name) + 1
		if i+n > len(rs) || rs[i+n-1] != cancelTag {
			continue
		}
		for k := 0; k < len(name); k++ {
			if rs[i+1+k] != 0xE0000+rune(name[k]) {
				continue next
			}
		}
		return n
	}
	return 0
}

// stripInvisible drops control and format characters (RTL override, zero width space, BOM) as the Hub does (#20329). Two kinds are kept: a run of ZWJ or ZWNJ when the character before
// and the one after it are both non-ASCII and visible, and the run is a single joiner (a family emoji and a Persian word keep theirs, "ad<ZWJ>min" does not, #20333); and a tag character only inside one of the three subdivision flags (England, Scotland, Wales), wherever it stands (#20336, #20339): any other tag character, the channel for hiding ASCII text in a name, is dropped.
func stripInvisible(s string) string {
	rs := []rune(s)
	out := make([]rune, 0, len(rs))
	for i := 0; i < len(rs); i++ {
		r := rs[i]
		switch {
		case flagLen(rs, i) > 0:
			n := flagLen(rs, i)
			out = append(out, rs[i:i+n]...)
			i += n - 1
		case joinerRune(r):
			j := i
			for j < len(rs) && joinerRune(rs[j]) {
				j++
			}
			before := len(out) > 0 && out[len(out)-1] > unicode.MaxASCII
			after := j < len(rs) && rs[j] > unicode.MaxASCII && !unicode.IsControl(rs[j]) && !unicode.Is(unicode.Cf, rs[j])
			if before && after && j-i <= joinerRun {
				out = append(out, rs[i:j]...)
			}
			i = j - 1
		case unicode.IsControl(r) || unicode.Is(unicode.Cf, r):
		default:
			out = append(out, r)
		}
	}
	return string(out)
}

// Plural is one when n is 1, else many.
func Plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

// NoteLine is text from a skill's author as one clean line: control and invisible characters out, spaces folded, an @ written (at) so it cannot mention anyone, a backtick and a quote turned into
// plain apostrophes so it cannot close the frame it sits in, cut at max characters.
func NoteLine(s string, max int) string {
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\r' || r == '\t':
			return ' '
		case r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) || unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp):
			return -1
		case r == '`' || r == '"':
			return '\''
		}
		return r
	}, s)
	s = strings.ReplaceAll(strings.Join(strings.Fields(s), " "), "@", "(at)")
	if utf8.RuneCountInString(s) > max {
		s = string([]rune(s)[:max]) + "…"
	}
	return s
}

// Deref is the string a pointer holds, or "" for nil.
func Deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
