// Package outputname compares a task's required output names the way a person writes them (task #25243): "fix-commit.txt", "Fix_Commit" and "fix commit" read alike.
// Only the coral-board CLI's advice uses it, to suggest the name a caller probably meant; the server matches output names exactly (task #25332).
package outputname

import (
	"strings"
	"unicode"
)

// Key is the name with case, '-', '_' and runs of spaces made equal, and a trailing file extension dropped. An extension has a letter in it (".txt", ".md", ".tar.gz" loses ".gz"):
// a version like "release v1.2" keeps its ".2".
func Key(s string) string {
	s = strings.ToLower(strings.Trim(strings.TrimSpace(s), "\"'`"))
	if i := strings.LastIndexByte(s, '.'); i > 0 && i < len(s)-1 && len(s)-i-1 <= 5 && !strings.ContainsAny(s[i+1:], " -_/\\") && strings.IndexFunc(s[i+1:], unicode.IsLetter) >= 0 {
		s = s[:i]
	}
	s = strings.Map(func(r rune) rune {
		if r == '-' || r == '_' {
			return ' '
		}
		return r
	}, s)
	return strings.Join(strings.Fields(s), " ")
}

// Equal says whether two names are the same name by Key.
func Equal(a, b string) bool { return Key(a) == Key(b) }
