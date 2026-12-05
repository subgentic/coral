package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
)

const mergesUsageText = `Usage: coral-board merges <queues|show|create|edit|batch|send-back|order> [args]

A merge queue is Coral-wide, not a team's: it watches one repository and branch and shows the approved changes of every team that works there (or of a list of
teams): has each reached the main branch, and in which release. Coral has no merge queue until the Operator asks for one. Only the Operator, or an Orchestrator
the Operator asked, lists, creates or edits one. The Merges view in the dashboard shows it.

  merges queues [--json]            list the queues (none: it says how to ask for one)
  merges show <id> [--json]         one queue: where it watches, the teams that feed it, its words
  merges create <name> [--repo DIR] [--branch B] [--teams a,b] [--movers who,who] [--description TEXT] [--column key=word] [--stage key=word]
                                    DIR is a folder in a repository a team's agents work in (default: this folder; Coral keeps the repository's root); --branch default: the repository's main branch;
                                    no --teams: every team whose agents work in that repository (an Orchestrator's queue takes its own team only); --movers: who may move an item between stages
                                    (operator, orchestrator or an agent's name; default: the Operator and Orchestrators)
  merges edit <id> [same options]   change what is named, leave the rest; a word given as key= goes back to its default; --teams "" means every team

Words: --column takes task, change or stage; --stage takes waiting, landed, released or unknown (--stage waiting=Ready). Plain text, up to 40 characters.
` + mergesRecordUsageText

func cmdMerges() {
	args := os.Args[2:]
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, mergesUsageText)
		exitFn(1)
		return
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "queues", "list":
		mergesQueues(rest)
	case "show":
		mergesShow(rest)
	case "create", "edit":
		mergesWrite(sub, rest)
	case "batch", "send-back", "order":
		mergesRecord(sub, rest)
	default:
		fmt.Fprintln(os.Stderr, "Unknown merges command: "+sub)
		fmt.Fprintln(os.Stderr, mergesUsageText)
		exitFn(1)
	}
}

type mergeQueueView struct {
	ID         int64    `json:"id"`
	Name       string   `json:"name"`
	Repo       string   `json:"repo"`
	Branch     string   `json:"branch"`
	Teams      []string `json:"teams"`
	Movers     []string `json:"movers"`
	CreatedBy  string   `json:"created_by"`
	Definition struct {
		Description string            `json:"description"`
		Columns     map[string]string `json:"columns"`
		Stages      map[string]string `json:"stages"`
	} `json:"definition"`
}

func mergesCall(method, path string, body any) ([]byte, int, error) {
	return apiCallRawAt("/api", method, "/merges"+path, body, 30*time.Second)
}

func mergesFail(what string, err error, status int, data []byte) {
	fmt.Fprintln(os.Stderr, what+": "+clierr.Describe(err, status, data))
	exitFn(1)
}

func listOrAll(l []string, all string) string {
	if len(l) == 0 {
		return all
	}
	return strings.Join(l, ", ")
}

func printMergeQueue(q mergeQueueView) {
	branch := q.Branch
	if branch == "" {
		branch = "the repository's main branch"
	}
	fmt.Printf("#%d %s: watches %s on %s\n", q.ID, q.Name, q.Repo, branch)
	fmt.Printf("  teams: %s\n", listOrAll(q.Teams, "every team whose agents work in that repository"))
	fmt.Printf("  may move an item between stages: %s\n", listOrAll(q.Movers, "the Operator and Orchestrators"))
	d := q.Definition
	fmt.Printf("  columns: task=%s change=%s stage=%s\n", d.Columns["task"], d.Columns["change"], d.Columns["stage"])
	fmt.Printf("  stages: waiting=%s landed=%s released=%s unknown=%s\n", d.Stages["waiting"], d.Stages["landed"], d.Stages["released"], d.Stages["unknown"])
	if d.Description != "" {
		fmt.Printf("  %s\n", d.Description)
	}
}

func mergesQueues(rest []string) {
	asJSON := len(rest) == 1 && rest[0] == "--json"
	if len(rest) > 0 && !asJSON {
		fmt.Fprintln(os.Stderr, mergesUsageText)
		exitFn(1)
		return
	}
	data, status, err := mergesCall("GET", "/queues", nil)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not list the merge queues", err, status, data)
		return
	}
	if asJSON {
		fmt.Println(string(data))
		return
	}
	var out struct {
		Queues []mergeQueueView `json:"queues"`
	}
	if json.Unmarshal(data, &out) != nil || len(out.Queues) == 0 {
		fmt.Println("There is no merge queue. Coral makes one only when the Operator asks for it; then the Operator or an Orchestrator creates it: coral-board merges create <name> --repo DIR")
		return
	}
	for _, q := range out.Queues {
		printMergeQueue(q)
	}
}

func mergesID(rest []string, what string) string {
	if len(rest) < 1 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board merges "+what+" <id>")
		exitFn(1)
		return ""
	}
	if n, err := strconv.ParseInt(rest[0], 10, 64); err != nil || n < 1 {
		fmt.Fprintln(os.Stderr, "Not a queue id: "+rest[0]+" (coral-board merges queues lists them)")
		exitFn(1)
		return ""
	}
	return url.PathEscape(rest[0])
}

func mergesShow(rest []string) {
	id := mergesID(rest, "show")
	if id == "" {
		return
	}
	asJSON := len(rest) == 2 && rest[1] == "--json"
	if len(rest) > 1 && !asJSON {
		fmt.Fprintln(os.Stderr, mergesUsageText)
		exitFn(1)
		return
	}
	data, status, err := mergesCall("GET", "/queues/"+id, nil)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not read merge queue "+rest[0], err, status, data)
		return
	}
	if asJSON {
		fmt.Println(string(data))
		return
	}
	var q mergeQueueView
	if json.Unmarshal(data, &q) != nil {
		mergesFail("Could not read merge queue "+rest[0], nil, status, data)
		return
	}
	printMergeQueue(q)
}

func wordsOf(what string, in listFlag) map[string]string {
	out := map[string]string{}
	for _, kv := range in {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || strings.TrimSpace(k) == "" {
			fmt.Fprintf(os.Stderr, "--%s wants key=word, not %q\n", what, kv)
			exitFn(1)
			return nil
		}
		out[strings.TrimSpace(k)] = v
	}
	return out
}

func splitNames(s string) []string {
	out := []string{}
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// mergesWrite is create (a name, then options) and edit (an id, then options).
func mergesWrite(sub string, rest []string) {
	if len(rest) < 1 || strings.HasPrefix(rest[0], "-") {
		if sub == "create" {
			fmt.Fprintln(os.Stderr, "Usage: coral-board merges create <name> [--repo DIR] [options]")
		} else {
			fmt.Fprintln(os.Stderr, "Usage: coral-board merges edit <id> [options]")
		}
		exitFn(1)
		return
	}
	first := rest[0]
	fs := flag.NewFlagSet("merges-"+sub, flag.ContinueOnError)
	repo := fs.String("repo", "", "a folder in the repository the queue watches (create: default this folder)")
	branch := fs.String("branch", "", "the branch it watches (default: the repository's main branch)")
	teams := fs.String("teams", "", "comma-separated teams that feed it (default: every team whose agents work in the repository)")
	movers := fs.String("movers", "", "comma-separated: who may move an item between stages (operator, orchestrator or an agent's name)")
	desc := fs.String("description", "", "a line saying what the queue is for")
	var cols, stages listFlag
	fs.Var(&cols, "column", "a column's word, key=word (task, change, stage)")
	fs.Var(&stages, "stage", "a stage's word, key=word (waiting, landed, released, unknown)")
	clihelp.ParseFlags(fs, rest[1:], func() string { return mergesUsageText })
	set := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { set[f.Name] = true })

	body := map[string]any{}
	if sub == "create" {
		body["name"] = first
		if !set["repo"] {
			wd, err := os.Getwd()
			if err != nil {
				fmt.Fprintln(os.Stderr, "Could not read this folder: "+err.Error()+" (give --repo DIR)")
				exitFn(1)
				return
			}
			*repo = wd
		}
	}
	if set["repo"] {
		abs, err := filepath.Abs(*repo)
		if err != nil {
			fmt.Fprintln(os.Stderr, "Not a folder: "+*repo)
			exitFn(1)
			return
		}
		body["repo"] = abs
	}
	if set["branch"] {
		body["branch"] = *branch
	}
	if set["teams"] {
		body["teams"] = splitNames(*teams)
	}
	if set["movers"] {
		body["movers"] = splitNames(*movers)
	}
	if set["description"] {
		body["description"] = *desc
	}
	if len(cols) > 0 {
		body["columns"] = wordsOf("column", cols)
	}
	if len(stages) > 0 {
		body["stages"] = wordsOf("stage", stages)
	}
	var data []byte
	var status int
	var err error
	if sub == "create" {
		data, status, err = mergesCall("POST", "/queues", body)
		if err != nil || status != http.StatusCreated {
			mergesFail("Could not create the merge queue", err, status, data)
			return
		}
	} else {
		id := mergesID(rest, "edit")
		if id == "" {
			return
		}
		if len(body) == 0 {
			fmt.Fprintln(os.Stderr, "Nothing to change: name an option (coral-board merges edit "+first+" --stage waiting=Ready)")
			exitFn(1)
			return
		}
		data, status, err = mergesCall("PATCH", "/queues/"+id, body)
		if err != nil || status != http.StatusOK {
			mergesFail("Could not edit merge queue "+first, err, status, data)
			return
		}
	}
	var q mergeQueueView
	if json.Unmarshal(data, &q) == nil && q.ID > 0 {
		if sub == "create" {
			fmt.Println("Created merge queue.")
		} else {
			fmt.Println("Saved.")
		}
		printMergeQueue(q)
	}
}
