package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
)

func cmdAskShow(args []string) {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board ask show <message-id> [--board TEAM] [--json]")
		clierr.Exit1()
		return
	}
	id, err := strconv.ParseInt(strings.TrimPrefix(args[0], "#"), 10, 64)
	if err != nil || id <= 0 {
		fmt.Fprintln(os.Stderr, "ask show needs a positive question message id")
		clierr.Exit1()
		return
	}
	fs := flag.NewFlagSet("ask-show", flag.ContinueOnError)
	project := fs.String("board", "", "Board")
	asJSON := fs.Bool("json", false, "JSON record")
	clihelp.ParseFlags(fs, args[1:], func() string { return "coral-board ask show <id> [--board TEAM] [--json]" })
	if *project == "" {
		if st := loadState(); st != nil {
			*project = st.Project
		}
	}
	if *project == "" {
		fmt.Fprintln(os.Stderr, "ask show needs --board or a joined board")
		clierr.Exit1()
		return
	}
	data, err := getBoard(fmt.Sprintf("/%s/messages/all?id=%d", url.PathEscape(*project), id))
	var rows []map[string]any
	if err == nil {
		err = json.Unmarshal(data, &rows)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
		return
	}
	if len(rows) != 1 {
		fmt.Fprintln(os.Stderr, "question not found on this board")
		clierr.Exit1()
		return
	}
	out, err := askShowRecord(*project, rows[0])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
		return
	}
	if *asJSON {
		b, _ := json.MarshalIndent(out, "", "  ")
		fmt.Println(string(b))
		return
	}
	printAskShow(out)
}
func askShowRecord(project string, m map[string]any) (map[string]any, error) {
	ask, ok := m["ask"].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("message is not a question")
	}
	out := map[string]any{"board": project, "question_id": m["id"], "question": m["content"], "asked_by": m["subscriber_id"], "answered": ask["answered"], "verified_operator": false, "provenance": "unverified", "answer": ask["answer"]}
	if d, ok := ask["operator_decision"].(map[string]any); ok {
		out["operator_decision"] = d
		for _, k := range []string{"verified_operator", "answered_by", "provenance"} {
			out[k] = d[k]
		}
	}
	return out, nil
}

// Typed content can imitate field names but never become a field: quote and cap
// it on its own line, after the server-derived record fields.
func operatorAnswerText(v any) string {
	s, _ := v.(string)
	r := []rune(s)
	if len(r) > 1000 {
		s = string(r[:1000]) + "…"
	}
	return strconv.Quote(s)
}
func printAskShow(out map[string]any) {
	fmt.Printf("Question: %v\nAsked by: %s\nverified_operator: %t\n", out["question_id"], operatorAnswerText(out["asked_by"]), out["verified_operator"] == true)
	if p, _ := out["provenance"].(string); p == "local_unauthenticated" && out["verified_operator"] == true {
		fmt.Println("Provenance: local_unauthenticated — trusted dashboard answer (local sign-in is off; does not prove a person)")
	} else {
		fmt.Printf("Provenance: %s\n", operatorAnswerText(p))
	}
	if out["verified_operator"] == true {
		fmt.Println("answered_by: operator")
	}
	fmt.Println("Stored question:")
	fmt.Println(operatorAnswerText(out["question"]))
	if d, ok := out["operator_decision"].(map[string]any); ok {
		fmt.Printf("Decision: %v\nAnswer (stored text):\n%s\n", d["id"], operatorAnswerText(d["answer"]))
	}
}
func printOperatorDecision(m map[string]any) {
	d, ok := m["operator_decision"].(map[string]any)
	if !ok || d["verified_operator"] != true {
		return
	}
	if d["kind"] == "ask" {
		fmt.Printf("  [Coral server record] Operator answered question %s, asked by %s; verify: coral-board ask show %s --json\n", operatorAnswerText(d["subject"]), operatorAnswerText(d["asked_by"]), operatorAnswerText(d["subject"]))
	} else {
		fmt.Printf("  [Coral server record] Operator artifact verdict; verify: coral-agent artifact info %s\n", operatorAnswerText("coral://artifacts/"+fmt.Sprint(d["subject"])))
	}
	fmt.Printf("  Stored answer/value:\n  %s\n", operatorAnswerText(d["answer"]))
}
