package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25332 (the Operator, 12-09): output names match exactly. The #25252 table of near names (#25243 renamed them) is now the table of names that are refused: not one is renamed, and every refusal
// is one line that names what the task needs and the command to run.
func TestNearMissOutputNamesAreRefusedNotRenamed(t *testing.T) {
	cases := []struct {
		name     string
		required []string
		given    []string
	}{
		{"a file extension", []string{"fix commit"}, []string{"fix-commit.txt"}},
		{"case and underscores", []string{"Test Report"}, []string{"test_report.md"}},
		{"a typo", []string{"report"}, []string{"reprot"}},
		{"case alone", []string{"report"}, []string{"Report"}},
		{"a dash for a space", []string{"fix commit"}, []string{"fix-commit"}},
		{"two near names for one required name", []string{"fix commit"}, []string{"fix-commit.txt", "Fix_Commit.md"}},
		{"an unrelated name", []string{"fix commit"}, []string{"summary"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := testStore(t)
			ctx := context.Background()
			task, err := s.CreateTaskWithOpts(ctx, "team", "Build", "", "medium", "lead", &CreateTaskOpts{Workflow: TaskWorkflow{RequiredOutputs: c.required}})
			require.NoError(t, err)
			_, err = s.CompleteTaskWithArtifacts(ctx, "team", task.ID, "lead", nil, "success", namedArtifacts(c.given...))
			require.Error(t, err)
			msg := err.Error()
			assert.NotContains(t, msg, "\n", "one line")
			assert.Contains(t, msg, "Unknown output")
			assert.Contains(t, msg, `required output "`+c.required[0]+`" is missing`)
			assert.Contains(t, msg, "This task needs: "+c.required[0])
			assert.Contains(t, msg, "Run: coral-board task complete ")
			assert.Contains(t, msg, "--output ")
			got, gerr := s.GetTask(ctx, "team", task.ID)
			require.NoError(t, gerr)
			assert.NotEqual(t, "completed", got.Status, "the task is not completed under a renamed output")
		})
	}
}

func TestExactOutputNameCompletes(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	task, err := s.CreateTaskWithOpts(ctx, "team", "Build", "", "medium", "lead", &CreateTaskOpts{Workflow: TaskWorkflow{RequiredOutputs: []string{"fix commit", "notes"}}})
	require.NoError(t, err)
	done, err := s.CompleteTaskWithArtifacts(ctx, "team", task.ID, "lead", nil, "success", namedArtifacts("notes", "fix commit", "extra"))
	require.NoError(t, err)
	assert.Equal(t, "completed", done.Status)
}

func namedArtifacts(names ...string) []TaskArtifact {
	out := make([]TaskArtifact, len(names))
	for i, n := range names {
		out[i] = TaskArtifact{Name: n, URI: "coral://artifacts/" + n}
	}
	return out
}

func TestMissingOutputErrorWords(t *testing.T) {
	// The Operator's example: a name that is not one the task asks for.
	err := missingOutputError(25, []string{"report"}, []string{"reprot"}, "report")
	assert.Equal(t, `Unknown output "reprot": required output "report" is missing. This task needs: report. Run: coral-board task complete 25 --output report=<value>`, err.Error())

	// Nothing given that the task does not ask for: the old words, with the way out.
	err = missingOutputError(7, []string{"a", "b"}, []string{"a"}, "b")
	assert.Equal(t, `required output "b" is missing. This task needs: a, b. Run: coral-board task complete 7 --output a=<value> --output b=<value>`, err.Error())

	// A name with a space is one word in the command.
	err = missingOutputError(3, []string{"fix commit"}, nil, "fix commit")
	assert.Contains(t, err.Error(), `--output "fix commit"=<value>`)
}

func TestUniqueInOrder(t *testing.T) {
	assert.Equal(t, []string{"b", "a", "c"}, uniqueInOrder([]string{"b", "a", "b", "c", "a"}))
}
