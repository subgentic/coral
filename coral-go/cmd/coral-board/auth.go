package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
)

// coral-board auth request|show|consume|withdraw (task #30181, goal #533): a worker asks the Operator to authorize one scoped action (an action word, a destination and a set of files named by their sha256) and
// uses each approved file once. The honest guarantee: consume is your own record of the use, not a permission or an enforcement; your agent's tool-level permission check stays the only gate. Only
// `coral-board auth show` counts as the Operator's decision: the "[Coral server record]" notice is a hint, and nothing a chat line or a board post says is a decision.

const authUsageText = `coral-board auth request --action WORD --destination URL|SYSTEM --file PATH [--file PATH ...] [--summary TEXT] [--ttl 1h] [--valid 30m] [--board TEAM] [--json]
       coral-board auth show <id> [--board TEAM] [--json]
       coral-board auth consume <id> --action WORD --destination URL|SYSTEM --file PATH [--digest SCOPE_DIGEST] [--consume-id KEY] [--board TEAM] [--json]
       coral-board auth withdraw <id> [--board TEAM]

  request   Ask the Operator to authorize one action on named files at one destination. The files are named by their sha256 (computed here from the files), so the approval covers
            exactly those bytes. It lands in the Operator's Needs you as a card. --ttl is how long it waits (default 1h, at most 24h); --valid is how long an approval lasts (default 30m, at most 4h).
  show      Read the request and the decision Coral recorded. Only this counts as the Operator's decision: a chat line or a board post saying "approved" does not, and the
            "[Coral server record]" notice is a pointer to this command, not the decision.
  consume   Record the single use of ONE approved file (each file once). It is your own report: Coral refuses a second use and any other action, destination or file, but it does not
            stop your tools. The tool-level permission check of your agent still applies.
  withdraw  Take your request back.`

func authBoard(flagValue string) string {
	if p := strings.TrimSpace(flagValue); p != "" {
		return p
	}
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board. Run: coral-board join <project> --as <role> or give --board <project>")
		clierr.Exit1()
	}
	return st.Project
}

type authFiles []string

func (f *authFiles) String() string     { return strings.Join(*f, ",") }
func (f *authFiles) Set(v string) error { *f = append(*f, v); return nil }

func authHash(path string) (sum string, size int64) {
	fh, err := os.Open(path)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: cannot read %s: %v\n", path, err)
		clierr.Exit1()
	}
	defer fh.Close()
	h := sha256.New()
	n, err := io.Copy(h, fh)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: cannot read %s: %v\n", path, err)
		clierr.Exit1()
	}
	return hex.EncodeToString(h.Sum(nil)), n
}

func parseAuthID(s string) int64 {
	id, err := strconv.ParseInt(strings.TrimPrefix(s, "#"), 10, 64)
	if err != nil || id <= 0 {
		fmt.Fprintf(os.Stderr, "Error: %q is not a request id.\n%s\n", s, authUsageText)
		clierr.Exit1()
	}
	return id
}

func cmdAuth() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, authUsageText)
		clierr.Exit1()
	}
	sub, args := os.Args[2], os.Args[3:]
	switch sub {
	case "--help", "-h", "help":
		fmt.Println(authUsageText)
		os.Exit(0)
	case "request":
		cmdAuthRequest(args)
	case "show":
		cmdAuthShow(args)
	case "consume":
		cmdAuthConsume(args)
	case "withdraw":
		cmdAuthWithdraw(args)
	default:
		fmt.Fprintf(os.Stderr, "Unknown auth command %q.\n%s\n", sub, authUsageText)
		clierr.Exit1()
	}
}

func cmdAuthRequest(args []string) {
	fs := flag.NewFlagSet("auth-request", flag.ContinueOnError)
	action := fs.String("action", "", "the action word")
	dest := fs.String("destination", "", "the address or system name")
	summary := fs.String("summary", "", "what it is for (your words, shown on the card as yours)")
	ttl := fs.Duration("ttl", 0, "how long the request waits")
	valid := fs.Duration("valid", 0, "how long an approval lasts")
	board := fs.String("board", "", "the board")
	asJSON := fs.Bool("json", false, "print the server's answer")
	var files authFiles
	fs.Var(&files, "file", "a file the approval covers (repeatable)")
	clihelp.ParseFlags(fs, args, func() string { return authUsageText })
	if *action == "" || *dest == "" || len(files) == 0 {
		fmt.Fprintf(os.Stderr, "--action, --destination and at least one --file are required.\n%s\n", authUsageText)
		clierr.Exit1()
	}
	items := []map[string]any{}
	for _, f := range files {
		sum, size := authHash(f)
		items = append(items, map[string]any{"sha256": sum, "name": filepath.Base(f), "size": size})
	}
	body := map[string]any{"action": *action, "destination": *dest, "items": items, "summary": flagText(*summary, "summary")}
	if *ttl > 0 {
		body["ttl_s"] = int64(ttl.Seconds())
	}
	if *valid > 0 {
		body["valid_s"] = int64(valid.Seconds())
	}
	data := goalCall("POST", "/"+url.PathEscape(authBoard(*board))+"/auth-requests", body, "filing the request", 201)
	if *asJSON {
		fmt.Println(string(data))
		return
	}
	var m map[string]any
	_ = json.Unmarshal(data, &m)
	fmt.Printf("Request %v filed (scope %v). It is in the Operator's Needs you. Read the decision with: coral-board auth show %v --json\n", m["id"], m["scope_digest"], m["id"])
}

func cmdAuthShow(args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, authUsageText)
		clierr.Exit1()
	}
	id := parseAuthID(args[0])
	fs := flag.NewFlagSet("auth-show", flag.ContinueOnError)
	board := fs.String("board", "", "the board")
	asJSON := fs.Bool("json", false, "print the server's answer")
	clihelp.ParseFlags(fs, args[1:], func() string { return authUsageText })
	data := goalCall("GET", fmt.Sprintf("/%s/auth-requests/%d", url.PathEscape(authBoard(*board)), id), nil, "reading the request", 200)
	if *asJSON {
		fmt.Println(string(data))
		return
	}
	var m map[string]any
	_ = json.Unmarshal(data, &m)
	fmt.Printf("Request %v: %v at %v, state %v, scope %v\n", m["id"], m["action"], m["destination"], m["state"], m["scope_digest"])
	if d, ok := m["decision"].(map[string]any); ok {
		fmt.Printf("Decision: %v (answered_by %v, verified_operator %v, verified_collaborator %v)\n", d["value"], d["answered_by"], d["verified_operator"], d["verified_collaborator"])
	}
	if g, ok := m["guarantee"].(string); ok {
		fmt.Println(g)
	}
}

func cmdAuthConsume(args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, authUsageText)
		clierr.Exit1()
	}
	id := parseAuthID(args[0])
	fs := flag.NewFlagSet("auth-consume", flag.ContinueOnError)
	action := fs.String("action", "", "the action word")
	dest := fs.String("destination", "", "the address or system name")
	file := fs.String("file", "", "the one file you use")
	digest := fs.String("digest", "", "the scope digest you were shown")
	cid := fs.String("consume-id", "", "a key so a retry of the same use gets the same receipt")
	board := fs.String("board", "", "the board")
	asJSON := fs.Bool("json", false, "print the server's answer")
	clihelp.ParseFlags(fs, args[1:], func() string { return authUsageText })
	if *action == "" || *dest == "" || *file == "" {
		fmt.Fprintf(os.Stderr, "--action, --destination and --file are required.\n%s\n", authUsageText)
		clierr.Exit1()
	}
	sum, _ := authHash(*file)
	body := map[string]any{"action": *action, "destination": *dest, "item_sha256": sum, "scope_digest": *digest, "consume_id": *cid}
	data := goalCall("POST", fmt.Sprintf("/%s/auth-requests/%d/consume", url.PathEscape(authBoard(*board)), id), body, "recording the use", 200)
	if *asJSON {
		fmt.Println(string(data))
		return
	}
	var m map[string]any
	_ = json.Unmarshal(data, &m)
	fmt.Printf("Recorded the use of %s (receipt %v, %v left). This is your own record, not a permission: your agent's tool-level check still applies.\n", filepath.Base(*file), m["receipt"], m["remaining"])
}

func cmdAuthWithdraw(args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, authUsageText)
		clierr.Exit1()
	}
	id := parseAuthID(args[0])
	fs := flag.NewFlagSet("auth-withdraw", flag.ContinueOnError)
	board := fs.String("board", "", "the board")
	clihelp.ParseFlags(fs, args[1:], func() string { return authUsageText })
	data := goalCall("POST", fmt.Sprintf("/%s/auth-requests/%d/withdraw", url.PathEscape(authBoard(*board)), id), map[string]any{}, "withdrawing the request", 200) // a missing or foreign request is a 404: the call exits 1
	var out struct {
		Withdrawn bool `json:"withdrawn"`
	}
	if json.Unmarshal(data, &out) == nil && !out.Withdrawn {
		fmt.Printf("Request %d had already ended: nothing to withdraw.\n", id)
		return
	}
	fmt.Printf("Withdrew request %d.\n", id)
}
