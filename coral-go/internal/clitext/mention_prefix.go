package clitext

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// MissingMentions returns the names, in order, that body does not already start with as a mention (task #24225). A post on a task gets "@<creator>: " added in front, and
// --to adds "@Name "; a body that begins "@Backend Dev: ..." was stored as "@Backend Dev: @Backend Dev: ...". The run of mentions at the start of body is read for the names
// given, in any order, case ignored, each with or without its colon; reading stops at the first word that is not one of them. "@Backend Dev 2" is not "@Backend Dev".
func MissingMentions(body string, names []string) []string {
	have := map[int]bool{}
	rest := strings.TrimLeftFunc(body, unicode.IsSpace)
	for strings.HasPrefix(rest, "@") {
		hit := -1
		for i, name := range names {
			if n := len(name); !have[i] && n > 0 && len(rest) >= 1+n && strings.EqualFold(rest[1:1+n], name) && mentionEnds(rest[1+n:]) {
				hit = i
				break
			}
		}
		if hit < 0 {
			break
		}
		have[hit] = true
		rest = strings.TrimPrefix(rest[1+len(names[hit]):], ":")
		rest = strings.TrimLeftFunc(rest, unicode.IsSpace)
	}
	var out []string
	for i, name := range names {
		if !have[i] {
			out = append(out, name)
		}
	}
	return out
}

// mentionEnds reports whether after is the end of a mention: a colon, or a space not followed by a number (which would make it a numbered name, "@Backend Dev 2").
func mentionEnds(after string) bool {
	if after == "" || after[0] == ':' {
		return true
	}
	r, _ := utf8.DecodeRuneInString(after)
	if !unicode.IsSpace(r) {
		return false
	}
	next, _ := utf8.DecodeRuneInString(strings.TrimLeftFunc(after, unicode.IsSpace))
	return !unicode.IsDigit(next)
}
