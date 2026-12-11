// Package artifactjson reads the artifacts manifest an agent hands to `task complete --artifacts` (and the other commands that take one) leniently (task #25025, the Windows team's
// local-model findings: a worker needed 4 to 5 tries to complete a task with a required output). A single object is a list of one, and {"artifacts": [...]} is its list (task #25057); Windows line ends and a raw line break inside a
// string are read as the text they mean; a byte-order mark is skipped; and an error names the artifact and the field that is wrong, with the field a common slip meant.
package artifactjson

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"sync"
)

var (
	stdinMu   sync.Mutex
	stdin     io.Reader = os.Stdin
	stdinRead bool
	stdinData []byte
	stdinErr  error
)

// SetStdin replaces what "-" reads and forgets what was read (tests).
func SetStdin(r io.Reader) {
	stdinMu.Lock()
	defer stdinMu.Unlock()
	stdin, stdinRead, stdinData, stdinErr = r, false, nil, nil
}

// FlagHelp is the --artifacts help: it takes a file, not the JSON.
const FlagHelp = `Path of a JSON manifest file, or - to read it from stdin (not the JSON itself); e.g. --artifacts manifest.json, where the file holds [{"name":"report","uri":"coral://artifacts/<digest>"}]`

// Read returns the manifest bytes: the file at path, or stdin for "-" (read once, so a later call sees the same bytes). A value that starts with { or [ is the JSON itself, which is
// refused with what to pass instead of a file-open error.
func Read(path string) ([]byte, error) {
	if path == "-" {
		stdinMu.Lock()
		defer stdinMu.Unlock()
		if !stdinRead {
			stdinData, stdinErr = io.ReadAll(io.LimitReader(stdin, 8<<20))
			stdinRead = true
		}
		return stdinData, stdinErr
	}
	if t := strings.TrimSpace(path); strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[") {
		return nil, errors.New("--artifacts takes a file path, or - for stdin, not the JSON itself: write the JSON to a file (manifest.json) and pass --artifacts manifest.json, or pipe it with --artifacts -")
	}
	return os.ReadFile(path)
}

// meant is a field name a manifest often has by mistake, and the field Coral reads.
var meant = map[string]string{
	"url": "uri", "link": "uri", "href": "uri", "path": "uri", "file": "uri",
	"text": "content", "value": "content", "body": "content", "contents": "content",
	"title": "name", "id": "name", "sha": "revision", "commit": "revision",
}

// stringFields are the fields the server reads as text: a number or a list there is refused with the field's name, not with a Go type error.
var stringFields = []string{"name", "uri", "content", "media_type", "revision", "digest", "kind", "question", "command", "runner", "output_digest", "started_at", "finished_at", "branch", "remote"}

// Parse reads a manifest: a JSON list of artifacts, one artifact object, or the HTTP API body shape {"artifacts": [...]}.
func Parse(data []byte) ([]map[string]any, error) {
	data = Normalize(data)
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, errors.New(`the file is empty: give a JSON list of artifacts, such as [{"name": "...", "uri": "coral://artifacts/<digest>"}]`)
	}
	var v any
	dec := json.NewDecoder(bytes.NewReader(data))
	if err := dec.Decode(&v); err != nil {
		return nil, describeSyntax(data, err)
	}
	if dec.More() {
		return nil, errors.New("more than one JSON value: put the artifacts in one list, [ {...}, {...} ]")
	}
	var list []any
	switch t := v.(type) {
	case []any:
		list = t
	case map[string]any:
		if inner, ok := t["artifacts"].([]any); ok && len(t) == 1 {
			list = inner // the HTTP API body shape, {"artifacts": [...]} (task #25057)
			break
		}
		if !namesItself(t) {
			return nil, shapesError(t)
		}
		list = []any{t} // a single object is a list of one
	default:
		return nil, fmt.Errorf("the manifest is a %s: give a JSON list of artifacts, one artifact object, or {\"artifacts\": [...]}", kindOf(v))
	}
	out := make([]map[string]any, 0, len(list))
	for i, item := range list {
		a, ok := item.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("artifact %d is a %s, not an object with a name and a uri or content", i+1, kindOf(item))
		}
		if err := check(i+1, a); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, nil
}

// namesItself says whether a top-level object reads as one artifact: it has a name, or a field a common slip meant as the name (check then names it).
func namesItself(a map[string]any) bool {
	for k := range a {
		if k == "name" || meant[strings.ToLower(k)] == "name" {
			return true
		}
	}
	return false
}

// shapesError refuses a top-level object that is neither one artifact nor the {"artifacts": [...]} wrapper, with the keys it has and the shapes that are read.
func shapesError(a map[string]any) error {
	keys := make([]string, 0, len(a))
	for k := range a {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return fmt.Errorf(`the manifest is an object with no "name" (keys %s): give a JSON list of artifacts, [{"name": "...", "uri": "coral://artifacts/<digest>"}], one artifact object, {"name": "...", "uri": "..."}, or {"artifacts": [...]} with no other key`, strings.Join(keys, ", "))
}

// check names the first wrong field of artifact n.
func check(n int, a map[string]any) error {
	name, _ := a["name"].(string)
	which := fmt.Sprintf("artifact %d", n)
	if name != "" {
		which = fmt.Sprintf("artifact %d (%q)", n, name)
	}
	keys := make([]string, 0, len(a))
	for k := range a {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if to, ok := meant[strings.ToLower(k)]; ok {
			if _, has := a[to]; !has {
				return fmt.Errorf("%s: field %q is not read; did you mean %q?", which, k, to)
			}
		}
	}
	for _, f := range stringFields {
		if v, ok := a[f]; ok && v != nil {
			if _, isText := v.(string); !isText {
				return fmt.Errorf("%s: field %q must be a string, not a %s", which, f, kindOf(v))
			}
		}
	}
	if strings.TrimSpace(name) == "" {
		return fmt.Errorf("%s: field \"name\" is missing; it is the output's name, as the task asks for it", which)
	}
	uri, _ := a["uri"].(string)
	content, _ := a["content"].(string)
	if strings.TrimSpace(uri) == "" && strings.TrimSpace(content) == "" {
		return fmt.Errorf("%s: give field \"uri\" (a coral://artifacts/<digest> link) or field \"content\" (the text itself)", which)
	}
	return nil
}

// Normalize makes a manifest written on Windows, or by hand, read as the JSON it means: a byte-order mark is dropped; a CRLF or a lone CR between values is a LF; inside a string a
// raw line break (CRLF, CR or LF) is the escape \n, a tab is \t, and any other control character is its \u escape. Valid JSON comes out unchanged except for its line ends.
func Normalize(data []byte) []byte {
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	out := make([]byte, 0, len(data))
	in, esc := false, false
	for i := 0; i < len(data); i++ {
		c := data[i]
		if !in {
			if c == '\r' {
				if i+1 < len(data) && data[i+1] == '\n' {
					continue
				}
				c = '\n'
			}
			if c == '"' {
				in = true
			}
			out = append(out, c)
			continue
		}
		switch {
		case esc:
			esc = false
			if c == '\r' || c == '\n' { // a backslash at a line end: the line break it was meant to be
				if c == '\r' && i+1 < len(data) && data[i+1] == '\n' {
					i++
				}
				out = append(out, 'n')
				continue
			}
			out = append(out, c)
		case c == '\\':
			esc = true
			out = append(out, c)
		case c == '"':
			in = false
			out = append(out, c)
		case c == '\r':
			if i+1 < len(data) && data[i+1] == '\n' {
				i++
			}
			out = append(out, '\\', 'n')
		case c == '\n':
			out = append(out, '\\', 'n')
		case c == '\t':
			out = append(out, '\\', 't')
		case c < 0x20:
			out = append(out, []byte(fmt.Sprintf(`\u%04x`, c))...)
		default:
			out = append(out, c)
		}
	}
	return out
}

// describeSyntax puts the line and column of a JSON error in its words.
func describeSyntax(data []byte, err error) error {
	var se *json.SyntaxError
	if errors.As(err, &se) {
		line, col := 1, 1
		for _, c := range data[:min(int(se.Offset), len(data))] {
			if c == '\n' {
				line, col = line+1, 1
			} else {
				col++
			}
		}
		return fmt.Errorf("not valid JSON at line %d, column %d: %v", line, col, se)
	}
	if errors.Is(err, io.ErrUnexpectedEOF) {
		return errors.New("not valid JSON: the file ends before the list or object is closed")
	}
	return fmt.Errorf("not valid JSON: %v", err)
}

func kindOf(v any) string {
	switch v.(type) {
	case string:
		return "string"
	case float64, json.Number:
		return "number"
	case bool:
		return "true/false value"
	case nil:
		return "null"
	case []any:
		return "list"
	case map[string]any:
		return "object"
	}
	return fmt.Sprintf("%T", v)
}
