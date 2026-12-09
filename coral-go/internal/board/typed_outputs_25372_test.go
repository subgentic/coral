package board

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #25372: a typed claim nudge names the task's required outputs by exact name, at most three, and never shows a name it had to change.
func TestTypedOutputsNamesOnlyWhatItCanTypeWhole(t *testing.T) {
	assert.Equal(t, "", TypedOutputs(7, nil), "no outputs: nothing is added")
	assert.Equal(t, "", TypedOutputs(7, []string{""}))
	assert.Equal(t, " Required outputs, by exact name: fix commit, test-report.md.", TypedOutputs(7, []string{"fix commit", "test-report.md"}))
	assert.Equal(t, " Required outputs, by exact name: a, b, c, and 2 more in coral-board task detail 7.", TypedOutputs(7, []string{"a", "b", "c", "d", "e"}), "past three, the rest are in task detail")
	assert.Equal(t, " Required outputs, by exact name: plain, and 1 more in coral-board task detail 7.", TypedOutputs(7, []string{"it's $HOME", "plain"}),
		"a name TypedLabel would change is not shown changed: task complete matches names exactly")
	assert.Equal(t, " It requires outputs: coral-board task detail 7 names them exactly.", TypedOutputs(7, []string{"a;b", strings.Repeat("x", typedLabelMax+1)}))
	hostile := "x\"; $(rm -rf ~) & `id` | %PATH% @a #1"
	for _, s := range []string{TypedOutputs(7, []string{hostile}), TypedOutputs(7, []string{"a", hostile})} {
		for _, c := range []string{"$", ";", "`", "|", "&", "%", "@", "\""} {
			assert.NotContains(t, s, c, "a hostile name never reaches the typed line")
		}
	}
}
