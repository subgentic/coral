package board

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func namedArtifacts(names ...string) []TaskArtifact {
	out := make([]TaskArtifact, len(names))
	for i, n := range names {
		out[i] = TaskArtifact{Name: n, URI: "coral://artifacts/" + n}
	}
	return out
}

func namesOf(as []TaskArtifact) []string {
	out := make([]string, len(as))
	for i, a := range as {
		out[i] = a.Name
	}
	return out
}

// Task #25252 (QA Engineer 2's SHOULD on #25243): the loose-name rules, one case each.
func TestLooseOutputNames(t *testing.T) {
	cases := []struct {
		name     string
		required []string
		given    []string
		want     []string
	}{
		{"a unique near name is renamed", []string{"fix commit"}, []string{"fix-commit.txt"}, []string{"fix commit"}},
		{"case and underscores are the same name", []string{"Test Report"}, []string{"test_report.md"}, []string{"Test Report"}},
		{"two near names for one required name: no rename", []string{"fix commit"}, []string{"fix-commit.txt", "Fix_Commit.md"}, []string{"fix-commit.txt", "Fix_Commit.md"}},
		{"an exact match for another required name is left alone", []string{"fix commit", "notes"}, []string{"notes", "fix-commit"}, []string{"notes", "fix commit"}},
		{"an artifact exact for one required name is never taken for another", []string{"a b", "a-b"}, []string{"a-b"}, []string{"a-b"}},
		{"the exact name wins over a near one", []string{"report"}, []string{"report", "report.md"}, []string{"report", "report.md"}},
		{"an unrelated name is not matched", []string{"fix commit"}, []string{"summary"}, []string{"summary"}},
		{"no required outputs: nothing changes", nil, []string{"fix-commit.txt"}, []string{"fix-commit.txt"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			in := namedArtifacts(c.given...)
			got := looseOutputNames(c.required, in)
			assert.Equal(t, c.want, namesOf(got))
			assert.Equal(t, c.given, namesOf(in), "the input is not changed")
		})
	}
}

func TestLooseOutputNamesKeepsTheArtifactsContent(t *testing.T) {
	in := []TaskArtifact{{Name: "fix-commit.txt", URI: "coral://artifacts/abc"}}
	got := looseOutputNames([]string{"fix commit"}, in)
	require.Len(t, got, 1)
	assert.Equal(t, "fix commit", got[0].Name)
	assert.Equal(t, "coral://artifacts/abc", got[0].URI, "only the recorded name changes")
}

func TestMissingOutputError(t *testing.T) {
	// One missing output among matched ones: the old words, nothing more.
	err := missingOutputError([]string{"a", "b"}, []string{"a", "x"}, "b")
	require.Error(t, err)
	assert.Equal(t, `required output "b" is missing`, err.Error())

	// A different count than required: the old words.
	err = missingOutputError([]string{"a", "b"}, []string{"x"}, "a")
	assert.Equal(t, `required output "a" is missing`, err.Error())

	// Every required output missing and as many items as names: a by-position hint, nothing matched.
	err = missingOutputError([]string{"fix commit", "test report"}, []string{"one", "two"}, "fix commit")
	require.Error(t, err)
	assert.Contains(t, err.Error(), `required output "fix commit" is missing`)
	assert.Contains(t, err.Error(), `By position, "one" would be "fix commit", "two" would be "test report"`)

	// The same name twice counts once: two required names, one distinct given name is not a position match.
	err = missingOutputError([]string{"a", "b"}, []string{"x", "x"}, "a")
	assert.Equal(t, `required output "a" is missing`, err.Error())

	// No required outputs: the old words.
	err = missingOutputError(nil, nil, "a")
	assert.Equal(t, `required output "a" is missing`, err.Error())
}

func TestUniqueInOrder(t *testing.T) {
	assert.Equal(t, []string{"b", "a", "c"}, uniqueInOrder([]string{"b", "a", "b", "c", "a"}))
}
