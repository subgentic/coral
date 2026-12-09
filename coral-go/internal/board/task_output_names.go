package board

import (
	"fmt"
	"strings"
)

// Output names match exactly (task #25332). A completion that gives a name the task does not ask for is refused, not renamed: the error names what the task needs and the command to run, so the
// caller fixes the name instead of the server guessing it (an earlier rule, #25243, renamed near names: case, '-', '_', spaces and a file extension aside).

// missingOutputError is the refusal of a completion that lacks the required output, in one line: the old words ("required output %q is missing"), the names the caller gave that the task does not
// ask for, every name the task needs, and the command that completes it.
func missingOutputError(taskID int64, required []string, names []string, missing string) error {
	want := map[string]bool{}
	for _, r := range required {
		want[r] = true
	}
	var unknown []string
	for _, n := range uniqueInOrder(names) {
		if !want[n] {
			unknown = append(unknown, fmt.Sprintf("%q", n))
		}
	}
	lead := fmt.Sprintf("required output %q is missing", missing)
	if len(unknown) > 0 {
		lead = fmt.Sprintf("Unknown output %s: %s", strings.Join(unknown, ", "), lead)
	}
	cmd := fmt.Sprintf("coral-board task complete %d", taskID)
	for _, r := range required {
		cmd += fmt.Sprintf(" --output %s=<value>", quoteIfSpaced(r))
	}
	return fmt.Errorf("%s. This task needs: %s. Run: %s", lead, strings.Join(required, ", "), cmd)
}

// quoteIfSpaced puts a name that holds a space, quote or other shell-special character in double quotes (the NAME=<value> pair as one word).
func quoteIfSpaced(name string) string {
	if strings.ContainsAny(name, " \t\"'$`\\") {
		return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "$", `\$`, "`", "\\`").Replace(name) + `"`
	}
	return name
}

func uniqueInOrder(names []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, n := range names {
		if !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	return out
}
