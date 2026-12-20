package main

import (
	"fmt"
	"regexp"
	"strings"
)

// shaWord is a word in a note that can be a commit id: 7 to 40 hex digits holding at least one digit (so "deadbee" is read and "defaced" is not mistaken for a word of prose by length alone).
var shaWord = regexp.MustCompile(`\b[0-9a-f]{7,40}\b`)

// pushedHeadProblems is the stale or wrong head guard (task #28314, #28367): the head named on the submit must be on origin, and a commit the note cites as tested must be part of that head's history.
// A note that cites a commit which is not an ancestor of the head was written for another checkout's head (the shared checkout, or the head before a rebase). A cited id that is no commit of this repo is ignored.
func pushedHeadProblems(head, note string, git func(args ...string) (string, bool)) []string {
	var problems []string
	full, ok := git("rev-parse", "--verify", head+"^{commit}")
	if !ok {
		return []string{fmt.Sprintf("head %s is not a commit in this worktree: submit from the worktree that holds it", short(head))}
	}
	full = strings.TrimSpace(full)
	if !onOrigin(full, git) {
		problems = append(problems, fmt.Sprintf("head %s is not pushed to origin: push the branch, then submit", short(full)))
	}
	seen := map[string]bool{}
	for _, w := range shaWord.FindAllString(note, -1) {
		if seen[w] || !strings.ContainsAny(w, "0123456789") || strings.HasPrefix(full, w) {
			continue
		}
		seen[w] = true
		cited, ok := git("rev-parse", "--verify", "--quiet", w+"^{commit}")
		if !ok {
			continue
		}
		if _, ancestor := git("merge-base", "--is-ancestor", strings.TrimSpace(cited), full); !ancestor {
			problems = append(problems, fmt.Sprintf("the note cites %s, which is not part of head %s's history: the evidence is for another head; rerun on %s or name the right commit", w, short(full), short(full)))
		}
	}
	return problems
}

// onOrigin is true when origin holds the commit: it is the tip of a branch there, or an ancestor of one origin has already (a pushed branch that moved on).
func onOrigin(full string, git func(args ...string) (string, bool)) bool {
	if out, ok := git("ls-remote", "--heads", "origin"); ok {
		for _, line := range strings.Split(out, "\n") {
			if strings.HasPrefix(line, full) {
				return true
			}
		}
	}
	out, ok := git("branch", "-r", "--contains", full)
	return ok && strings.TrimSpace(out) != ""
}
