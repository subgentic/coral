package hooks

import (
	"strings"
	"testing"
	"unicode/utf8"
)

// Truncate keeps its byte limit and never cuts a multi-byte character in half (the cut backs up to the character's start).
func TestTruncateNeverSplitsACharacter(t *testing.T) {
	cases := []struct {
		in   string
		max  int
		want string
	}{
		{"short", 10, "short"},
		{"exactly-10", 10, "exactly-10"},
		{"aaaaaaaaaaaaaaaaéééé", 20, "aaaaaaaaaaaaaaaa..."},
		{strings.Repeat("é", 10), 8, "éé..."},
		{strings.Repeat("日本語", 5), 10, "日本..."},
		{"abcdefghij", 8, "abcde..."},
	}
	for _, c := range cases {
		got := Truncate(c.in, c.max)
		if !utf8.ValidString(got) {
			t.Errorf("Truncate(%q, %d) = %q: not valid UTF-8", c.in, c.max, got)
		}
		if len(got) > c.max {
			t.Errorf("Truncate(%q, %d) = %q: %d bytes, over the limit", c.in, c.max, got, len(got))
		}
		if got != c.want {
			t.Errorf("Truncate(%q, %d) = %q, want %q", c.in, c.max, got, c.want)
		}
	}
}
