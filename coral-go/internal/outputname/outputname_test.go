package outputname

import "testing"

func TestKeyTable(t *testing.T) {
	for _, c := range []struct {
		a, b string
		same bool
	}{
		{"fix-commit.txt", "fix commit", true},
		{"Fix_Commit", "fix commit", true},
		{"  fix   commit  ", "fix-commit", true},
		{"'fix commit'", "fix commit", true},
		{"report.md", "report", true},
		{"report.tar.gz", "report.tar.txt", true}, // only the last extension goes
		{"report.tar.gz", "report", false},
		{"release v1.2", "release v1", false}, // ".2" is a version, not an extension
		{"fix commit", "fixcommit", false},
		{"feat/a branch", "feat/a-branch.txt", true},
		{"fix commit", "fix commits", false},
		{"a.b c", "a", false}, // a dot with a space after it is not an extension
		{"data.verylongext", "data", false},
		{"", "", true},
	} {
		if got := Equal(c.a, c.b); got != c.same {
			t.Errorf("Equal(%q, %q) = %v, want %v (keys %q and %q)", c.a, c.b, got, c.same, Key(c.a), Key(c.b))
		}
	}
}
