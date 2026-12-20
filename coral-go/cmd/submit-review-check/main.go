// submit-review-check is this repo's submit-review hook (task #28367): the test rules the Operator approved in the test audit (#24938), moved out of the shipped coral-board. The Operator sets
// `tools/submit-review-check.sh` as the hook; coral-board runs it before a submit and passes the task, head, base and note as JSON on stdin. It prints what the submit still owes and exits 1, or exits 0.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/gitutil"
)

// gitIn runs git in dir, each call under a minute.
func gitIn(dir string) func(args ...string) (string, bool) {
	return func(args ...string) (string, bool) {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		out, err := gitutil.Command(ctx, dir, args...).Output()
		return string(out), err == nil
	}
}

type hookInput struct {
	TaskID   int64  `json:"task_id"`
	Head     string `json:"head"`
	Branch   string `json:"branch"`
	Base     string `json:"base"`
	Worktree string `json:"worktree"`
	Note     string `json:"note"`
	Title    string `json:"title"`
	Body     string `json:"body"`
}

func main() {
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 4<<20))
	var in hookInput
	if err != nil || json.Unmarshal(raw, &in) != nil {
		fmt.Println("submit-review-check: the hook input on stdin was not understood")
		os.Exit(1)
	}
	var problems []string
	if in.Head != "" {
		problems = append(problems, pushedHeadProblems(in.Head, in.Note, gitIn(in.Worktree))...)
	}
	more, deferred := submitTestChecks(in.Worktree, in.Head, in.Base, in.Note, func() string { return in.Title + "\n" + in.Body }, nil)
	problems = append(problems, more...)
	if deferred != "" {
		fmt.Fprintln(os.Stderr, deferred)
	}
	if len(problems) == 0 {
		return
	}
	for _, p := range problems {
		fmt.Println("- " + strings.TrimSpace(p))
	}
	os.Exit(1)
}
