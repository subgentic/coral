package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"unicode"

	"github.com/subgentic/coral/internal/artifactjson"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/hooks"
	"github.com/subgentic/coral/internal/outputname"
)

// Task outputs in one flag (task #25025, the Windows team's local-model findings, approved by the Operator 2026-12-08): a worker on a local model needed 4 to 5 tries to complete a task with a
// required output, through a JSON file whose shape, line ends and link rules it had to learn from each refusal. `task complete --output "<name>=commit:<sha>"` (or file:<path>, text:<words>),
// repeatable, builds the manifest; a completion refused for a missing or wrong output prints the exact command to run, with the task's names filled in, and task detail shows the same.

// outputFlag is the repeatable --output flag.
type outputFlag []string

func (o *outputFlag) String() string     { return strings.Join(*o, ", ") }
func (o *outputFlag) Set(v string) error { *o = append(*o, v); return nil }

// outputSpecRe splits "<name>=<kind>:<value>" at the first "=commit:", "=file:" or "=text:": a name is free text and may hold "=" or ":", a value may too.
var outputSpecRe = regexp.MustCompile(`(?s)^(.*?)=(commit|file|text):(.*)$`)

const outputKindsWords = `--output "<name>=commit:<sha or branch>" (a commit, or a branch's tip, in this folder's git repository), "<name>=file:<path>" (the file is uploaded; a coral://artifacts link is used as it is) or "<name>=text:<words>"`

// parseOutputSpec reads one --output value.
func parseOutputSpec(spec string) (name, kind, value string, err error) {
	m := outputSpecRe.FindStringSubmatch(spec)
	if m == nil {
		return "", "", "", fmt.Errorf("--output %q: give %s", clitext.Clean(spec), outputKindsWords)
	}
	name, kind, value = strings.TrimSpace(m[1]), m[2], m[3]
	if name == "" {
		return "", "", "", fmt.Errorf("--output %q: the output's name is missing before =%s:", clitext.Clean(spec), kind)
	}
	if kind != "text" {
		value = strings.TrimSpace(value)
	}
	if strings.TrimSpace(value) == "" {
		return "", "", "", fmt.Errorf("--output %q: nothing after %s:", clitext.Clean(spec), kind)
	}
	return name, kind, value, nil
}

// gitOut runs git in the current folder, through gitutil.Command so a repository's config runs nothing; a test replaces it.
var gitOut = func(args ...string) (string, error) {
	out, err := gitutil.Command(context.Background(), "", args...).Output()
	return strings.TrimSpace(string(out)), err
}

// wholeCommitRe is a whole commit id (SHA-1 or SHA-256).
var wholeCommitRe = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

// outputWarn prints a warning that does not refuse the completion; a test replaces it.
var outputWarn = func(msg string) { fmt.Fprintln(os.Stderr, msg) }

// commitOutput checks that sha names a commit in this folder's repository and returns its full id and the branch it is the tip of ("" when none). sha may also be a branch name: it is resolved
// to the branch's tip now (a branch that is only on origin is read there) and the full id is recorded, so the output names a commit and not a branch that moves (task #25243).
func commitOutput(name, sha string) (map[string]any, error) {
	full, err := gitOut("rev-parse", "--verify", "--quiet", sha+"^{commit}")
	given := ""
	if err != nil || !wholeCommitRe.MatchString(full) {
		if remote, rerr := gitOut("rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+sha+"^{commit}"); rerr == nil && wholeCommitRe.MatchString(remote) {
			full, err, given = remote, nil, sha // a branch only on the remote
		}
	}
	if err != nil || !wholeCommitRe.MatchString(full) {
		return nil, fmt.Errorf("--output %q: %q is not a commit or a branch in this folder's git repository (git rev-parse found none). Run the command from the repository that has it, or push it first", clitext.Clean(name), clitext.Clean(sha))
	}
	if tip, terr := gitOut("rev-parse", "--verify", "--quiet", "refs/heads/"+sha+"^{commit}"); terr == nil && tip == full {
		given = sha // the value is a local branch: that is the branch the commit is recorded on
	}
	row := map[string]any{"name": name, "kind": "commit", "revision": full, "content": "commit " + full}
	if given != "" {
		row["branch"] = given
		row["content"] = fmt.Sprintf("commit %s on branch %s", full, given)
	} else if branches, berr := gitOut("branch", "--points-at", full, "--format=%(refname:short)"); berr == nil {
		for _, b := range strings.Split(branches, "\n") {
			// a detached checkout lists itself first, "(HEAD detached at X)" or "(no branch)": not a branch (task #25039)
			if b = strings.TrimSpace(b); b == "" || strings.HasPrefix(b, "(") {
				continue
			}
			row["branch"] = b
			row["content"] = fmt.Sprintf("commit %s on branch %s", full, b)
			break
		}
	}
	// The repository's first commit is almost never the work: 2 of 10 runs of the Windows team's experiment named it after running git rev-parse HEAD on main. A warning, not a refusal.
	if parents, perr := gitOut("rev-list", "--parents", "-n", "1", full); perr == nil && strings.TrimSpace(parents) == full {
		outputWarn(fmt.Sprintf("warning: --output %q: commit %s is this repository's first (root) commit, which is rarely the work. If you meant your branch's tip, give the branch name (--output %s) or run git rev-parse on that branch, not on main.", clitext.Clean(name), full[:12], shellQuote(name+"=commit:<your-branch>")))
	}
	return row, nil
}

// fileOutput uploads the file as a Coral artifact linked to the task, and returns its row.
func fileOutput(taskID int64, name, path string) (map[string]any, error) {
	if m := resultLinkRe.FindStringSubmatch(path); m != nil && strings.HasPrefix(path, "coral://artifacts/") {
		return map[string]any{"name": name, "uri": "coral://artifacts/" + m[1]}, nil // a file uploaded already: its link
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, fmt.Errorf("--output %q: %q is not a file here", clitext.Clean(name), clitext.Clean(path))
	}
	sid := hooks.ResolveSessionID("")
	if sid == "" {
		return nil, fmt.Errorf("--output %q: a file is uploaded from an agent session, and there is none here (no tmux session name or CORAL_SESSION_NAME). Upload it with coral-agent artifact upload and give its link as %q", clitext.Clean(name), name+"=file:coral://artifacts/<digest>")
	}
	uri, mt, err := uploadArtifactFile(path, "?session_id="+url.QueryEscape(sid), fmt.Sprint(taskID), fmt.Sprintf("%q for output %q", path, name))
	if err != nil {
		return nil, err
	}
	row := map[string]any{"name": name, "uri": uri}
	if mt != "" {
		row["media_type"] = mt
	}
	return row, nil
}

// outputRows builds the manifest rows of the --output values, in order. A name given twice is refused.
func outputRows(taskID int64, specs []string) ([]map[string]any, error) {
	seen := map[string]bool{}
	var rows []map[string]any
	for _, spec := range specs {
		name, kind, value, err := parseOutputSpec(spec)
		if err != nil {
			return nil, err
		}
		if seen[name] {
			return nil, fmt.Errorf("--output %q is given twice: one value per output", clitext.Clean(name))
		}
		seen[name] = true
		var row map[string]any
		switch kind {
		case "commit":
			row, err = commitOutput(name, value)
		case "file":
			row, err = fileOutput(taskID, name, value)
		default:
			row = map[string]any{"name": name, "content": value}
		}
		if err != nil {
			return nil, err
		}
		rows = append(rows, row)
	}
	return rows, nil
}

// readArtifactsManifest reads an --artifacts file leniently (artifactjson): its error names the file, the artifact and the field.
func readArtifactsManifest(path string) ([]map[string]any, error) {
	data, err := artifactjson.Read(path)
	if err != nil {
		return nil, err
	}
	rows, err := artifactjson.Parse(data)
	if err != nil {
		return nil, fmt.Errorf("Invalid artifacts JSON in %s: %v", path, err)
	}
	for _, r := range rows {
		if uri, _ := r["uri"].(string); uri != "" && !strings.Contains(uri, "://") {
			if info, serr := os.Stat(uri); serr == nil && info.Mode().IsRegular() {
				name, _ := r["name"].(string)
				return nil, fmt.Errorf("Invalid artifacts JSON in %s: artifact %q has the local file %q as its uri, which no one else can open. Give it as --output %s and it is uploaded", path, name, uri, shellQuote(name+"=file:"+uri))
			}
		}
	}
	return rows, nil
}

// mergeOutputs adds the --output rows to the manifest's; a name in both is refused.
func mergeOutputs(manifest, outputs []map[string]any) ([]map[string]any, error) {
	have := map[string]bool{}
	for _, r := range manifest {
		n, _ := r["name"].(string)
		have[n] = true
	}
	for _, r := range outputs {
		n, _ := r["name"].(string)
		if have[n] {
			return nil, fmt.Errorf("output %q is in both --artifacts and --output: give it once", clitext.Clean(n))
		}
	}
	return append(manifest, outputs...), nil
}

// nameKey compares output names as a person reads them: case, '-', '_', spaces, quotes and a trailing file extension aside. Only the advice uses it, to put a value the caller gave under the name it was
// probably meant for in the command it prints; the server matches names exactly and refuses a near one (task #25332).
func nameKey(s string) string { return outputname.Key(s) }

// completeHelp is the ready-to-run completion of a task that asks for required outputs: the command with each name exactly as the task has it, the value the caller gave for it (also under
// a near name), or a placeholder: this folder's HEAD for a commit output (<sha> when there is none), text:<name> for any other (task #25482). wrong lists the given names the task does not ask for. extra is the rest of the command (--message ...).
func completeHelp(taskID int64, required []string, given map[string]string, extra string) (cmd string, wrong []string) {
	byKey := map[string]string{}
	var givenNames []string
	for n := range given {
		givenNames = append(givenNames, n)
	}
	sort.Strings(givenNames)
	used := map[string]bool{}
	for _, n := range givenNames {
		byKey[nameKey(n)] = n
	}
	values := make([]string, len(required))
	var missing []int
	for i, r := range required {
		if n, ok := byKey[nameKey(r)]; ok {
			values[i], used[n] = given[n], true
			continue
		}
		missing = append(missing, i)
	}
	for _, n := range givenNames {
		if !used[n] {
			wrong = append(wrong, n)
		}
	}
	if len(missing) == 1 && len(wrong) == 1 { // one name the task does not have and one it lacks: the caller meant that one
		values[missing[0]] = given[wrong[0]]
		missing = nil
	}
	head := "<sha>"
	if sha, err := gitOut("rev-parse", "--verify", "--quiet", "HEAD^{commit}"); err == nil && wholeCommitRe.MatchString(sha) {
		head = sha[:12]
	}
	for _, i := range missing {
		if isCommitOutput(required[i]) {
			values[i] = "commit:" + head
		} else {
			values[i] = "text:<" + required[i] + ">"
		}
	}
	parts := []string{"coral-board task complete", fmt.Sprint(taskID)}
	for i, r := range required {
		parts = append(parts, "--output", shellQuote(r+"="+values[i]))
	}
	if extra != "" {
		parts = append(parts, extra)
	}
	return strings.Join(parts, " "), wrong
}

// commitWords are the words that make an output name a commit (task #25482): "Fix commit", "head SHA", "fix branch". A branch output takes a commit too: its tip is recorded.
var commitWords = map[string]bool{"commit": true, "commits": true, "sha": true, "hash": true, "revision": true, "rev": true, "branch": true, "head": true}

// isCommitOutput says whether the ready command fills name with this folder's commit; any other output gets a text placeholder in its own name, since a commit hash there is wrong.
func isCommitOutput(name string) bool {
	for _, w := range strings.FieldsFunc(nameKey(name), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if commitWords[w] {
			return true
		}
	}
	return false
}

// shellQuote quotes s for the shell an agent on this computer pastes the ready command into: PowerShell on Windows, a POSIX shell (bash, zsh) elsewhere (task #25039, QA Engineer 2's review of
// #25025: one form for both was not safe in PowerShell, where a backslash escapes nothing).
func shellQuote(s string) string { return shellQuoteFor(runtime.GOOS, s) }

// psSingleQuotes are the characters PowerShell reads as a single quote: the ASCII one and the typographic ones (U+2018 to U+201B).
const psSingleQuotes = "'\u2018\u2019\u201a\u201b"

// shellQuoteFor quotes s as one word of goos's shell, with nothing in it expanded or run:
//   - windows (PowerShell): single quotes, each single-quote character inside doubled; $, ` and " are literal there.
//   - elsewhere (POSIX): single quotes; a single quote inside closes them, is written backslash-escaped, and opens them again. Nothing else is special inside them.
//
// A line break stays inside the quotes in both, so it is part of the word.
func shellQuoteFor(goos, s string) string {
	if goos == "windows" {
		var b strings.Builder
		b.WriteByte('\'')
		for _, r := range s {
			if strings.ContainsRune(psSingleQuotes, r) {
				b.WriteRune(r)
			}
			b.WriteRune(r)
		}
		b.WriteByte('\'')
		return b.String()
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// requiredOutputs is the task's workflow.required_outputs.
func requiredOutputs(task map[string]any) []string {
	wf, _ := task["workflow"].(map[string]any)
	list, _ := wf["required_outputs"].([]any)
	var out []string
	for _, v := range list {
		if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
			out = append(out, s)
		}
	}
	return out
}

// outputsAdvice is what a refused completion, and task detail, say about a task's required outputs: the names, exactly, and the command that completes it.
func outputsAdvice(taskID int64, required []string, given map[string]string, extra string) string {
	cmd, wrong := completeHelp(taskID, required, given, extra)
	var b strings.Builder
	fmt.Fprintf(&b, "Task #%d asks for %d required output(s) matched by name exactly:\n", taskID, len(required))
	for _, r := range required {
		fmt.Fprintf(&b, "  - %s\n", clitext.Clean(r))
	}
	for _, w := range wrong {
		fmt.Fprintf(&b, "Output %q is not a name this task asks for.\n", clitext.Clean(w))
	}
	fmt.Fprintf(&b, "Complete it with:\n  %s\n", clitext.Clean(cmd))
	b.WriteString("Each value is commit:<sha or branch> (a commit, or a branch's tip, in this folder's repository), file:<path> (the file is uploaded) or text:<words>.\n")
	b.WriteString(manifestAdvice(taskID, required, extra))
	return b.String()
}

// manifestAdvice is the same completion as a manifest file, ready to fill (#25351): one row per required output, its name exactly as the task has it. The manifest is the second way; --output is the first.
func manifestAdvice(taskID int64, required []string, extra string) string {
	type row struct {
		Name    string `json:"name"`
		Content string `json:"content"`
	}
	rows := make([]row, 0, len(required))
	for _, r := range required {
		rows = append(rows, row{r, "<text>"})
	}
	var data strings.Builder
	enc := json.NewEncoder(&data)
	enc.SetEscapeHTML(false) // <text> stays readable: it is a placeholder a person replaces
	_ = enc.Encode(rows)
	var b strings.Builder
	fmt.Fprintf(&b, "Or as a manifest (a JSON list, one row per output; the name is the output's exact name, never a file name):\n  %s\n", clitext.Clean(strings.TrimSpace(data.String())))
	b.WriteString(`A commit output is {"name":"<output name>","revision":"<full commit id>"} instead of "content".` + "\n")
	cmd := fmt.Sprintf("coral-board task complete %d --artifacts outputs.json", taskID)
	if extra != "" {
		cmd += " " + extra
	}
	fmt.Fprintf(&b, "Save it as outputs.json and run:\n  %s\n", clitext.Clean(cmd))
	return b.String()
}

// outputProblem says whether a refused completion is about its outputs, so the advice is worth printing.
func outputProblem(serverText string) bool {
	t := strings.ToLower(serverText)
	return strings.Contains(t, "required output") || strings.Contains(t, "artifact")
}
