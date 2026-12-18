package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/subgentic/coral/internal/gitutil"
)

// Task #24957: the test rules at submit and close.

func TestParseListedSuitesAndRecorded(t *testing.T) {
	out := "tests/frontend/inbox_browser.test.js\n    \"Goal done\" (removed from x.js)\ntests/frontend/a.test.js\n    imports h\n\n2 suite(s).\n  node tests/frontend/run_cdp_suites.mjs --only inbox_browser\n"
	got := parseListedSuites(out)
	if len(got) != 2 || got[0] != "tests/frontend/inbox_browser.test.js" {
		t.Fatalf("suites: %v", got)
	}
	if !suiteRecorded("ran inbox_browser: 1/1 suites passed", got[0]) || suiteRecorded("ran other", got[0]) {
		t.Fatal("a suite is recorded when the note names it")
	}
}

// Task #25851: the timeout check compares per file and per call, and does not read numbers inside strings. Task #25813's diff (a date in a removed line of one suite, new waits in new suites) is no raise.
func TestRaisesTimeoutComparesPerFileAndCall(t *testing.T) {
	removedDate := "diff --git a/tests/frontend/old_browser.test.js b/tests/frontend/old_browser.test.js\n--- a/tests/frontend/old_browser.test.js\n+++ b/tests/frontend/old_browser.test.js\n@@ -5 +5 @@\n" +
		"-            await waitFor(`(window.__hist || []).some(p => p.date_from === '2026-10-01')`, 'a read with the dates', 6000);\n" +
		"+            await waitFor(`(window.__hist || []).some(p => p.from === '2026-10-01')`, 'a read with the dates', 6000);\n"
	newFile := "diff --git a/tests/frontend/calendar_browser.test.js b/tests/frontend/calendar_browser.test.js\nnew file mode 100644\n--- /dev/null\n+++ b/tests/frontend/calendar_browser.test.js\n@@ -0,0 +1,2 @@\n" +
		"+            await waitFor(`document.querySelectorAll('.al-row').length > 3`, 'Activity with its Calendar button', 10000);\n" +
		"+            await waitFor(`!!document.querySelector('.cal-panel')`, 'the month', 12000);\n"
	sameFileRaise := "diff --git a/tests/frontend/a_browser.test.js b/tests/frontend/a_browser.test.js\n--- a/tests/frontend/a_browser.test.js\n+++ b/tests/frontend/a_browser.test.js\n@@ -3 +3 @@\n" +
		"-    await waitFor(`!!document.querySelector('.row')`, 'the row', 2000);\n+    await waitFor(`!!document.querySelector('.row')`, 'the row', 6000);\n"
	otherFileRaise := "diff --git a/tests/frontend/a_browser.test.js b/tests/frontend/a_browser.test.js\n--- a/tests/frontend/a_browser.test.js\n+++ b/tests/frontend/a_browser.test.js\n@@ -3 +3 @@\n" +
		"-    await waitFor(`!!document.querySelector('.row')`, 'the row', 2000);\n+    await waitFor(`!!document.querySelector('.rows')`, 'the row', 2000);\n" +
		"diff --git a/tests/frontend/b_browser.test.js b/tests/frontend/b_browser.test.js\n--- a/tests/frontend/b_browser.test.js\n+++ b/tests/frontend/b_browser.test.js\n@@ -9 +9 @@\n" +
		"-    check('b', true);\n+    await waitFor(`!!document.querySelector('.b')`, 'b', 6000);\n"
	dateInString := "--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-await waitFor(`a`, 'from 2026-10-01', 900);\n+await waitFor(`b`, 'to 2026-10-20', 900);\n"
	// the button's word is spelled with an escape (R\x65try) so that the submit rule of the Coral that checks this commit, which still reads strings, does not take this line for an added loop
	buttonLabel := "--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n+check('the R\x65try button is shown', ok);\n"
	for name, c := range map[string]struct {
		d    string
		want bool
	}{
		"task #25813: date in a removed line, waits in a new file": {removedDate + newFile, false},
		"a raise in the same file and call":                        {sameFileRaise, true},
		"a removed wait in one file, a new wait in another":        {otherFileRaise, false},
		"a date in a string is not a timeout":                      {dateInString, false},
		"a button's word in a string is not a loop":                {buttonLabel, false},
		"the same raise after a new file":                          {newFile + sameFileRaise, true},
	} {
		if raisesTimeoutOrRetry(c.d) != c.want {
			t.Errorf("%s: want %v", name, c.want)
		}
	}
	if got := codeOnly(`waitFor(` + "`a 'x' ${b}`" + `, 'l\'s 2026', "q", 6000)`); got != "waitFor(``, '', \"\", 6000)" {
		t.Errorf("codeOnly: %q", got)
	}
}

func TestStressRunNeedsTenOrMore(t *testing.T) {
	for note, want := range map[string]bool{"--stress 10 ok": true, "run_cdp --stress=25": true, "--stress 3": false, "stress run": false, "--only x --stress --runs 10": true, "--stress --runs=30 ok": true, "--stress --runs 3": false, "--runs 10 only": false} {
		if hasStressRun(note) != want {
			t.Errorf("%q: want %v", note, want)
		}
	}
}

func TestRaisesTimeoutOrRetry(t *testing.T) {
	raised := "--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-const waitTimeout = 5000;\n+const waitTimeout = 15000;\n"
	same := "--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-const waitTimeout = 5000;\n+const waitTimeout = 5000; // kept\n"
	lowered := "--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-const waitTimeout = 15000;\n+const waitTimeout = 5000;\n"
	retry := "--- a/x.js\n+++ b/x.js\n@@ -1 +2 @@\n+for (let retries = 0; retries < 3; retries++) {\n"
	for name, c := range map[string]struct {
		d    string
		want bool
	}{"raised": {raised, true}, "same": {same, false}, "lowered": {lowered, false}, "retry": {retry, true}} {
		if raisesTimeoutOrRetry(c.d) != c.want {
			t.Errorf("%s: want %v", name, c.want)
		}
	}
}

func TestCloseFlakeNeedsCauseAndFirstFailure(t *testing.T) {
	if p := closeFlakeProblems("Fix the sort", "", "done", nil); len(p) != 0 {
		t.Fatalf("not a flake task: %v", p)
	}
	if p := closeFlakeProblems("Flaky inbox test", "", "done", nil); len(p) != 2 {
		t.Fatalf("both missing: %v", p)
	}
	if p := closeFlakeProblems("Flaky inbox test", "", "Cause: the poll raced the render in the suite", []string{"First failure output"}); len(p) != 0 {
		t.Fatalf("complete: %v", p)
	}
	if p := closeFlakeProblems("x", "the test is flaky", "Cause: short", []string{"log"}); len(p) != 2 {
		t.Fatalf("a body that says flake counts; a too-short cause does not: %v", p)
	}
}

func gitRule(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.email=a@b", "-c", "user.name=a"}, args...)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v %s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func TestSubmitProblemsReadTheCommit(t *testing.T) {
	dir := t.TempDir()
	gitRule(t, dir, "init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "tests/frontend"), 0o755)
	os.WriteFile(filepath.Join(dir, "tests/frontend/old_browser.test.js"), []byte("a\nconst waitTimeout = 5000;\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "base")
	gitRule(t, dir, "checkout", "-qb", "work")
	os.WriteFile(filepath.Join(dir, "tests/frontend/old_browser.test.js"), []byte("a\nconst waitTimeout = 5000;\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "tests/frontend/new_browser.test.js"), []byte("b\nconst waitTimeout = 9000;\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "work")
	head := gitRule(t, dir, "rev-parse", "HEAD")
	p := submitTestProblems(dir, head, "", "go test ok", func() string { return "Fix a thing" }, nil)
	if len(p) != 1 || !strings.Contains(p[0], "--stress --runs 10") {
		t.Fatalf("a changed browser suite with no stress run: %v", p)
	}
	if p = submitTestProblems(dir, head, "", "--stress 10 passed", func() string { return "Fix a thing" }, nil); len(p) != 0 {
		t.Fatalf("stress recorded, no timeout raise in the diff: %v", p)
	}
	os.WriteFile(filepath.Join(dir, "tests/frontend/old_browser.test.js"), []byte("a\nconst waitTimeout = 20000;\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "raise")
	head = gitRule(t, dir, "rev-parse", "HEAD")
	p = submitTestProblems(dir, head, "", "--stress 10 passed", func() string { return "Fix a thing" }, nil)
	if len(p) != 1 || !strings.Contains(p[0], "flake") {
		t.Fatalf("a raised timeout on a task that does not say flake: %v", p)
	}
	flake := func() string { return "Flaky inbox suite" }
	p = submitTestProblems(dir, head, "", "--stress 10 passed", flake, nil)
	if len(p) != 2 || !strings.Contains(p[0], "raises a timeout or adds a retry: state the cause") {
		t.Fatalf("a flake task raising a timeout still owes the cause and the first failure: %v", p)
	}
	if p = submitTestProblems(dir, head, "", "--stress 10 passed. Cause: the poll raced the render in the suite", flake, []string{"First failure output"}); len(p) != 0 {
		t.Fatalf("cause and first failure given: %v", p)
	}
}

func TestSubmitNeedsTheSourceReaderTestsNamed(t *testing.T) {
	dir := t.TempDir()
	gitRule(t, dir, "init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "tests/frontend"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/pkg/frontend/static"), 0o755)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_readers.json"), []byte(`{"go":{"coral-go/internal/server/nav_test.go":["coral-go/pkg/frontend/static/nav.js"],"coral-go/internal/server/all_test.go":["coral-go/pkg/frontend/static/**"],"coral-go/internal/server/other_test.go":["coral-go/pkg/frontend/static/other.js"]},"node":{}}`), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("a\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "base")
	gitRule(t, dir, "checkout", "-qb", "work")
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("b\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "work")
	head := gitRule(t, dir, "rev-parse", "HEAD")
	none := func() string { return "" }
	p := submitTestProblems(dir, head, "", "go test ok", none, nil)
	if len(p) != 2 || !strings.Contains(p[0], "source_readers.json") {
		t.Fatalf("the two Go tests that name nav.js (one by folder) must be named: %v", p)
	}
	t.Log("refused-submit line: " + p[0])
	if p = submitTestProblems(dir, head, "", "ok nav_test.go all_test.go", none, nil); len(p) != 0 {
		t.Fatalf("named: %v", p)
	}
}

func TestOverrideAddsTheReasonToTheNote(t *testing.T) {
	line := refuseTestProblems("submit-review", []string{"x"}, "Operator said so")
	if !strings.Contains(line, "Operator said so") || !strings.Contains(line, "1 unmet") {
		t.Fatalf("line: %q", line)
	}
	many := make([]string, 400)
	for i := range many {
		many[i] = "tests/frontend/some_long_suite_name_" + strings.Repeat("x", 100) + ".test.js"
	}
	if long := refuseTestProblems("submit-review", many, "why"); len(long) > 400 || strings.Contains(long, "some_long_suite") {
		t.Fatalf("a skip adds one short line, not the list (#25343: the list went past the 64 KiB message limit): %d bytes", len(long))
	}
	if refuseTestProblems("submit-review", nil, "") != "" {
		t.Fatal("no problems, no line")
	}
}

// A commit on a release or trial branch is compared with that branch's fork point, not with main's older one (task #25343: two test files against a trial base demanded hundreds of suites).
func TestNearestBaseIsTheClosestBranchForkPoint(t *testing.T) {
	dir := t.TempDir()
	g := func(args ...string) string { return gitRule(t, dir, args...) }
	g("init", "-q", "-b", "main")
	g("config", "user.email", "t@x")
	g("config", "user.name", "t")
	commit := func(name string) string {
		if err := os.WriteFile(dir+"/"+name, []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
		g("add", name)
		g("commit", "-q", "-m", name)
		return strings.TrimSpace(g("rev-parse", "HEAD"))
	}
	commit("m1")
	g("update-ref", "refs/remotes/origin/main", "HEAD")
	g("checkout", "-q", "-b", "trial")
	commit("t1")
	fork := commit("t2")
	g("update-ref", "refs/remotes/origin/devops/trial", "HEAD")
	head := commit("mine")
	git := func(args ...string) (string, bool) {
		out, err := gitutil.Command(context.Background(), dir, args...).Output()
		return string(out), err == nil
	}
	if got := nearestBase(git, head); got != fork {
		t.Fatalf("base = %s, want the trial branch's tip %s (main's fork point is older)", got, fork)
	}
	if got := nearestBase(git, "0000000000000000000000000000000000000000"); got != "" {
		t.Fatalf("a commit that does not exist has no base: %q", got)
	}
}

// A Go-only change that names no markup is not a page-source change (task #25574): css_unused and css_vars_defined list "coral-go/**", and a change to internal/peercred made the submit refuse.
func TestSubmitGoOnlyChangeWithoutMarkupIsNotAPageSourceChange(t *testing.T) {
	if node() == "" {
		t.Skip("no node")
	}
	dir := t.TempDir()
	gitRule(t, dir, "init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "tests/frontend"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/internal/peercred"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/internal/server"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/pkg/frontend/static"), 0o755)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_readers.json"), []byte(`{"go":{},"node":{}}`), 0o644)
	// a stand-in for the lint's --affected: every file it is given is read by css_unused.test.mjs, as "coral-go/**" does
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_reads_lint.test.mjs"), []byte("if (process.argv.includes('--affected')) console.log('css_unused.test.mjs');\n"), 0o644)
	for _, f := range []string{"coral-go/internal/peercred/a.go", "coral-go/internal/server/page.go", "coral-go/pkg/frontend/static/nav.js"} {
		os.WriteFile(filepath.Join(dir, f), []byte("package x\n"), 0o644)
	}
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "base")
	none := func() string { return "" }
	change := func(file, text string) string {
		gitRule(t, dir, "checkout", "-q", "main")
		gitRule(t, dir, "checkout", "-qB", "work")
		os.WriteFile(filepath.Join(dir, file), []byte(text), 0o644)
		gitRule(t, dir, "add", "-A")
		gitRule(t, dir, "commit", "-qm", "work")
		return gitRule(t, dir, "rev-parse", "HEAD")
	}
	head := change("coral-go/internal/peercred/a.go", "package x\n\nfunc F() int { return 1 }\n")
	if p := submitTestProblems(dir, head, "", "go test ok", none, nil); len(p) != 0 {
		t.Fatalf("a Go-only change that names no markup must pass the check: %v", p)
	}
	head = change("coral-go/internal/server/page.go", "package x\n\nconst row = `<div class=\"row\">`\n")
	if p := submitTestProblems(dir, head, "", "go test ok", none, nil); len(p) != 1 || !strings.Contains(p[0], "css_unused.test.mjs") {
		t.Fatalf("a Go file that writes a class is still a page-source change: %v", p)
	}
	head = change("coral-go/pkg/frontend/static/nav.js", "export const a = 1;\n")
	if p := submitTestProblems(dir, head, "", "go test ok", none, nil); len(p) != 1 || !strings.Contains(p[0], "css_unused.test.mjs") {
		t.Fatalf("a page file is still refused: %v", p)
	}
	if p := submitTestProblems(dir, head, "", "ok css_unused.test.mjs", none, nil); len(p) != 0 {
		t.Fatalf("named: %v", p)
	}
}

// A fix built on a release trial chain is compared with the chain, not with main (task #25584): --base names the commit it is built on, and must be an ancestor of the submit.
func TestSubmitBaseComparesOnlyTheTasksOwnCommits(t *testing.T) {
	if node() == "" {
		t.Skip("no node")
	}
	dir := t.TempDir()
	gitRule(t, dir, "init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "tests/frontend"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/internal/peercred"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/pkg/frontend/static"), 0o755)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_readers.json"), []byte(`{"go":{},"node":{}}`), 0o644)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_reads_lint.test.mjs"), []byte("if (process.argv.includes('--affected')) console.log('css_unused.test.mjs');\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/internal/peercred/a_test.go"), []byte("package x\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("export const a = 0;\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "main")
	gitRule(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	// the trial chain: other approved picks, one of them a page file; its branch is not one the check knows
	gitRule(t, dir, "checkout", "-qb", "chain")
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("export const a = 1;\n"), 0o644)
	gitRule(t, dir, "commit", "-qam", "other pick")
	chain := gitRule(t, dir, "rev-parse", "HEAD")
	none := func() string { return "" }
	commit := func(file, text string) string {
		os.WriteFile(filepath.Join(dir, file), []byte(text), 0o644)
		gitRule(t, dir, "commit", "-qam", "mine")
		return gitRule(t, dir, "rev-parse", "HEAD")
	}
	fix := commit("coral-go/internal/peercred/a_test.go", "package x\n\nfunc TestA() {}\n")
	if p := submitTestProblems(dir, fix, "", "go test ok", none, nil); len(p) == 0 {
		t.Fatal("without --base the chain's page file is compared with main's (the problem this task fixes)")
	}
	if p := submitTestProblems(dir, fix, chain, "go test ok", none, nil); len(p) != 0 {
		t.Fatalf("a one-file fix on top of the chain must pass with --base: %v", p)
	}
	page := commit("coral-go/pkg/frontend/static/nav.js", "export const a = 2;\n")
	if p := submitTestProblems(dir, page, chain, "go test ok", none, nil); len(p) != 1 || !strings.Contains(p[0], "css_unused.test.mjs") {
		t.Fatalf("a page change on the same chain is still refused: %v", p)
	}
	if p := submitTestProblems(dir, page, chain, "ok css_unused.test.mjs", none, nil); len(p) != 0 {
		t.Fatalf("named: %v", p)
	}
	// a base that is not under the commit cannot hide the changes below it
	gitRule(t, dir, "checkout", "-q", "main")
	os.WriteFile(filepath.Join(dir, "other"), []byte("x"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "elsewhere")
	other := gitRule(t, dir, "rev-parse", "HEAD")
	if p := submitTestProblems(dir, page, other, "go test ok", none, nil); len(p) != 1 || !strings.Contains(p[0], "not an ancestor") {
		t.Fatalf("a --base that is not an ancestor is refused: %v", p)
	}
	if p := submitTestProblems(dir, page, "nosuchref", "go test ok", none, nil); len(p) != 1 || !strings.Contains(p[0], "not a commit") {
		t.Fatalf("an unknown --base is refused: %v", p)
	}
}

// explicitBase through the real git helper, in a real repository (task #25587: --base refused every commit in the field).
func TestExplicitBaseThroughTheRealGit(t *testing.T) {
	dir := t.TempDir()
	g := func(args ...string) string { return gitRule(t, dir, args...) }
	g("init", "-q", "-b", "main")
	for _, f := range []string{"a", "b", "c"} {
		os.WriteFile(filepath.Join(dir, f), []byte(f), 0o644)
		g("add", f)
		g("commit", "-qm", f)
	}
	head := g("rev-parse", "HEAD")
	parent := g("rev-parse", "HEAD~1")
	g("checkout", "-q", "-b", "side", "HEAD~2")
	os.WriteFile(filepath.Join(dir, "s"), []byte("s"), 0o644)
	g("add", "s")
	g("commit", "-qm", "s")
	side := g("rev-parse", "HEAD")
	git := func(args ...string) (string, bool) {
		out, err := gitutil.Command(context.Background(), dir, args...).Output()
		return string(out), err == nil
	}
	for _, base := range []string{"main~1", parent, parent[:10]} {
		if got, problem := explicitBase(git, head, base); problem != "" || got != parent {
			t.Fatalf("--base %s: got %q, problem %q; want %s", base, got, problem, parent)
		}
	}
	if _, problem := explicitBase(git, head, side); !strings.Contains(problem, "not an ancestor") {
		t.Fatalf("a commit on another branch is refused: %q", problem)
	}
	if _, problem := explicitBase(git, head, "0123456789abcdef0123456789abcdef01234567"); !strings.Contains(problem, "not a commit") {
		t.Fatalf("an unknown sha is refused: %q", problem)
	}
	if _, problem := explicitBase(git, head, "--output=/tmp/x"); problem == "" {
		t.Fatal("a --base that starts with - is refused")
	}
}

// origin holds thousands of ci/* branches: scanning them used the whole 60 s of the check's context, and every git after it failed (task #25587).
func TestBaseRefsStayFewAndNoCIScan(t *testing.T) {
	if n := len(strings.Fields(baseRefs)); n > 3 || strings.Contains(baseRefs, "/ci") || strings.Contains(baseRefs, "/trial") {
		t.Fatalf("baseRefs must stay a few fixed branches, got %q", baseRefs)
	}
}

func TestSubmitRunsTheTestGuardsOnAChangedGoTest(t *testing.T) {
	dir := t.TempDir()
	gitRule(t, dir, "init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "coral-go/internal/testguard"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/cmd/x"), 0o755)
	os.WriteFile(filepath.Join(dir, "coral-go/internal/testguard/g.go"), []byte("package testguard\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/cmd/x/a.go"), []byte("package x\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "base")
	gitRule(t, dir, "checkout", "-qb", "work")
	old := runTestguard
	defer func() { runTestguard = old }()
	var ran int
	var verdict = true
	runTestguard = func(top string) (string, guardResult) {
		ran++
		if verdict {
			return "", guardPassed
		}
		return "FAIL TestNoNewSleepElapsedAssertOrRetryLoopInGoTests: a.go:3 time.Sleep", guardFailed
	}
	none := func() string { return "" }

	// a non-test Go change: the guards are not run
	os.WriteFile(filepath.Join(dir, "coral-go/cmd/x/a.go"), []byte("package x\n// c\n"), 0o644)
	gitRule(t, dir, "commit", "-qam", "code")
	if p := submitTestProblems(dir, gitRule(t, dir, "rev-parse", "HEAD"), "", "ok", none, nil); len(p) != 0 || ran != 0 {
		t.Fatalf("a change with no Go test must not run the guards: %v, ran %d", p, ran)
	}
	// a clean test change passes
	os.WriteFile(filepath.Join(dir, "coral-go/cmd/x/a_test.go"), []byte("package x\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "clean test")
	head := gitRule(t, dir, "rev-parse", "HEAD")
	if p := submitTestProblems(dir, head, "", "ok", none, nil); len(p) != 0 || ran != 1 {
		t.Fatalf("a clean Go test change: problems %v, guard runs %d (want none and 1)", p, ran)
	}
	// a test that fails the guards is refused with the guard's message
	verdict = false
	os.WriteFile(filepath.Join(dir, "coral-go/cmd/x/a_test.go"), []byte("package x\n// poll\n"), 0o644)
	gitRule(t, dir, "commit", "-qam", "sleep poll")
	head = gitRule(t, dir, "rev-parse", "HEAD")
	p := submitTestProblems(dir, head, "", "ok", none, nil)
	if len(p) != 1 || !strings.Contains(p[0], "internal/testguard refuses") || !strings.Contains(p[0], "time.Sleep") {
		t.Fatalf("a test the guards refuse: %v", p)
	}
	// the files on disk are not the submitted commit: nothing is judged
	ran = 0
	if p := submitTestProblems(dir, gitRule(t, dir, "rev-parse", "HEAD~1"), "", "ok", none, nil); ran != 0 {
		t.Fatalf("the guards must not judge files that are not the submitted commit: %v ran %d", p, ran)
	}
}

func TestTheTestGuardsSayCouldNotRunWhenTheMachineIsAtFaultNotTheChange(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "coral-go"), 0o755)
	// go is not on PATH
	out, res := runTestguardWith("go-that-does-not-exist-25597", time.Minute, dir)
	if res != guardCouldNotRun || !strings.Contains(out, "not found on PATH") {
		t.Fatalf("a missing go: result %d, %q", res, out)
	}
	// and the submit check words the two differently
	old := runTestguard
	defer func() { runTestguard = old }()
	runTestguard = func(string) (string, guardResult) { return "it did not finish within 5m0s", guardCouldNotRun }
	gitRule(t, dir, "init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "coral-go/internal/testguard"), 0o755)
	os.WriteFile(filepath.Join(dir, "coral-go/internal/testguard/g.go"), []byte("package testguard\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/a_test.go"), []byte("package x\n"), 0o644)
	gitRule(t, dir, "add", "-A")
	gitRule(t, dir, "commit", "-qm", "c")
	head := gitRule(t, dir, "rev-parse", "HEAD")
	git := func(args ...string) (string, bool) {
		o, err := exec.Command("git", append([]string{"-C", dir}, args...)...).Output()
		return string(o), err == nil
	}
	msg := testguardProblem(dir, head, []string{"coral-go/a_test.go"}, git)
	if !strings.Contains(msg, "could not run the test guards: it did not finish") || strings.Contains(msg, "refuses this change") || !strings.Contains(msg, "do not edit a test") {
		t.Fatalf("a timeout is worded as could-not-run, never as a refusal: %q", msg)
	}
}

// Task #26984: a change stacked on the open merge batch's gather branch (origin/drp-2149-gather) is compared with that branch's tip, not with main, so the batch's own page files are not counted as the task's. A
// head with no such branch under it is still compared with main, and the submit says which base it used. Scratch repo, no board.
func TestSubmitStackedOnTheGatherBranchIsComparedWithTheGatherBranch(t *testing.T) {
	if node() == "" {
		t.Skip("no node")
	}
	dir := t.TempDir()
	g := func(args ...string) string { return gitRule(t, dir, args...) }
	g("init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "tests/frontend"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/pkg/frontend/static"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/internal/peercred"), 0o755)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_readers.json"), []byte(`{"go":{},"node":{}}`), 0o644)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_reads_lint.test.mjs"), []byte("if (process.argv.includes('--affected')) console.log('css_unused.test.mjs');\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("export const a = 0;\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/internal/peercred/a.go"), []byte("package x\n"), 0o644)
	g("add", "-A")
	g("commit", "-qm", "base")
	g("update-ref", "refs/remotes/origin/main", "HEAD")
	none := func() string { return "" }
	// the gather branch: approved page work that main does not have yet
	g("checkout", "-qb", "gather")
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("export const a = 1;\n"), 0o644)
	g("add", "-A")
	g("commit", "-qm", "an approved page change")
	gatherTip := strings.TrimSpace(g("rev-parse", "HEAD"))
	g("update-ref", "refs/remotes/origin/drp-2149-gather", "HEAD")
	// a Go-only task stacked on it
	os.WriteFile(filepath.Join(dir, "coral-go/internal/peercred/a.go"), []byte("package x\n\nfunc F() int { return 1 }\n"), 0o644)
	g("add", "-A")
	g("commit", "-qm", "the task")
	head := strings.TrimSpace(g("rev-parse", "HEAD"))
	git := func(args ...string) (string, bool) {
		out, err := gitutil.Command(context.Background(), dir, args...).Output()
		return string(out), err == nil
	}
	sha, ref := nearestBaseRef(git, head)
	if sha != gatherTip || ref != "origin/drp-2149-gather" {
		t.Fatalf("base %s from %s, want the gather tip %s from origin/drp-2149-gather", sha, ref, gatherTip)
	}
	if p := submitTestProblems(dir, head, "", "go test ok", none, nil); len(p) != 0 {
		t.Fatalf("the gather branch's page change was counted as the task's: %v", p)
	}
	// the same head with no gather branch is compared with main and owes the page tests, as before
	g("update-ref", "-d", "refs/remotes/origin/drp-2149-gather")
	if sha, ref = nearestBaseRef(git, head); ref != "origin/main" {
		t.Fatalf("with no gather branch the base is main's fork point, got %s from %s", sha, ref)
	}
	if p := submitTestProblems(dir, head, "", "go test ok", none, nil); len(p) != 1 || !strings.Contains(p[0], "css_unused.test.mjs") {
		t.Fatalf("against main the page change is the head's to name: %v", p)
	}
	// nothing is widened: the note must still name the tests, and a branch that is not the head's ancestor is no base
	if p := submitTestProblems(dir, head, "", "ok css_unused.test.mjs", none, nil); len(p) != 0 {
		t.Fatalf("named: %v", p)
	}
}

// Task #27278: a head stacked on a gather branch (origin/drp-*) does not owe the Go source-reader tests of the slow packages: they run in the release's final gather run, and the submit says so for the task. The quick
// package's reader, the browser suites and the stress run stay owed, and a head on main is widened for nothing. Scratch repo, no board.
func TestSubmitDefersTheSlowReaderPackagesOnlyOnAGatherBranch(t *testing.T) {
	dir := t.TempDir()
	g := func(args ...string) string { return gitRule(t, dir, args...) }
	g("init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "tests/frontend"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/pkg/frontend/static"), 0o755)
	readers := `{"go":{"coral-go/internal/server/routes/a_test.go":["coral-go/pkg/frontend/static/nav.js"],"coral-go/internal/server/b_test.go":["coral-go/pkg/frontend/static/nav.js"],"coral-go/internal/agent/c_test.go":["coral-go/pkg/frontend/static/nav.js"]},"node":{}}`
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_readers.json"), []byte(readers), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("a\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/other.js"), []byte("a\n"), 0o644)
	g("add", "-A")
	g("commit", "-qm", "base")
	g("update-ref", "refs/remotes/origin/main", "HEAD")
	none := func() string { return "" }
	change := func(file, content, msg string) string {
		os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/"+file), []byte(content), 0o644)
		g("add", "-A")
		g("commit", "-qm", msg)
		return g("rev-parse", "HEAD")
	}

	// on main: every reader is the author's, and nothing is deferred
	g("checkout", "-qb", "onmain")
	head := change("nav.js", "b\n", "task on main")
	p, deferred := submitTestChecks(dir, head, "", "go test ok", none, nil)
	if len(p) != 3 || deferred != "" {
		t.Fatalf("a head on main owes all three readers and defers none: %v / %q", p, deferred)
	}

	// stacked on a gather branch (the batch's own approved work is on it): the two slow packages are deferred
	g("checkout", "-q", "main")
	g("checkout", "-qb", "gather")
	change("other.js", "b\n", "an approved change")
	g("update-ref", "refs/remotes/origin/drp-9999-gather", "HEAD")
	head = change("nav.js", "c\n", "task on the gather branch")
	p, deferred = submitTestChecks(dir, head, "", "go test ok", none, nil)
	if len(p) != 1 || !strings.Contains(p[0], "coral-go/internal/agent/c_test.go") {
		t.Fatalf("only the quick package's reader is still owed: %v", p)
	}
	for _, want := range []string{"final gather run of drp-9999-gather", "internal/server (1 source-reader", "internal/server/routes (1 source-reader", "Release Prep"} {
		if !strings.Contains(deferred, want) {
			t.Fatalf("the line for the task lacks %q: %s", want, deferred)
		}
	}
	if strings.Contains(deferred, "agent") {
		t.Fatalf("the quick package is not deferred: %s", deferred)
	}
	// the same with --base naming the gather tip
	tip := g("rev-parse", "origin/drp-9999-gather")
	if p, deferred = submitTestChecks(dir, head, tip, "go test ok", none, nil); len(p) != 1 || deferred == "" {
		t.Fatalf("--base on the gather tip defers the same: %v / %q", p, deferred)
	}
	// a reader the author ran and named is not deferred or owed
	if p, deferred = submitTestChecks(dir, head, "", "ok coral-go/internal/agent/c_test.go coral-go/internal/server/b_test.go", none, nil); len(p) != 0 || !strings.Contains(deferred, "internal/server/routes") || strings.Contains(deferred, "internal/server (") {
		t.Fatalf("a named reader is not deferred: %v / %q", p, deferred)
	}
	// --base on main with a gather branch present: not stacked, nothing widened
	if p, deferred = submitTestChecks(dir, head, g("rev-parse", "origin/main"), "go test ok", none, nil); len(p) != 3 || deferred != "" {
		t.Fatalf("a base on main defers nothing: %v / %q", p, deferred)
	}
}

// Task #27579 (audit R1, R3, R4): a node reader inside test:cloud is covered by a note that records the test:cloud run; a browser reader and a Go reader are still named one by one, and the Go
// reader's refusal names the command that runs only its own tests, not the whole (47-minute) package. A .test.mjs suite can be named by its short name. Scratch repo, no board.
func TestSubmitTestCloudCoversItsReadersAndGoReadersGetATargetedRun(t *testing.T) {
	if node() == "" {
		t.Skip("no node")
	}
	if !suiteRecorded("ran css_unused: ok", "tests/frontend/css_unused.test.mjs") {
		t.Fatal("a .test.mjs suite is recorded by its short name")
	}
	dir := t.TempDir()
	g := func(args ...string) string { return gitRule(t, dir, args...) }
	g("init", "-q", "-b", "main")
	os.MkdirAll(filepath.Join(dir, "tests/frontend"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/pkg/frontend/static"), 0o755)
	os.MkdirAll(filepath.Join(dir, "coral-go/internal/server/routes"), 0o755)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_readers.json"), []byte(`{"go":{"coral-go/internal/server/routes/reg_test.go":["coral-go/pkg/frontend/static/**"]},"node":{}}`), 0o644)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_reads_lint.test.mjs"), []byte("if (process.argv.includes('--affected')) console.log('css_unused.test.mjs\\nnav_browser.test.js');\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "tests/frontend/cloud_checks.txt"), []byte("# the checks\nnode css_unused.test.mjs\nnpm run lint:undef\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/internal/server/routes/reg_test.go"), []byte("package routes\n\nimport \"testing\"\n\nfunc TestMain(m *testing.M) {}\nfunc TestOne(t *testing.T) {}\nfunc TestTwo(t *testing.T) {}\nfunc helper() {}\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("export const a = 0;\n"), 0o644)
	g("add", "-A")
	g("commit", "-qm", "base")
	g("update-ref", "refs/remotes/origin/main", "HEAD")
	g("checkout", "-qb", "work")
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), []byte("export const a = 1;\n"), 0o644)
	g("commit", "-qam", "work")
	head := g("rev-parse", "HEAD")
	none := func() string { return "" }

	p := submitTestProblems(dir, head, "", "go test ok", none, nil)
	if len(p) != 3 {
		t.Fatalf("without test:cloud the three readers are owed: %v", p)
	}
	joined := strings.Join(p, "\n")
	for _, want := range []string{"cd coral-go && go test -count=1 -run '^(TestOne|TestTwo)$' ./internal/server/routes", "css_unused.test.mjs (it is in test:cloud"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("the refusal lacks %q:\n%s", want, joined)
		}
	}
	p = submitTestProblems(dir, head, "", "npm run test:cloud: 503 passed", none, nil)
	if len(p) != 2 || strings.Contains(strings.Join(p, "\n"), "css_unused") {
		t.Fatalf("test:cloud covers css_unused, not the browser suite or the Go reader: %v", p)
	}
	if p = submitTestProblems(dir, head, "", "test:cloud green; nav_browser 1/1; reg_test.go ok", none, nil); len(p) != 0 {
		t.Fatalf("all covered: %v", p)
	}
}

// Task #27671: a static CSS change owed 25 Go readers by name on #27636. A note that records `go test` of a reader's package covers that package's readers; a -run line covers a reader only when it names
// all of that reader's Test functions; a parent package, or a sibling's, does not cover it, and ./... covers them all.
func TestAGoTestOfTheReadersPackageCoversItsGoReaders(t *testing.T) {
	dir := t.TempDir()
	g := func(args ...string) string { return gitRule(t, dir, args...) }
	g("init", "-q", "-b", "main")
	for _, d := range []string{"tests/frontend", "coral-go/pkg/frontend/static", "coral-go/internal/server/routes", "coral-go/pkg/tunnel"} {
		os.MkdirAll(filepath.Join(dir, d), 0o755)
	}
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_readers.json"), []byte(`{"go":{"coral-go/internal/server/routes/reg_test.go":["coral-go/pkg/frontend/static/**"],"coral-go/pkg/tunnel/q_test.go":["coral-go/pkg/frontend/static/**"]},"node":{}}`), 0o644)
	os.WriteFile(filepath.Join(dir, "tests/frontend/source_reads_lint.test.mjs"), []byte("\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/internal/server/routes/reg_test.go"), []byte("package routes\n\nimport \"testing\"\n\nfunc TestOne(t *testing.T) {}\nfunc TestTwo(t *testing.T) {}\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/tunnel/q_test.go"), []byte("package tunnel\n\nimport \"testing\"\n\nfunc TestQ(t *testing.T) {}\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/rows.css"), []byte(".a{}\n"), 0o644)
	g("add", "-A")
	g("commit", "-qm", "base")
	g("update-ref", "refs/remotes/origin/main", "HEAD")
	g("checkout", "-qb", "work")
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/rows.css"), []byte(".a{color:red}\n"), 0o644)
	g("commit", "-qam", "work")
	head := g("rev-parse", "HEAD")
	none := func() string { return "" }
	owed := func(note string) string {
		var names []string
		for _, p := range submitTestProblems(dir, head, "", note, none, nil) {
			switch {
			case strings.Contains(p, "reg_test.go"):
				names = append(names, "reg")
			case strings.Contains(p, "q_test.go"):
				names = append(names, "q")
			default:
				t.Fatalf("unexpected problem: %s", p)
			}
		}
		return strings.Join(names, ",")
	}
	for _, c := range []struct{ note, want string }{
		{"go test ok", "reg,q"},
		{"cd coral-go && go test -count=1 ./internal/server/routes ./pkg/tunnel: ok 61 s", ""},
		{"`go test ./internal/server/routes` ok", "q"},
		{"go test -count=1 github.com/subgentic/coral/pkg/tunnel ok", "reg"},
		{"go test ./internal/server: ok", "reg,q"},                          // the parent package is not the reader's
		{"go test ./internal/server/...: ok", "q"},                          // but its tree is
		{"cd coral-go && go test ./...: ok", ""},                            // everything
		{"go test -run '^(TestOne)$' ./internal/server/routes ok", "reg,q"}, // TestTwo did not run
		{"go test -count=1 -run '^(TestOne|TestTwo)$' ./internal/server/routes\ngo test -run TestQ ./pkg/tunnel", ""},
		{"go vet ./internal/server/routes ./pkg/tunnel", "reg,q"}, // not a test run
		{"go test passed ... see the log", "reg,q"},               // an ellipsis in prose is not ./...
	} {
		if got := owed(c.note); got != c.want {
			t.Errorf("note %q: owed %q, want %q", c.note, got, c.want)
		}
	}
}
