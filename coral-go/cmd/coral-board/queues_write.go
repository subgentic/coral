package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// Queues, slice 8 (task #24849): make a queue from a template or a file. The server turns the definition into the type's own calls (coral-board resource define, coral-board merges create), so
// who may and what is valid are theirs: the Operator and an Orchestrator make and change a queue; any agent may check a file and post it for its Orchestrator.

type queueTemplate struct {
	ID    string         `json:"id"`
	Type  string         `json:"type"`
	Title string         `json:"title"`
	Line  string         `json:"line"`
	Ready bool           `json:"ready"`
	Later string         `json:"later"`
	Needs []string       `json:"needs"`
	Doc   map[string]any `json:"doc"`
}

type queueApplied struct {
	Name    string   `json:"name"`
	Type    string   `json:"type"`
	Exists  bool     `json:"exists"`
	Applied bool     `json:"applied"`
	Changes []string `json:"changes"`
	Meaning string   `json:"meaning"`
	Source  string   `json:"source"`
}

var queueTypeWords = map[string]string{"resources": "Resources", "deploys": "Deploys", "spend": "Spend"}

func queuesTemplatesList() ([]queueTemplate, bool) {
	data, status, err := apiCallRawAt("/api", "GET", "/queues/templates", nil, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not read the templates", err, status, data)
		return nil, false
	}
	var out struct {
		Templates []queueTemplate `json:"templates"`
	}
	if json.Unmarshal(data, &out) != nil {
		fmt.Fprintln(os.Stderr, "Could not read the templates: the answer was not understood")
		exitFn(1)
		return nil, false
	}
	return out.Templates, true
}

func queuesTemplates(rest []string) {
	asJSON := false
	for _, a := range rest {
		if a != "--json" {
			fmt.Fprintln(os.Stderr, "Usage: coral-board queues templates [--json]")
			exitFn(1)
			return
		}
		asJSON = true
	}
	ts, ok := queuesTemplatesList()
	if !ok {
		return
	}
	if asJSON {
		b, _ := json.MarshalIndent(map[string]any{"templates": ts}, "", "  ")
		fmt.Println(string(b))
		return
	}
	last := ""
	for _, t := range ts {
		if t.Type != last {
			fmt.Println(queueTypeWords[t.Type])
			last = t.Type
		}
		line := fmt.Sprintf("  %-20s %s: %s", t.ID, t.Title, t.Line)
		if !t.Ready {
			line += " (not yet: " + t.Later + ")"
		} else if len(t.Needs) > 0 {
			line += " (needs --set " + strings.Join(t.Needs, "=…, --set ") + "=…)"
		}
		fmt.Println(line)
	}
	fmt.Println("Make one: coral-board queues create --template <id> --name <name> [--set key=value ...]")
}

// setPath puts value at a dotted path of the document: limits.slots=3, handouts.port.range=9000-9039. The value is read as YAML, so 3 is a number, [a, b] a list and the rest text.
func setPath(doc map[string]any, path, raw string) error {
	var v any
	if err := yaml.Unmarshal([]byte(raw), &v); err != nil || v == nil {
		v = raw
	}
	keys := strings.Split(path, ".")
	at := doc
	for _, k := range keys[:len(keys)-1] {
		next, ok := at[k].(map[string]any)
		if !ok {
			next = map[string]any{}
			at[k] = next
		}
		at = next
	}
	if keys[len(keys)-1] == "" {
		return errors.New("--set " + path + ": a key such as limits.slots")
	}
	at[keys[len(keys)-1]] = v
	return nil
}

func queuesCreate(rest []string) {
	var id, name string
	var sets []string
	check, asJSON := false, false
	for i := 0; i < len(rest); i++ {
		a := rest[i]
		val := func() (string, bool) {
			if i+1 < len(rest) {
				i++
				return rest[i], true
			}
			return "", false
		}
		var ok = true
		switch {
		case a == "--template":
			id, ok = val()
		case strings.HasPrefix(a, "--template="):
			id = strings.TrimPrefix(a, "--template=")
		case a == "--name":
			name, ok = val()
		case strings.HasPrefix(a, "--name="):
			name = strings.TrimPrefix(a, "--name=")
		case a == "--set":
			var s string
			s, ok = val()
			sets = append(sets, s)
		case strings.HasPrefix(a, "--set="):
			sets = append(sets, strings.TrimPrefix(a, "--set="))
		case a == "--check":
			check = true
		case a == "--json":
			asJSON = true
		default:
			ok = false
		}
		if !ok {
			fmt.Fprint(os.Stderr, queuesUsageText)
			exitFn(1)
			return
		}
	}
	if id == "" || strings.TrimSpace(name) == "" {
		fmt.Fprintln(os.Stderr, "Usage: coral-board queues create --template <id> --name <name> [--set key=value ...] [--check]\n  coral-board queues templates lists the templates")
		exitFn(1)
		return
	}
	ts, ok := queuesTemplatesList()
	if !ok {
		return
	}
	var tpl *queueTemplate
	for i := range ts {
		if ts[i].ID == id {
			tpl = &ts[i]
		}
	}
	if tpl == nil {
		fmt.Fprintln(os.Stderr, "No template "+strconvQuote(id)+": coral-board queues templates lists them")
		exitFn(1)
		return
	}
	if !tpl.Ready {
		fmt.Fprintln(os.Stderr, "The "+tpl.Title+" template cannot be made yet: "+tpl.Later)
		exitFn(1)
		return
	}
	doc := tpl.Doc
	doc["name"] = name
	for _, s := range sets {
		k, v, found := strings.Cut(s, "=")
		if !found {
			fmt.Fprintln(os.Stderr, "--set "+s+": key=value, such as --set limits.slots=3")
			exitFn(1)
			return
		}
		if err := setPath(doc, strings.TrimSpace(k), v); err != nil {
			fmt.Fprintln(os.Stderr, err)
			exitFn(1)
			return
		}
	}
	queuesPut(name, map[string]any{"queue": doc}, check, asJSON)
}

// readQueueFile reads a definition document, YAML or JSON (JSON is YAML), from a file or - for standard input.
func readQueueFile(path string) (map[string]any, string, error) {
	var raw []byte
	var err error
	if path == "-" {
		raw, err = io.ReadAll(io.LimitReader(os.Stdin, 64<<10))
	} else {
		raw, err = os.ReadFile(path)
	}
	if err != nil {
		return nil, "", fmt.Errorf("could not read %s: %w", path, err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, "", fmt.Errorf("%s is not a YAML document: %w", path, err)
	}
	inner := doc
	if q, ok := doc["queue"].(map[string]any); ok {
		inner = q
	}
	name, _ := inner["name"].(string)
	if strings.TrimSpace(name) == "" {
		return nil, "", errors.New(path + ": the queue has no name (queue: name: ...)")
	}
	return doc, name, nil
}

func queuesFile(sub string, rest []string) {
	var file string
	asJSON := false
	for i := 0; i < len(rest); i++ {
		switch a := rest[i]; {
		case (a == "-f" || a == "--file") && i+1 < len(rest):
			i++
			file = rest[i]
		case strings.HasPrefix(a, "--file="):
			file = strings.TrimPrefix(a, "--file=")
		case a == "--json":
			asJSON = true
		default:
			file = ""
			i = len(rest)
		}
	}
	if file == "" {
		fmt.Fprintf(os.Stderr, "Usage: coral-board queues %s -f queue.yaml [--json]   (- reads standard input)\n", sub)
		exitFn(1)
		return
	}
	doc, name, err := readQueueFile(file)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		exitFn(1)
		return
	}
	queuesPut(name, doc, sub == "check", asJSON)
}

func queuesPut(name string, doc map[string]any, check, asJSON bool) {
	path := "/queues/" + url.PathEscape(name)
	if check {
		path += "?check=1"
	}
	data, status, err := apiCallRawAt("/api", "PUT", path, doc, 30*time.Second)
	if err != nil || status != http.StatusOK {
		what := "Could not make the queue " + strconvQuote(name)
		if check {
			what = "The queue " + strconvQuote(name) + " would not be made"
		}
		mergesFail(what, err, status, data)
		return
	}
	if asJSON {
		fmt.Println(string(data))
		return
	}
	var a queueApplied
	if json.Unmarshal(data, &a) != nil {
		fmt.Fprintln(os.Stderr, "The answer was not understood")
		exitFn(1)
		return
	}
	fmt.Println(appliedLine(a))
	fmt.Println("  " + a.Meaning)
	if a.Applied {
		fmt.Println("  coral-board queues show " + shellWord(a.Name))
	}
}

func appliedLine(a queueApplied) string {
	what := fmt.Sprintf("%s (%s)", a.Name, a.Type)
	changes := strings.Join(a.Changes, ", ")
	switch {
	case !a.Applied && !a.Exists:
		return what + " would be created:"
	case !a.Applied && len(a.Changes) == 0:
		return what + " is already as the file says:"
	case !a.Applied:
		return what + " would change: " + changes
	case !a.Exists:
		return "Created " + what + ":"
	case len(a.Changes) == 0:
		return "No change to " + what + ":"
	}
	return "Changed " + what + ": " + changes
}

func strconvQuote(s string) string { b, _ := json.Marshal(s); return string(b) }

// shellWord quotes a name with a space for the command it is printed in.
func shellWord(s string) string {
	if strings.ContainsAny(s, " '\"$`\\") {
		return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
	}
	return s
}
