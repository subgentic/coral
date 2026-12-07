package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/clihelp"
)

// The durable merge-batch record's commands (task #24581): the landing agent says which changes go in which batch and in what order, what was tested (head and run) and how it ended, and what was sent back.

const mergesRecordUsageText = `
The batch record (the Operator, an Orchestrator of a team the queue covers, or an agent the queue names as a mover):
  merges batch start <queue> [--run REF] [--release vX.Y.Z [--branch NAME]]  open the queue's next batch (number 1, 2, 3 ...); --release names the release it is planned for, --branch the release's branch
  merges batch edit <queue> <batch> [--release vX.Y.Z] [--branch NAME]  plan a batch for a release (--release "" clears it); the Merges view groups its changes there until a tag holds them.
                                                          --branch names the release's branch (once for the release, every batch of it reads it; "" clears it); a queue with a release_branch rule
                                                          (merges edit <queue> --release-branch "release/{version}") fills it in from --release. Coral never works a branch out itself
  merges batch add <queue> <batch> <task...> [--base SHA] put tasks in the batch, in the order they should land; --base is the commit they were submitted on
  merges batch tested <queue> <batch> --head SHA [--run REF] [--result pass|fail|testing] [--note TEXT]
                                                          record the head that was tested, the CI run and how it ended
  merges batch landed <queue> <batch>                     close a passed batch
  merges send-back <queue> <task> --reason TEXT           a task leaves the queue, with why (it shows in the Merges view with who and when)
  merges order <queue> <task...>                          put these tasks first, in this order
Whether a change has landed is read from git, never typed here. Add --json to print what the server returned.`

// mergesRecord runs batch, send-back and order.
func mergesRecord(sub string, rest []string) {
	// the words before the first flag are the arguments: <queue> [<batch>] [<task>...]
	n := 0
	for n < len(rest) && !strings.HasPrefix(rest[n], "-") {
		n++
	}
	args, flags := rest[:n], rest[n:]
	fs := flag.NewFlagSet("merges-"+sub, flag.ContinueOnError)
	run := fs.String("run", "", "the CI run id or link")
	release := fs.String("release", "", "the release a batch is planned for (v2.1.31)")
	branch := fs.String("branch", "", "the branch of the release (release/v2.1.31)")
	base := fs.String("base", "", "the commit the tasks were submitted on")
	head := fs.String("head", "", "the head that was tested")
	result := fs.String("result", "", "pass, fail or testing")
	note := fs.String("note", "", "a plain note on the run")
	reason := fs.String("reason", "", "why a task is sent back")
	asJSON := fs.Bool("json", false, "print what the server returned")
	clihelp.ParseFlags(fs, flags, func() string { return mergesUsageText + mergesRecordUsageText })
	set := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { set[f.Name] = true })
	usage := func(msg string) {
		fmt.Fprintln(os.Stderr, msg)
		exitFn(1)
	}

	num := func(s, what string) (int64, bool) {
		v, err := strconv.ParseInt(s, 10, 64)
		if err != nil || v < 1 {
			usage("Not a " + what + " number: " + s)
			return 0, false
		}
		return v, true
	}
	tasks := func(in []string) ([]int64, bool) {
		out := make([]int64, 0, len(in))
		for _, s := range in {
			v, ok := num(strings.TrimPrefix(s, "#"), "task")
			if !ok {
				return nil, false
			}
			out = append(out, v)
		}
		return out, len(out) > 0
	}

	var method, path string
	var body any
	switch sub {
	case "batch":
		if len(args) < 2 {
			usage("Usage: coral-board merges batch <start|add|tested|landed|edit> <queue> ...")
			return
		}
		verb, q := args[0], args[1]
		if _, ok := num(q, "queue"); !ok {
			return
		}
		args = args[2:]
		switch verb {
		case "start":
			b := map[string]any{"run": *run, "release": *release}
			if set["branch"] {
				b["branch"] = *branch
			}
			method, path, body = "POST", "/queues/"+q+"/batches", b
		case "add", "tested", "landed", "edit":
			if len(args) < 1 {
				usage("Usage: coral-board merges batch " + verb + " <queue> <batch> ...")
				return
			}
			if _, ok := num(args[0], "batch"); !ok {
				return
			}
			bp := "/queues/" + q + "/batches/" + args[0]
			switch verb {
			case "add":
				ts, ok := tasks(args[1:])
				if !ok {
					usage("Usage: coral-board merges batch add <queue> <batch> <task...> [--base SHA]")
					return
				}
				method, path, body = "POST", bp+"/tasks", map[string]any{"tasks": ts, "base": *base}
			case "tested":
				b := map[string]any{}
				for k, v := range map[string]string{"head": *head, "run": *run, "result": *result, "note": *note} {
					if set[k] {
						b[k] = v
					}
				}
				if len(b) == 0 {
					usage("Usage: coral-board merges batch tested <queue> <batch> --head SHA [--run REF] [--result pass|fail|testing]")
					return
				}
				method, path, body = "PATCH", bp, b
			case "landed":
				method, path, body = "PATCH", bp, map[string]any{"landed": true}
			case "edit":
				if !set["release"] && !set["branch"] {
					usage("Usage: coral-board merges batch edit <queue> <batch> [--release vX.Y.Z] [--branch NAME]")
					return
				}
				b := map[string]any{}
				if set["release"] {
					b["release"] = *release
				}
				if set["branch"] {
					b["branch"] = *branch
				}
				method, path, body = "PATCH", bp, b
			}
		default:
			usage("Unknown batch command: " + verb + " (start, add, tested, landed, edit)")
			return
		}
	case "send-back":
		if len(args) != 2 || *reason == "" {
			usage("Usage: coral-board merges send-back <queue> <task> --reason TEXT")
			return
		}
		if _, ok := num(args[0], "queue"); !ok {
			return
		}
		ts, ok := tasks(args[1:])
		if !ok {
			return
		}
		method, path, body = "POST", "/queues/"+args[0]+"/send-back", map[string]any{"task": ts[0], "reason": *reason}
	case "order":
		if len(args) < 2 {
			usage("Usage: coral-board merges order <queue> <task...>")
			return
		}
		if _, ok := num(args[0], "queue"); !ok {
			return
		}
		ts, ok := tasks(args[1:])
		if !ok {
			return
		}
		method, path, body = "POST", "/queues/"+args[0]+"/order", map[string]any{"tasks": ts}
	}
	data, status, err := mergesCall(method, path, body)
	if err != nil || status != http.StatusOK && status != http.StatusCreated {
		mergesFail("Could not record that", err, status, data)
		return
	}
	if *asJSON {
		fmt.Println(string(data))
		return
	}
	var out struct {
		Number     int     `json:"number"`
		State      string  `json:"state"`
		TestedHead string  `json:"tested_head"`
		Run        string  `json:"run"`
		TaskIDs    []int64 `json:"task_ids"`
		Reason     string  `json:"reason"`
		TaskID     int64   `json:"task_id"`
	}
	_ = json.Unmarshal(data, &out)
	switch {
	case out.Number > 0:
		fmt.Printf("Batch %d: %s", out.Number, out.State)
		if out.TestedHead != "" {
			fmt.Printf(", tested at %s", out.TestedHead)
		}
		if out.Run != "" {
			fmt.Printf(", run %s", out.Run)
		}
		fmt.Printf(", %d task(s)\n", len(out.TaskIDs))
	case out.TaskID > 0:
		fmt.Printf("Task #%d sent back: %s\n", out.TaskID, out.Reason)
	default:
		fmt.Println("Saved.")
	}
}
