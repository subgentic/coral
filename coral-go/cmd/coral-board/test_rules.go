package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/artifactjson"
	"github.com/subgentic/coral/internal/gitutil"
)

// Test rules at submit and close (task #24957, from the Operator-approved test audit #24938). Each rule reads what the commit changed, so a case that already exists never blocks: only a new or changed one
// does. The Operator or the orchestrator overrides with --skip-test-rules "why"; the reason is added to the note, so the reviewer sees it.

// skipFlagHelp is the override's help text.
const skipFlagHelp = "Operator override of the test rules (submit-review, complete): say why; the reason goes into the note"

// parseListedSuites is the suites affected_suites.mjs lists: the lines that start with a tests/frontend path.
func parseListedSuites(out string) []string {
	var suites []string
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "tests/frontend/") && strings.Contains(line, ".test.") {
			suites = append(suites, strings.TrimSpace(line))
		}
	}
	return suites
}

// suiteRecorded is whether the note names the suite as run: by file name or by the short name without ".test.js" or ".test.mjs".
func suiteRecorded(note, suite string) bool {
	base := suite[strings.LastIndex(suite, "/")+1:]
	short := strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(base, ".js"), ".mjs"), ".test")
	return strings.Contains(note, base) || strings.Contains(note, short)
}

var testCloudRun = regexp.MustCompile(`(?i)\btest:cloud\b`)

// cloudChecks is the node suites `npm run test:cloud` runs (tests/frontend/cloud_checks.txt, its "node <file>" lines), as tests/frontend paths. A note that records a test:cloud run covers each
// of them (task #27579, audit R3): 158 of the 189 node source readers are inside test:cloud, and naming 51 of them one by one for a CSS change was paperwork for a run the author made anyway.
func cloudChecks(top string) map[string]bool {
	data, err := os.ReadFile(filepath.Join(top, "tests", "frontend", "cloud_checks.txt"))
	if err != nil {
		return nil
	}
	set := map[string]bool{}
	for _, line := range strings.Split(string(data), "\n") {
		if f := strings.Fields(line); len(f) == 2 && f[0] == "node" {
			set["tests/frontend/"+f[1]] = true
		}
	}
	return set
}

// goTestFuncs is the Test functions a Go test file declares, read from the file at top; nil when it cannot be read.
func goTestFuncs(top, file string) []string {
	f, err := parser.ParseFile(token.NewFileSet(), filepath.Join(top, file), nil, parser.SkipObjectResolution)
	if err != nil {
		return nil
	}
	var names []string
	for _, d := range f.Decls {
		if fn, ok := d.(*ast.FuncDecl); ok && fn.Recv == nil && strings.HasPrefix(fn.Name.Name, "Test") && fn.Name.Name != "TestMain" {
			names = append(names, fn.Name.Name)
		}
	}
	return names
}

// goReaderRun is the command that runs only a Go source reader's own tests (task #27579, audit R1): a whole `go test` of internal/server/routes takes 47 minutes, its reader settings_registry_test.go two tests
// and no server, so a one-line CSS change owed the 47 minutes. "" when the file has no Test function to name.
func goReaderRun(top, file string) string {
	names := goTestFuncs(top, file)
	if len(names) == 0 || !strings.HasPrefix(file, "coral-go/") {
		return ""
	}
	return fmt.Sprintf("cd coral-go && go test -count=1 -run '^(%s)$' ./%s", strings.Join(names, "|"), strings.TrimPrefix(filepath.ToSlash(filepath.Dir(file)), "coral-go/"))
}

var goTestLine = regexp.MustCompile(`\bgo test\b`)
var goRunFlag = regexp.MustCompile(`(^|\s)-{1,2}run[= ]`)

// goPackageRecorded is whether the note records a `go test` of the Go reader's own package (task #27671): one line that says go test and names the package (./pkg/x, pkg/x, the module path,
// or a tree that holds it: ./pkg/..., ./...). A line with -run covers the reader only when it names every Test function of the reader's file, so a run of other tests does not count.
// A static CSS change on #27636 owed 25 Go readers in six packages by name; the six package runs are the same runs.
func goPackageRecorded(top, note, file string) bool {
	if !strings.HasPrefix(file, "coral-go/") || !strings.HasSuffix(file, "_test.go") {
		return false
	}
	dir := path.Dir(strings.TrimPrefix(file, "coral-go/"))
	for _, line := range strings.Split(note, "\n") {
		if !goTestLine.MatchString(line) {
			continue
		}
		covers := false
		for _, f := range strings.Fields(line) {
			f = strings.Trim(f, "`'\",;:()")
			whole := f == "./..." || f == "github.com/subgentic/coral/..." || f == "coral-go/..." // a bare "..." in prose is not a package
			f = strings.TrimPrefix(f, "github.com/subgentic/coral/")
			f = strings.TrimPrefix(f, "./")
			f = strings.TrimPrefix(f, "coral-go/")
			if f == dir || whole {
				covers = true
			} else if tree, ok := strings.CutSuffix(f, "/..."); ok && tree != "" && (dir == tree || strings.HasPrefix(dir, tree+"/")) {
				covers = true
			}
		}
		if !covers {
			continue
		}
		if !goRunFlag.MatchString(line) {
			return true
		}
		funcs := goTestFuncs(top, file)
		all := len(funcs) > 0
		for _, fn := range funcs {
			all = all && regexp.MustCompile(`\b`+regexp.QuoteMeta(fn)+`\b`).MatchString(line)
		}
		if all {
			return true
		}
	}
	return false
}

var stressRun = regexp.MustCompile(`(?i)--stress[ =]+(\d+)`)
var stressFlag = regexp.MustCompile(`(?i)--stress\b`)
var stressRuns = regexp.MustCompile(`(?i)--runs[ =]+(\d+)`)

// hasStressRun is whether the note records a stress run of 10 or more. Both spellings count: the runner's own `--stress --runs 10` (run_cdp_suites.mjs takes the count from --runs) and the short `--stress 10`.
func hasStressRun(note string) bool {
	for _, m := range stressRun.FindAllStringSubmatch(note, -1) {
		if n, _ := strconv.Atoi(m[1]); n >= 10 {
			return true
		}
	}
	if stressFlag.MatchString(note) {
		for _, m := range stressRuns.FindAllStringSubmatch(note, -1) {
			if n, _ := strconv.Atoi(m[1]); n >= 10 {
				return true
			}
		}
	}
	return false
}

// changedBrowserSuites picks the new or changed *_browser.test.js files from `git diff --name-only` output.
func changedBrowserSuites(names string) []string {
	var out []string
	for _, n := range strings.Fields(names) {
		if strings.HasPrefix(n, "tests/frontend/") && strings.HasSuffix(n, "_browser.test.js") {
			out = append(out, n)
		}
	}
	return out
}

var (
	timeoutNumber = regexp.MustCompile(`(?i)\b(\w*timeout\w*|\w*wait\w*)\b[^\n]*?(\d{3,})`)
	retryWord     = regexp.MustCompile(`(?i)\b(retries|retry\w*|attempts)\b`)
)

// codeOnly is a diff line without its string literals ('...', "...", `...`; one left open runs to the end of the line): a date, a selector or a label inside quotes is not a timeout or a retry (task #25851).
func codeOnly(line string) string {
	var b strings.Builder
	var quote rune
	escaped := false
	for _, r := range line {
		switch {
		case quote == 0 && (r == '\'' || r == '"' || r == '`'):
			quote = r
			b.WriteRune(r)
		case quote == 0:
			b.WriteRune(r)
		case escaped:
			escaped = false
		case r == '\\':
			escaped = true
		case r == quote:
			quote = 0
			b.WriteRune(r)
		}
	}
	return b.String()
}

// raisesTimeoutOrRetry is whether a `git diff -U0` text raises a timeout or adds a retry. It compares per file and per call (task #25851): a changed line raises a timeout when the same
// call or name (waitFor, timeout, ...) in the same file had a smaller number on a removed line, so a new file has no old timeout to raise; numbers inside string literals (a date) are not read.
// A retry is added when an added line says retry, retries or attempts and no removed line of that file did.
func raisesTimeoutOrRetry(diff string) bool {
	type key struct{ file, name string }
	oldMax := map[key]int{}
	oldRetry := map[string]bool{}
	type added struct{ file, code string }
	var plus []added
	file := ""
	for _, line := range strings.Split(diff, "\n") {
		if strings.HasPrefix(line, "diff --git ") {
			file = ""
			continue
		}
		if strings.HasPrefix(line, "--- ") {
			continue
		}
		if strings.HasPrefix(line, "+++ ") {
			file = strings.TrimPrefix(strings.TrimPrefix(line, "+++ "), "b/")
			continue
		}
		if len(line) == 0 {
			continue
		}
		code := codeOnly(line[1:])
		switch line[0] {
		case '-':
			if m := timeoutNumber.FindStringSubmatch(code); m != nil {
				n, _ := strconv.Atoi(m[2])
				k := key{file, strings.ToLower(m[1])}
				if n > oldMax[k] {
					oldMax[k] = n
				}
			}
			oldRetry[file] = oldRetry[file] || retryWord.MatchString(code)
		case '+':
			plus = append(plus, added{file, code})
		}
	}
	for _, a := range plus {
		if m := timeoutNumber.FindStringSubmatch(a.code); m != nil {
			n, _ := strconv.Atoi(m[2])
			if old, ok := oldMax[key{a.file, strings.ToLower(m[1])}]; ok && n > old {
				return true
			}
		}
		if retryWord.MatchString(a.code) && !oldRetry[a.file] {
			return true
		}
	}
	return false
}

var flakeWord = regexp.MustCompile(`(?i)\bfla(ke|kes|ky|kiness)\b`)

// saysFlake is whether the task text names a flake.
func saysFlake(text string) bool { return flakeWord.MatchString(text) }

var causeStated = regexp.MustCompile(`(?i)\bcause\s*[:=-]\s*[^\n]{12,}`)

// closeFlakeProblems is what a flake task with a code change still owes at close: a stated cause and the first failure's output attached. artifactNames are the names in the --artifacts manifest.
func closeFlakeProblems(title, body, message string, artifactNames []string) []string {
	if !saysFlake(title + "\n" + body) {
		return nil
	}
	var p []string
	if !causeStated.MatchString(message) {
		p = append(p, `state the cause in the note: "Cause: <what made it fail>" (at least a short sentence)`)
	}
	got := false
	for _, n := range artifactNames {
		l := strings.ToLower(n)
		if strings.Contains(l, "fail") && (strings.Contains(l, "first") || strings.Contains(l, "output")) {
			got = true
		}
	}
	if !got {
		p = append(p, `attach the first failure's output: an artifact named "first failure output" in --artifacts`)
	}
	return p
}

// slowReaderPackageSeconds is how long a full `go test` of a package takes, for the Go packages that hold source-reader tests (source_readers.json), measured on this team's machines (task #27278): internal/server
// 210 s, pkg/tunnel 210 s, internal/server/routes 47 min. A package missing here is quick, and its readers stay the author's.
var slowReaderPackageSeconds = map[string]int{
	"coral-go/internal/server":        210,
	"coral-go/pkg/tunnel":             210,
	"coral-go/internal/server/routes": 2800,
}

// slowReaderThreshold is the time over which a package's source-reader tests are left to the release's final gather run, when the head is stacked on a gather branch.
const slowReaderThreshold = 180 * time.Second

// slowReader is whether a source-reader test (a repo-relative path of a Go test file) belongs to a package that takes longer than slowReaderThreshold.
func slowReader(test string) bool {
	if !strings.HasPrefix(test, "coral-go/") || !strings.HasSuffix(test, ".go") {
		return false
	}
	secs, ok := slowReaderPackageSeconds[filepath.ToSlash(filepath.Dir(test))]
	return ok && time.Duration(secs)*time.Second > slowReaderThreshold
}

// stackedOnGather is whether base is on a gather branch (origin/drp-*) and not on main: the head is built on approved work that has not landed, so the release's final gather run covers the whole batch (task #27278).
// It returns the name of the gather branch. A head built on main, release or devops is never stacked.
func stackedOnGather(git func(args ...string) (string, bool), base string) string {
	out, ok := git("for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/drp-*")
	if !ok {
		return ""
	}
	for _, ref := range strings.Fields(out) {
		if _, onMain := git("merge-base", "--is-ancestor", base, "origin/main"); onMain {
			return ""
		}
		if _, ok := git("merge-base", "--is-ancestor", base, ref); ok {
			return ref
		}
	}
	return ""
}

// submitTestProblems is submitTestChecks without the deferred list.
func submitTestProblems(dir, head, baseFlag, note string, taskText func() string, artifactNames []string) []string {
	p, _ := submitTestChecks(dir, head, baseFlag, note, taskText, artifactNames)
	return p
}

// submitTestChecks is what a submit still owes, and the checks it does not owe yet because they run in the release's final gather run (task #27278): the Go source-reader tests of a slow package, for a head stacked on a
// gather branch. The browser suites, the stress run and the other source readers stay owed. The deferred checks come back as one line to put on the task, naming the run; "" when none.
// What it owes: the listed affected suites recorded, a stress run of 10 or more (--stress --runs 10) for a new or changed browser suite, and a flake task for a raised timeout or added retry.
// dir is the folder the git and node commands run in; taskText reads the task's title and body, and is only called when a raised timeout needs it.
func submitTestChecks(dir, head, baseFlag, note string, taskText func() string, artifactNames []string) ([]string, string) {
	if head == "" {
		return nil, ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	git := func(args ...string) (string, bool) {
		out, err := gitutil.Command(ctx, dir, args...).Output()
		return string(out), err == nil
	}
	top, ok := git("rev-parse", "--show-toplevel")
	if !ok {
		return nil, ""
	}
	top = strings.TrimSpace(top)
	var base string
	if baseFlag != "" {
		// resolved first, and the branch scan skipped: origin holds thousands of ci/* branches, and the scan used the whole 60 s of the context, so every git after it failed (task #25587)
		b, problem := explicitBase(git, head, baseFlag)
		if problem != "" {
			return []string{problem}, ""
		}
		base = b
		fmt.Fprintf(os.Stderr, "test rules: comparing with %s (your --base %s)\n", short(base), baseFlag)
	} else {
		var ref string
		base, ref = nearestBaseRef(git, head)
		if base != "" {
			fmt.Fprintf(os.Stderr, "test rules: comparing with %s (the fork point from %s)\n", short(base), ref)
		}
	}
	if base == "" {
		return nil, "" // no base to compare with: nothing to read
	}
	var problems []string
	var line string
	if _, err := os.Stat(top + "/tests/frontend/affected_suites.mjs"); err == nil {
		if node := node(); node != "" {
			cmd := exec.CommandContext(ctx, node, top+"/tests/frontend/affected_suites.mjs", base, head)
			cmd.Dir = top
			if out, err := cmd.Output(); err == nil {
				var missing []string
				for _, s := range parseListedSuites(string(out)) {
					if !suiteRecorded(note, s) {
						missing = append(missing, s)
					}
				}
				if len(missing) > 0 {
					problems = append(problems, "run these suites on the commit and name each in the note with its result: "+strings.Join(missing, ", "))
				}
			}
		}
	}
	if names, ok := git("diff", "--name-only", base, head); ok {
		if bs := changedBrowserSuites(names); len(bs) > 0 && !hasStressRun(note) {
			problems = append(problems, "a new or changed browser suite ("+strings.Join(bs, ", ")+") needs a stress run: run it with --stress --runs 10 (node run_cdp_suites.mjs --only <suite> --stress --runs 10) and put that line in the note")
		}
	}
	if diff, ok := git("diff", "-U0", "--no-color", base, head, "--", "tests", ":(glob)**/*_test.go"); ok && raisesTimeoutOrRetry(diff) {
		text := taskText()
		if !saysFlake(text) {
			problems = append(problems, "the commit raises a timeout or adds a retry in a test, but the task does not say flake: file a flake task that names the cause, or drop the change")
		} else {
			for _, p := range closeFlakeProblems(text, "", note, artifactNames) {
				problems = append(problems, "the commit raises a timeout or adds a retry: "+p)
			}
		}
	}
	if names, ok := git("diff", "--name-only", base, head); ok {
		if p := testguardProblem(top, head, strings.Fields(names), git); p != "" {
			problems = append(problems, p)
		}
	}
	if names, ok := git("diff", "--name-only", base, head); ok {
		changed := strings.Fields(names)
		gather := stackedOnGather(git, base) // "" for a head on main, release or devops: nothing is widened for it
		inCloud := cloudChecks(top)
		ranCloud := testCloudRun.MatchString(note)
		var deferred []string
		for _, t := range sourceReaderTests(top, node(), changed) {
			if suiteRecorded(note, t) || (ranCloud && inCloud[t]) || goPackageRecorded(top, note, t) {
				continue
			}
			if gather != "" && slowReader(t) {
				deferred = append(deferred, t)
				continue
			}
			msg := "a test that reads the page source you changed (source_readers.json) is not named in the note: " + t
			if run := goReaderRun(top, t); run != "" {
				msg += " (a go test of its package in the note covers it; or run just its tests: " + run + ")"
			} else if inCloud[t] {
				msg += " (it is in test:cloud: a note that records your test:cloud run covers it)"
			}
			problems = append(problems, msg)
		}
		if len(deferred) > 0 {
			line = deferredLine(gather, deferred)
			fmt.Fprintln(os.Stderr, "test rules: "+line)
		}
	}
	return problems, line
}

// deferredLine is the line a submit puts on the task for the checks it left to the release's final gather run, so DevOps Release Prep sees what the run must cover. The packages are named once, the tests not listed one by
// one (a list of suites went past the message limit on task #25329).
func deferredLine(gather string, tests []string) string {
	pkgs := map[string]int{}
	for _, t := range tests {
		pkgs[filepath.ToSlash(filepath.Dir(t))]++
	}
	var names []string
	for p, n := range pkgs {
		names = append(names, fmt.Sprintf("%s (%d source-reader test files)", strings.TrimPrefix(p, "coral-go/"), n))
	}
	sort.Strings(names)
	return "Source-reader tests deferred to the final gather run of " + strings.TrimPrefix(gather, "origin/") + " (slow packages, not run by the author): " + strings.Join(names, ", ") + ". Release Prep: the run must include these packages."
}

// guardResult is what a run of the test guards came to: they passed, they failed (the change is at fault), or they could not run (the machine is: no go on PATH, a timeout).
type guardResult int

const (
	guardPassed guardResult = iota
	guardFailed
	guardCouldNotRun
)

// guardTimeout bounds one run of the test guards (about 20 s on a quiet machine).
const guardTimeout = 5 * time.Minute

// runTestguard runs the repository's test guards (go test ./internal/testguard) in the coral-go module at top. The output is the last lines of what the guards said when they failed, or the reason they could not run.
// A variable so a test can stand in for the real run.
var runTestguard = func(top string) (string, guardResult) { return runTestguardWith("go", guardTimeout, top) }

// runTestguardWith is runTestguard with the go binary and the time limit named, so a test can show the two cases that are not the change's fault.
func runTestguardWith(goBin string, limit time.Duration, top string) (string, guardResult) {
	bin, err := exec.LookPath(goBin)
	if err != nil {
		return "go was not found on PATH (" + err.Error() + ")", guardCouldNotRun
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "test", "-count=1", "./internal/testguard")
	cmd.Dir = filepath.Join(top, "coral-go")
	out, err := cmd.CombinedOutput()
	if err == nil {
		return "", guardPassed
	}
	if ctx.Err() != nil {
		return "it did not finish within " + limit.String(), guardCouldNotRun
	}
	var exit *exec.ExitError
	if !errors.As(err, &exit) {
		return "go could not be started: " + err.Error(), guardCouldNotRun
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) > 12 {
		lines = lines[len(lines)-12:]
	}
	return strings.Join(lines, "\n"), guardFailed
}

// testguardProblem is what the Go test guards (internal/testguard: no new sleep poll, elapsed-time assert or retry loop in a Go test, and the others) say about a change to a Go test (task #25591):
// they used to run only at the release fail-fast, and v2.1.38 lost an hour to a test that passed review and failed there. It runs when the diff changes a coral-go *_test.go or the guard itself, and
// the folder is the commit being submitted (the guards read the files on disk); "" when it passes or does not apply.
func testguardProblem(top, head string, changed []string, git func(args ...string) (string, bool)) string {
	touches := false
	for _, n := range changed {
		if strings.HasPrefix(n, "coral-go/") && (strings.HasSuffix(n, "_test.go") || strings.HasPrefix(n, "coral-go/internal/testguard/")) {
			touches = true
			break
		}
	}
	if !touches {
		return ""
	}
	if _, err := os.Stat(filepath.Join(top, "coral-go", "internal", "testguard")); err != nil {
		return ""
	}
	if cur, ok := git("rev-parse", "HEAD"); !ok || strings.TrimSpace(cur) != head {
		return "" // the files on disk are not the commit: the guards would judge something else
	}
	out, res := runTestguard(top)
	switch res {
	case guardFailed:
		return "go test ./internal/testguard refuses this change (fix the test; do not add to the baseline):\n" + out
	case guardCouldNotRun:
		return "could not run the test guards: " + out + ". This is the machine, not the change: do not edit a test for it. Fix it (put go on PATH, or run from a quieter machine) and submit again; the Operator or orchestrator can override with --skip-test-rules."
	}
	return ""
}

// short is a commit name as the first 10 characters.
func short(sha string) string {
	if len(sha) > 10 {
		return sha[:10]
	}
	return sha
}

// baseRefs are the branches a commit can be based on: main, and the release and trial branches a candidate is cut from.
const baseRefs = "refs/remotes/origin/release refs/remotes/origin/devops refs/remotes/origin/drp-*" // drp-* is the open merge batch's gather branch (drp-2149-gather): a change stacked on the unreleased approved work is compared with it, not with main (task #26984)

// nearestBase is the merge-base of head with the branch it is closest to (task #25343): a commit on a release or trial branch is compared with that branch's fork point, not with
// main's, which is older and put every commit between them into the diff (hundreds of suites for a two-file change). "" when none of the branches shares history with head.
func nearestBase(git func(args ...string) (string, bool), head string) string {
	sha, _ := nearestBaseRef(git, head)
	return sha
}

// nearestBaseRef is nearestBase and the name of the branch it came from, so the submit can say which base it used (task #26984). On a tie main wins: it is listed first.
func nearestBaseRef(git func(args ...string) (string, bool), head string) (string, string) {
	refs := []string{"origin/main", "main"}
	if out, ok := git(append([]string{"for-each-ref", "--format=%(refname:short)"}, strings.Fields(baseRefs)...)...); ok {
		refs = append(refs, strings.Fields(out)...)
	}
	best, bestRef, bestN := "", "", -1
	for _, ref := range refs {
		out, ok := git("merge-base", ref, head)
		if !ok {
			continue
		}
		mb := strings.TrimSpace(out)
		cnt, ok := git("rev-list", "--count", mb+".."+head)
		if !ok {
			continue
		}
		n, err := strconv.Atoi(strings.TrimSpace(cnt))
		if err != nil {
			continue
		}
		if bestN < 0 || n < bestN {
			best, bestRef, bestN = mb, ref, n
		}
	}
	return best, bestRef
}

// explicitBase resolves --base (task #25584): the commit the submit is built on, so a one-file fix on top of a trial chain is compared with that chain and not with main's 258 files.
// It must be an ancestor of head, else a "base" could hide the changes under it.
func explicitBase(git func(args ...string) (string, bool), head, base string) (string, string) {
	if strings.HasPrefix(base, "-") {
		return "", "--base " + base + " is not a commit: a name that starts with - is refused"
	}
	out, ok := git("rev-parse", "--verify", "--quiet", base+"^{commit}")
	if !ok {
		return "", "--base " + base + " is not a commit here"
	}
	sha := strings.TrimSpace(out)
	if _, ok := git("merge-base", "--is-ancestor", sha, head); !ok {
		return "", "--base " + base + " is not an ancestor of the commit you submit: name the commit your change is built on"
	}
	return sha, ""
}

// skipLine is the one line a skipped rule adds to the note: the reason and how many problems it overrode, never the list (a list of suites went past the 64 KiB message limit on task #25329).
func skipLine(skip string, problems []string) string {
	reason := strings.TrimSpace(skip)
	if len(reason) > 300 {
		reason = reason[:300] + "..."
	}
	return fmt.Sprintf("Test rules skipped (%s): %d unmet.", reason, len(problems))
}

// refuseTestProblems prints the problems and exits 1; with a skip reason it lets the call go on and returns the line to add to the note.
func refuseTestProblems(what string, problems []string, skip string) string {
	if len(problems) == 0 {
		return ""
	}
	if strings.TrimSpace(skip) != "" {
		return skipLine(skip, problems)
	}
	fmt.Fprintf(os.Stderr, "%s refused by the test rules:\n", what)
	for _, p := range problems {
		fmt.Fprintln(os.Stderr, "  - "+p)
	}
	fmt.Fprintln(os.Stderr, `fix it, or override with --skip-test-rules "why" (the Operator's call)`)
	os.Exit(1)
	return ""
}

// taskTextOf fetches the task's title, body and whether a head was submitted.
func taskTextOf(project string, id int64) (title, body string, submitted bool) {
	data, status, err := apiCallRaw("GET", fmt.Sprintf("/%s/tasks/%d", url.PathEscape(project), id), nil)
	if err != nil || status != 200 {
		return
	}
	var t struct {
		Title    string  `json:"title"`
		Body     *string `json:"body"`
		Workflow struct {
			SubmittedHead string `json:"submitted_head"`
		} `json:"workflow"`
	}
	if json.Unmarshal(data, &t) != nil {
		return
	}
	if t.Body != nil {
		body = *t.Body
	}
	return t.Title, body, t.Workflow.SubmittedHead != ""
}

// manifestNames is the artifact names in a --artifacts manifest file; none when there is no file or it does not parse (the call itself reports that).
func manifestNames(path string) []string {
	if path == "" {
		return nil
	}
	data, err := artifactjson.Read(path)
	if err != nil {
		return nil
	}
	var list []struct {
		Name string `json:"name"`
	}
	if json.Unmarshal(data, &list) != nil {
		return nil
	}
	var names []string
	for _, a := range list {
		names = append(names, a.Name)
	}
	return names
}

// node is the node binary, "" when there is none.
func node() string {
	p, err := exec.LookPath("node")
	if err != nil {
		return ""
	}
	return p
}

// readerMap is tests/frontend/source_readers.json: the tests that read the page source, by the paths they name ("dir/**" for a folder they walk). go is the Go side, node the JS side.
type readerMap struct {
	Go   map[string][]string `json:"go"`
	Node map[string][]string `json:"node"`
}

// pathHit is whether a changed file is one a test names: the same path, or a "dir/**" holding it.
func pathHit(pattern, file string) bool {
	if strings.HasSuffix(pattern, "/**") {
		return strings.HasPrefix(file, strings.TrimSuffix(pattern, "**"))
	}
	return pattern == file
}

// goReaders is the Go tests in the map that name any changed file, as repo-relative paths.
func goReaders(m readerMap, changed []string) []string {
	var out []string
	for test, paths := range m.Go {
		hit := false
		for _, p := range paths {
			for _, f := range changed {
				hit = hit || pathHit(p, f)
			}
		}
		if hit {
			out = append(out, test)
		}
	}
	sort.Strings(out)
	return out
}

// sourceReaderTests are the tests that read page source a commit changed: the Go ones from the map here, the JS ones from source_reads_lint.test.mjs --affected (its own matching). Nothing when the map is missing.
// goMarkup is what a Go file has to say for a frontend test that walks all Go source (css_unused, css_vars_defined: "coral-go/**") to be able to break on it: a CSS class or a CSS variable.
var goMarkup = regexp.MustCompile("class=|classList|className|--[a-z]|<[a-z]+[ >]")

// markupSources drops the Go files that name no markup: a change to internal/peercred does not make css_unused or css_vars_defined worth running, though their entries are "coral-go/**" (task #25574). A Go file
// that cannot be read (deleted) stays: it may have held a class. Every other kind of file stays.
func markupSources(top string, files []string) []string {
	var out []string
	for _, f := range files {
		if strings.HasSuffix(f, ".go") {
			if b, err := os.ReadFile(filepath.Join(top, f)); err == nil && !goMarkup.Match(b) {
				continue
			}
		}
		out = append(out, f)
	}
	return out
}

func sourceReaderTests(top, nodeBin string, changed []string) []string {
	data, err := os.ReadFile(top + "/tests/frontend/source_readers.json")
	if err != nil {
		return nil
	}
	var m readerMap
	if json.Unmarshal(data, &m) != nil {
		return nil
	}
	var src []string
	for _, f := range changed {
		if !strings.HasSuffix(f, "_test.go") && !strings.HasPrefix(f, "tests/") {
			src = append(src, f)
		}
	}
	if len(src) == 0 {
		return nil
	}
	out := goReaders(m, src)
	if nodeBin != "" {
		src = markupSources(top, src)
	}
	if nodeBin != "" && len(src) > 0 {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, nodeBin, append([]string{top + "/tests/frontend/source_reads_lint.test.mjs", "--affected"}, src...)...)
		cmd.Dir = top
		if o, err := cmd.Output(); err == nil {
			for _, l := range strings.Fields(string(o)) {
				out = append(out, "tests/frontend/"+l)
			}
		}
	}
	return out
}
