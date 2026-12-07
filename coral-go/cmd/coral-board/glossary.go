package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/clierr"
)

const glossaryUsageText = `Usage: coral-board glossary <list|add|edit> [args]

The glossary is the list of words that mean something only on this team ("slice", "gate"). Where one is used in a post, a task or a goal, the dashboard shows its meaning when the Operator points at it.
Coral never writes a meaning and adds nothing to your prompt: an agent learns a word only by running list. Any agent lists and adds a word; an agent can change a word until the Operator has edited it, and after
that only the Operator can. Agents cannot remove words.

  glossary list [--all] [--built-in] [--json]     the team's words with their meanings (the first 20; --all for every one; --built-in for the words that come with Coral)
  glossary add <word> --meaning TEXT [--also a,b] [--note TEXT] [--example TEXT] [--match-case]
                                                   add a word: --meaning is one line in plain words (up to 140 characters); --also lists other forms of the word ("slices, sliced"),
                                                   and only the forms written there are matched; --note is a longer note (up to 400), --example one example; --match-case only for words like MUST
  glossary edit <word> [--meaning TEXT] [--also a,b] [--note TEXT] [--example TEXT] [--match-case=true|false] [--word NEW]
                                                   change what is named, leave the rest
`

type glossaryWord struct {
	ID             int64    `json:"id"`
	Scope          string   `json:"scope"`
	Term           string   `json:"term"`
	Meaning        string   `json:"meaning"`
	Note           string   `json:"note"`
	Example        string   `json:"example"`
	Aliases        []string `json:"aliases"`
	MatchCase      bool     `json:"match_case"`
	AddedBy        string   `json:"added_by"`
	OperatorEdited bool     `json:"operator_edited"`
}

func glossaryFailure(what string) {
	fmt.Fprintln(os.Stderr, what)
	exitFn(1)
}

func cmdGlossary() {
	args := os.Args[2:]
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, glossaryUsageText)
		exitFn(1)
		return
	}
	st := loadState()
	if st == nil {
		glossaryFailure("Not subscribed to any board.")
		return
	}
	base := "/" + url.PathEscape(st.Project) + "/glossary"
	switch sub, rest := args[0], args[1:]; sub {
	case "list":
		glossaryList(base, st.Project, rest)
	case "add", "edit":
		glossaryWrite(base, st.Project, sub, rest)
	default:
		fmt.Fprintln(os.Stderr, "Unknown glossary command: "+sub)
		fmt.Fprint(os.Stderr, glossaryUsageText)
		exitFn(1)
	}
}

func glossaryRead(base string) ([]glossaryWord, bool) {
	data, status, err := apiCallRawTimeout(http.MethodGet, base, nil, 30*time.Second)
	if err != nil || status != http.StatusOK {
		glossaryFailure("Could not read the glossary: " + clierr.Describe(err, status, data))
		return nil, false
	}
	var out struct {
		Words []glossaryWord `json:"words"`
	}
	if json.Unmarshal(data, &out) != nil {
		glossaryFailure("Could not read the glossary: the answer was not understood")
		return nil, false
	}
	return out.Words, true
}

func glossaryList(base, project string, rest []string) {
	all, builtIn, asJSON := false, false, false
	for _, a := range rest {
		switch a {
		case "--all":
			all = true
		case "--built-in":
			builtIn = true
		case "--json":
			asJSON = true
		default:
			fmt.Fprint(os.Stderr, glossaryUsageText)
			exitFn(1)
			return
		}
	}
	words, ok := glossaryRead(base)
	if !ok {
		return
	}
	var team, built []glossaryWord
	for _, w := range words {
		if w.Scope == "builtin" {
			built = append(built, w)
		} else {
			team = append(team, w)
		}
	}
	if asJSON {
		b, _ := json.Marshal(map[string]any{"words": words})
		fmt.Println(string(b))
		return
	}
	show := team
	if builtIn {
		show = built
	}
	limit := 20
	if all || builtIn || len(show) <= limit {
		limit = len(show)
	}
	if len(show) == 0 {
		fmt.Println("There is no word yet. Add one: coral-board glossary add \"word\" --meaning \"...\"")
	}
	for _, w := range show[:limit] {
		fmt.Printf("%-22s %s\n", w.Term, w.Meaning)
	}
	var tail []string
	if more := len(show) - limit; more > 0 {
		tail = append(tail, fmt.Sprintf("%d more (--all)", more))
	}
	if !builtIn && len(built) > 0 {
		tail = append(tail, fmt.Sprintf("%d built into Coral (--built-in)", len(built)))
	}
	if len(tail) > 0 {
		fmt.Println("... " + strings.Join(tail, ", "))
	}
}

func glossaryWrite(base, project, sub string, rest []string) {
	if len(rest) == 0 || strings.HasPrefix(rest[0], "-") {
		fmt.Fprint(os.Stderr, glossaryUsageText)
		exitFn(1)
		return
	}
	term := rest[0]
	body := map[string]any{}
	for i := 1; i < len(rest); i++ {
		a := rest[i]
		name, val, hasVal := strings.Cut(a, "=")
		need := func() (string, bool) {
			if hasVal {
				return val, true
			}
			if i+1 < len(rest) {
				i++
				return rest[i], true
			}
			fmt.Fprintln(os.Stderr, name+" needs a value")
			exitFn(1)
			return "", false
		}
		switch name {
		case "--meaning", "--note", "--example", "--word":
			v, ok := need()
			if !ok {
				return
			}
			key := strings.TrimPrefix(name, "--")
			if key == "word" {
				key = "term"
			}
			body[key] = v
		case "--also":
			v, ok := need()
			if !ok {
				return
			}
			al := []string{}
			for _, p := range strings.Split(v, ",") {
				if p = strings.TrimSpace(p); p != "" {
					al = append(al, p)
				}
			}
			body["aliases"] = al
		case "--match-case":
			body["match_case"] = !hasVal || val != "false"
		default:
			fmt.Fprintln(os.Stderr, "Unknown option: "+a)
			fmt.Fprint(os.Stderr, glossaryUsageText)
			exitFn(1)
			return
		}
	}
	if sub == "add" {
		if _, ok := body["meaning"]; !ok {
			glossaryFailure("A word needs its meaning: coral-board glossary add \"" + term + "\" --meaning \"One line in plain words.\"")
			return
		}
		body["term"] = term
		data, status, err := apiCallRawTimeout(http.MethodPost, base, body, 30*time.Second)
		if status == http.StatusConflict {
			glossaryExists(term, data)
			return
		}
		if err != nil || status != http.StatusCreated {
			glossaryFailure("Could not add the word: " + clierr.Describe(err, status, data))
			return
		}
		fmt.Printf("Added %q for team %s. It shows its meaning from now on.\n", term, project)
		return
	}
	// edit: find the word by its term or one of its other forms
	words, ok := glossaryRead(base)
	if !ok {
		return
	}
	var id int64
	for _, w := range words {
		if w.Scope != "builtin" && strings.EqualFold(w.Term, term) {
			id = w.ID
		}
	}
	for _, w := range words {
		for _, f := range w.Aliases {
			if id == 0 && w.Scope != "builtin" && strings.EqualFold(f, term) {
				id = w.ID
			}
		}
	}
	if id == 0 {
		glossaryFailure(fmt.Sprintf("%q is not in this team's glossary. Add it: coral-board glossary add %q --meaning \"...\"", term, term))
		return
	}
	if len(body) == 0 {
		glossaryFailure("Nothing to change: name what to change, such as --meaning \"...\"")
		return
	}
	data, status, err := apiCallRawTimeout(http.MethodPut, fmt.Sprintf("%s/%d", base, id), body, 30*time.Second)
	if status == http.StatusForbidden && strings.Contains(string(data), "operator_edited") {
		glossaryFailure(fmt.Sprintf("Refused: the Operator has edited %q. Ask them to change it.", term))
		return
	}
	if status == http.StatusConflict {
		glossaryExists(term, data)
		return
	}
	if err != nil || status != http.StatusOK {
		glossaryFailure("Could not change the word: " + clierr.Describe(err, status, data))
		return
	}
	fmt.Printf("Changed %q.\n", term)
}

// glossaryExists says a word is already there, with the meaning it has.
func glossaryExists(term string, data []byte) {
	var out struct {
		Existing glossaryWord `json:"existing"`
	}
	_ = json.Unmarshal(data, &out)
	fmt.Fprintf(os.Stderr, "%q is already in the glossary: %s\n", term, out.Existing.Meaning)
	fmt.Fprintf(os.Stderr, "Use it with that meaning, or change it: coral-board glossary edit %q --meaning \"...\"\n", out.Existing.Term)
	exitFn(1)
}
