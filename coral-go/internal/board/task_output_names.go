package board

import (
	"fmt"
	"strings"

	"github.com/subgentic/coral/internal/outputname"
)

// Loose output names (task #25243, the Windows team's CLI experiments: 4 of the 7 remaining failures were a name that was one in everything but its spelling, "fix-commit.txt" for "fix commit").
// A required output is matched by its exact name first. A required name no artifact has exactly is then matched to the one artifact whose name is the same by outputname.Key (case, '-', '_',
// spaces and a trailing file extension aside), and that artifact is recorded under the required name, so everything downstream (a dependency's required artifacts, the review, the task page) sees
// the name the task asked for. Nothing is guessed: a near name that two artifacts share, or an artifact another required name already claims, is left alone and the completion says what is missing.

// looseOutputNames returns artifacts with each near-matching name renamed to the required name it stands for. The input is not changed.
func looseOutputNames(required []string, artifacts []TaskArtifact) []TaskArtifact {
	if len(required) == 0 || len(artifacts) == 0 {
		return artifacts
	}
	exact := map[string]bool{}
	for _, r := range required {
		exact[r] = true
	}
	have := map[string]bool{}
	for _, a := range artifacts {
		have[a.Name] = true
	}
	rename := map[string]string{} // artifact name -> required name
	for _, r := range required {
		if have[r] {
			continue
		}
		var candidates []string
		seen := map[string]bool{}
		for _, a := range artifacts {
			if exact[a.Name] || seen[a.Name] || !outputname.Equal(a.Name, r) {
				continue
			}
			if _, taken := rename[a.Name]; taken {
				continue
			}
			seen[a.Name] = true
			candidates = append(candidates, a.Name)
		}
		if len(candidates) == 1 {
			rename[candidates[0]] = r
		}
	}
	if len(rename) == 0 {
		return artifacts
	}
	out := copyArtifacts(artifacts)
	for i := range out {
		if to, ok := rename[out[i].Name]; ok {
			out[i].Name = to
		}
	}
	return out
}

// missingOutputError is the refusal of a completion that lacks the required output, in the old words ("required output %q is missing") with the way out. When every required output is missing and the
// manifest holds exactly as many items, it says which item would stand for which name, by position: a person fixes it with one look, and nothing is matched on a guess.
func missingOutputError(required []string, names []string, missing string) error {
	base := fmt.Sprintf("required output %q is missing", missing)
	if len(required) == 0 || len(names) != len(required) {
		return fmt.Errorf("%s", base)
	}
	given := uniqueInOrder(names)
	if len(given) != len(required) {
		return fmt.Errorf("%s", base)
	}
	for _, r := range required {
		for _, n := range given {
			if n == r {
				return fmt.Errorf("%s", base) // some name matched: this is a missing one, not a wholly mismatched manifest
			}
		}
	}
	var pairs []string
	for i, r := range required {
		pairs = append(pairs, fmt.Sprintf("%q would be %q", given[i], r))
	}
	return fmt.Errorf("%s: none of the %d given outputs has a name this task asks for. By position, %s. Give each output exactly the name the task asks for (case, '-', '_', spaces and a file extension aside)", base, len(given), strings.Join(pairs, ", "))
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
