package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
)

const queuesUsageText = `Usage: coral-board queues <list|show|mark|hold|release|ask|templates|create|apply|check|spend> [args]

Every queue of this computer in one shape: Resources (the computers and slots you claim, coral-board resource), Deploys (the merge queues, coral-board merges) and Spend (budgets of model tokens or
dollars per day, week or month, and where each stands). A queue is a list of items that move through stages under limits. List and show are reads. Mark records a Deploys stage observation; it does not deploy. A queue is made and changed by the Operator or an Orchestrator; any agent may check a file and post it for its Orchestrator.

  queues mark <name> <stage> --commit SHA [--ref LINK]  record a marker check as a mover
  queues hold <name> <item> --reason TEXT           a mover stops one item (a task number); the view shows "On hold" and the reason
  queues release <name> <item>                      lift the hold
  queues ask <name> <stage> --batch N               ask the Operator's OK for a batch at a stage that needs it: one yes or no in Needs you. Asking moves nothing
  queues list [--type resources|deploys|spend] [--json]   every queue: its type, its limits and how many items stand in each stage
  queues show <name> [--type resources|deploys|spend] [--json]
                                                    one queue: its definition and where each item stands (for a budget, how much of it is used). A name is unique across types except that a resource and a
                                                    deploys queue can share one: then --type says which
  queues templates [--json]                         the starting points: computer, pool, test-servers, merges, blank ...
  queues create --template <id> --name <name> [--set key=value ...] [--check] [--json]
                                                    make a queue from a template; --set changes one part first (--set limits.slots=3, --set repo=/path/to/repo,
                                                    --set members=[mac-heavy, mini]); --check says what it would make and makes nothing
  queues apply -f queue.yaml [--json]               create or change a queue from its definition file; prints what changed
  queues check -f queue.yaml [--json]               says what the file means and what would change; changes nothing. A field Coral does not know is refused by name
  queues spend <name> --amount N --unit usd|tokens --what TEXT [--wait [--timeout D]] [--json]
                                                    record one paid call you made (an image API, a search API): Coral cannot see it, so you say so. It counts in
                                                    every budget of the spend queue that covers you. Exit 3: it used a budget up; stop paid calls until it starts
                                                    again. With --wait, ask first: nothing is recorded until a budget has room for it, and the command waits for
                                                    that (the next period, or an amount the Operator adds); exit 4 when --timeout passes first. --what is plain
                                                    words, never a command line or a key
`

type queueDoc struct {
	Name        string            `json:"name"`
	Type        string            `json:"type"`
	Description string            `json:"description"`
	Teams       []string          `json:"teams"`
	Movers      []string          `json:"movers"`
	Limits      map[string]any    `json:"limits"`
	Stages      []queueStage      `json:"stages"`
	Done        map[string]string `json:"done"`
	Counts      map[string]int    `json:"counts"`
	Source      string            `json:"source"`
	Details     map[string]any    `json:"details"`
	Items       []queueItem       `json:"items"`
}

type queueStage struct {
	Key  string `json:"key"`
	Word string `json:"word"`
}

type queueItem struct {
	ID         string `json:"id"`
	Stage      string `json:"stage"`
	StageValue string `json:"stage_value"`
	Who        string `json:"who"`
	Task       int64  `json:"task"`
	Board      string `json:"board"`
	Place      int    `json:"place"`
	Since      string `json:"since"`
	Until      string `json:"until"`
	Batch      int    `json:"batch"`
	BatchIs    string `json:"batch_state"`
	Note       string `json:"note"`
	Why        string `json:"why"`
}

func cmdQueues() {
	args := os.Args[2:]
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, queuesUsageText)
		exitFn(1)
		return
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "mark":
		queuesMark(rest)
	case "hold":
		queuesHold(rest)
	case "release":
		queuesRelease(rest)
	case "ask":
		queuesAsk(rest)
	case "list", "show":
		queuesRead(sub, rest)
	case "templates":
		queuesTemplates(rest)
	case "create":
		queuesCreate(rest)
	case "apply", "check":
		queuesFile(sub, rest)
	case "spend":
		queuesSpend(rest)
	default:
		fmt.Fprintln(os.Stderr, "Unknown queues command: "+sub)
		fmt.Fprint(os.Stderr, queuesUsageText)
		exitFn(1)
	}
}

func queuesRead(sub string, rest []string) {
	var name, typ string
	asJSON := false
	for i := 0; i < len(rest); i++ {
		switch a := rest[i]; {
		case a == "--json":
			asJSON = true
		case a == "--type" && i+1 < len(rest):
			i++
			typ = strings.ToLower(rest[i])
		case strings.HasPrefix(a, "--type="):
			typ = strings.ToLower(strings.TrimPrefix(a, "--type="))
		case sub == "show" && name == "" && !strings.HasPrefix(a, "-"):
			name = a
		default:
			fmt.Fprint(os.Stderr, queuesUsageText)
			exitFn(1)
			return
		}
	}
	if typ != "" && typ != "resources" && typ != "deploys" && typ != "spend" {
		fmt.Fprintln(os.Stderr, "--type is resources, deploys or spend")
		exitFn(1)
		return
	}
	if sub == "show" && name == "" {
		fmt.Fprintln(os.Stderr, "Usage: coral-board queues show <name> [--type resources|deploys|spend] [--json]")
		exitFn(1)
		return
	}
	path := "/queues"
	if sub == "show" {
		path += "/" + url.PathEscape(name)
	}
	if typ != "" {
		path += "?type=" + typ
	}
	data, status, err := apiCallRawAt("/api", "GET", path, nil, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not read the queues", err, status, data)
		return
	}
	if asJSON {
		fmt.Println(string(data))
		return
	}
	if sub == "list" {
		var out struct {
			Queues []queueDoc `json:"queues"`
		}
		if json.Unmarshal(data, &out) != nil || len(out.Queues) == 0 {
			fmt.Println("There is no queue yet.")
			return
		}
		for _, q := range out.Queues {
			printQueueLine(q)
		}
		return
	}
	var q queueDoc
	if json.Unmarshal(data, &q) != nil {
		fmt.Fprintln(os.Stderr, "Could not read the queue: the answer was not understood")
		exitFn(1)
		return
	}
	printQueueLine(q)
	if q.Description != "" {
		fmt.Println("  " + q.Description)
	}
	fmt.Printf("  teams: %s; may move an item by hand: %s\n", listOrAll(q.Teams, "every team"), listOrAll(q.Movers, "the Operator and Orchestrators"))
	keys := make([]string, 0, len(q.Details))
	for k := range q.Details {
		if q.Type == "spend" && k == "meters" {
			continue // said one budget a line below
		}
		keys = append(keys, k)
	}
	for _, m := range spendMeters(q) {
		fmt.Println("  " + m)
	}
	sort.Strings(keys)
	for _, k := range keys {
		fmt.Printf("  %s: %v\n", k, q.Details[k])
	}
	fmt.Printf("  whole record and its commands: %s\n", q.Source)
	if len(q.Items) == 0 {
		fmt.Println("  no item is in it")
		return
	}
	for _, it := range q.Items {
		fmt.Println("  - " + queueItemLine(it, q))
	}
}

func printQueueLine(q queueDoc) {
	if q.Type == "spend" {
		n := len(spendMeters(q))
		held := ""
		if c := q.Counts["provider_limit"]; c > 0 {
			held = fmt.Sprintf(", %d waiting for a provider's limit", c)
		}
		fmt.Printf("%s (spend): %d %s, %d told%s\n", q.Name, n, plural(n, "budget", "budgets"), q.Counts["told"], held)
		return
	}
	var counts []string
	for _, s := range q.Stages {
		counts = append(counts, fmt.Sprintf("%d %s", q.Counts[s.Key], strings.ToLower(s.Word)))
	}
	var limits []string
	lk := make([]string, 0, len(q.Limits))
	for k := range q.Limits {
		lk = append(lk, k)
	}
	sort.Strings(lk)
	for _, k := range lk {
		limits = append(limits, fmt.Sprintf("%s %v", strings.ReplaceAll(k, "_", " "), q.Limits[k]))
	}
	fmt.Printf("%s (%s): %s; limits: %s\n", q.Name, q.Type, strings.Join(counts, ", "), strings.Join(limits, ", "))
}

func queueItemLine(it queueItem, q queueDoc) string {
	word := it.Stage
	for _, s := range q.Stages {
		if s.Key == it.Stage {
			word = s.Word
		}
	}
	if it.Stage == "provider_limit" {
		word = "Provider limit"
	}
	var b strings.Builder
	b.WriteString(word)
	if it.StageValue != "" {
		b.WriteString(" " + it.StageValue)
	}
	if it.Who != "" {
		b.WriteString(": " + it.Who)
	}
	if it.Task != 0 {
		fmt.Fprintf(&b, " (task #%d)", it.Task)
	}
	if it.Batch != 0 {
		fmt.Fprintf(&b, " in batch %d (%s)", it.Batch, it.BatchIs)
	}
	if it.Place != 0 {
		fmt.Fprintf(&b, ", place %d", it.Place)
	}
	switch {
	case it.Until != "" && it.Stage == "provider_limit":
		b.WriteString(", its provider's limit resets at " + it.Until + " (not a Coral budget)")
	case it.Until != "":
		b.WriteString(", lease until " + it.Until)
	}
	if it.Why != "" {
		b.WriteString(", cannot be granted now: " + it.Why)
	}
	return b.String()
}

// spendMeters is one line per budget of a spend queue: "Web app team (team web, per day): 2.9M of 3M tokens today, 96%; told", from details.meters.
func spendMeters(q queueDoc) []string {
	ms, _ := q.Details["meters"].([]any)
	out := make([]string, 0, len(ms))
	for _, raw := range ms {
		m, _ := raw.(map[string]any)
		if m == nil {
			continue
		}
		str := func(k string) string { v, _ := m[k].(string); return v }
		num := func(k string) float64 { v, _ := m[k].(float64); return v }
		unit, scope := str("unit"), "everything"
		switch sc := m["scope"].(type) {
		case map[string]any:
			team, _ := sc["team"].(string)
			if agent, _ := sc["agent"].(string); agent != "" {
				scope = agent + " of " + team
			} else {
				scope = "team " + team
			}
		}
		word := ""
		if p, ok := m["period"].(map[string]any); ok {
			word, _ = p["word"].(string)
		}
		line := fmt.Sprintf("%s (%s, per %s): %s of %s %s %s, %d%%", str("name"), scope, str("per"), spendFigure(num("used"), unit), spendFigure(num("amount"), unit), unit, word, int(num("share")))
		if str("stage") == "told" {
			line += "; the Orchestrators were told"
		} else if nx, ok := m["next"].(map[string]any); ok {
			at, _ := nx["at"].(float64)
			line += fmt.Sprintf("; next: tell the Orchestrators at %d%%", int(at))
		}
		out = append(out, line)
	}
	return out
}

func spendFigure(v float64, unit string) string {
	if unit == "usd" {
		return fmt.Sprintf("$%.2f", v)
	}
	switch {
	case v >= 1e6:
		return strings.TrimSuffix(strings.TrimSuffix(fmt.Sprintf("%.1f", v/1e6), "0"), ".") + "M"
	case v >= 1e3:
		return strings.TrimSuffix(strings.TrimSuffix(fmt.Sprintf("%.1f", v/1e3), "0"), ".") + "K"
	}
	return fmt.Sprintf("%.0f", v)
}

// spendPoll is how often a waiting paid call asks again for room.
var spendPoll = 30 * time.Second

type spendPaidAnswer struct {
	OK      bool   `json:"ok"`
	Code    string `json:"code"`
	Error   string `json:"error"`
	Budget  string `json:"budget"`
	UsedUp  bool   `json:"used_up"`
	Budgets []struct {
		Budget string  `json:"budget"`
		Used   float64 `json:"used"`
		Amount float64 `json:"amount"`
		Unit   string  `json:"unit"`
		Share  int     `json:"share"`
		Word   string  `json:"word"`
		UsedUp bool    `json:"used_up"`
	} `json:"budgets"`
}

// queuesSpend is `coral-board queues spend` (task #24846, queues spec section 4.2): a paid call recorded after it was made, or asked first with --wait.
func queuesSpend(rest []string) {
	usage := func() {
		fmt.Fprintln(os.Stderr, "Usage: coral-board queues spend <name> --amount N --unit usd|tokens --what TEXT [--wait [--timeout D]] [--json]")
		exitFn(1)
	}
	var name, unit, what string
	amount, wait, asJSON := 0.0, false, false
	var timeout time.Duration
	value := func(i *int, a, flag string) (string, bool) {
		if strings.HasPrefix(a, flag+"=") {
			return strings.TrimPrefix(a, flag+"="), true
		}
		if a == flag && *i+1 < len(rest) {
			*i++
			return rest[*i], true
		}
		return "", false
	}
	for i := 0; i < len(rest); i++ {
		a := rest[i]
		if v, ok := value(&i, a, "--amount"); ok {
			f, err := strconv.ParseFloat(strings.TrimPrefix(v, "$"), 64)
			if err != nil || !(f > 0) {
				fmt.Fprintln(os.Stderr, "--amount is what the call cost, a number above 0")
				exitFn(1)
				return
			}
			amount = f
			continue
		}
		if v, ok := value(&i, a, "--unit"); ok {
			unit = strings.ToLower(strings.TrimSpace(v))
			continue
		}
		if v, ok := value(&i, a, "--what"); ok {
			what = v
			continue
		}
		if v, ok := value(&i, a, "--timeout"); ok {
			d, err := time.ParseDuration(v)
			if err != nil || d < 0 {
				fmt.Fprintln(os.Stderr, "--timeout is a duration such as 30m")
				exitFn(1)
				return
			}
			timeout = d
			continue
		}
		switch {
		case a == "--wait":
			wait = true
		case a == "--json":
			asJSON = true
		case name == "" && !strings.HasPrefix(a, "-"):
			name = a
		default:
			usage()
			return
		}
	}
	if name == "" || amount == 0 || strings.TrimSpace(what) == "" {
		usage()
		return
	}
	if unit != "" && unit != "usd" && unit != "tokens" {
		fmt.Fprintln(os.Stderr, "--unit is usd or tokens")
		exitFn(1)
		return
	}
	if unit == "" {
		unit = "usd"
	}
	body := map[string]any{"amount": amount, "unit": unit, "what": what, "ask": wait}
	path := "/spend-queues/" + url.PathEscape(name) + "/spend"
	var until time.Time
	if timeout > 0 {
		until = time.Now().Add(timeout)
	}
	told := false
	for {
		data, status, err := apiCallRawAt("/api", "POST", path, body, 30*time.Second)
		if err == nil && status == http.StatusConflict && wait {
			var a spendPaidAnswer
			_ = json.Unmarshal(data, &a)
			if a.Code == "no_room" {
				if !told {
					fmt.Println(plainText(a.Error) + " Waiting for room; nothing is recorded until there is.")
					told = true
				}
				if !until.IsZero() && time.Now().After(until) {
					fmt.Fprintln(os.Stderr, "Gave up waiting for room in "+plainText(name)+": nothing was recorded. Do not make the call; ask again later with the same command.")
					exitFn(4)
					return
				}
				time.Sleep(spendPoll) // sleep-ok: the poll between asks for room while waiting, as resource claim --wait does
				continue
			}
		}
		if err != nil || status != http.StatusCreated {
			mergesFail("Could not record the paid call", err, status, data)
			return
		}
		if asJSON {
			fmt.Println(string(data))
		} else {
			var a spendPaidAnswer
			_ = json.Unmarshal(data, &a)
			lead := "Recorded"
			if wait {
				lead = "There is room: recorded"
			}
			parts := make([]string, 0, len(a.Budgets))
			for _, b := range a.Budgets {
				parts = append(parts, fmt.Sprintf("%s %s of %s %s (%d%%)", plainText(b.Budget), spendFigure(b.Used, b.Unit), spendFigure(b.Amount, b.Unit), plainText(b.Word), b.Share))
			}
			fmt.Printf("%s %s for %q in %s: %s.\n", lead, spendFigure(amount, unit), plainText(what), plainText(name), strings.Join(parts, "; "))
			if a.UsedUp {
				fmt.Println("A budget is used up: make no more paid calls it counts until it starts again, or ask first next time with --wait.")
			}
		}
		var a spendPaidAnswer
		if json.Unmarshal(data, &a) == nil && a.UsedUp {
			exitFn(3)
		}
		return
	}
}
