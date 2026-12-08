package clihelp

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// CLI sprint item d: --blocked-by takes task numbers as people write them, and the JSON it always took.
func TestParseBlockedByTakesTheWaysPeopleWriteTaskNumbers(t *testing.T) {
	for in, want := range map[string]any{
		"2":     []int64{2},
		"2,3":   []int64{2, 3},
		"2, 3":  []int64{2, 3},
		"2 3":   []int64{2, 3},
		"#2 #3": []int64{2, 3},
		"#2,#3": []int64{2, 3},
		" #12 ": []int64{12},
		"[2,3]": []any{float64(2), float64(3)},
		`[{"task_id":2,"condition":"success","required_artifacts":["build"]}]`: []any{map[string]any{"task_id": float64(2), "condition": "success", "required_artifacts": []any{"build"}}},
	} {
		got, err := ParseBlockedBy(in)
		require.NoError(t, err, in)
		assert.Equal(t, want, got, in)
	}
	for _, in := range []string{"", "  ", "two", "2,x", "#", "0", "-3", "2;3", "[2,", `{"task_id":2}`, "2.5", "#2#3", ",", ", ,", " , "} {
		_, err := ParseBlockedBy(in)
		require.Error(t, err, in)
		assert.Contains(t, err.Error(), `"2 3"`, "%q: the error shows the forms it takes", in)
	}
}
