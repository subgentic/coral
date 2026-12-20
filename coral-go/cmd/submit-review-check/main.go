// submit-review-check is this repo's submit-review hook (task #28367): the test rules the Operator approved in the test audit (#24938), moved out of the shipped coral-board. The Operator sets
// `tools/submit-review-check.sh` as the hook; coral-board runs it before a submit and passes the task, head, base and note as JSON on stdin. It prints what the submit still owes and exits 1, or exits 0.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
)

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
	problems, deferred := submitTestChecks(in.Worktree, in.Head, in.Base, in.Note, func() string { return in.Title + "\n" + in.Body }, nil)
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
