package testguard

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// Go test rules from the test audit (task #24938, report fix 5b, 5d and finding 7; lint task #24959). Three checks over every *_test.go under coral-go, each against a file of
// the cases there were when it was written, so old ones do not block and a new one fails:
//
//  1. TestNoNewSleepElapsedAssertOrRetryLoopInGoTests: a test that sleeps, asserts on the real time something took, or loops to try again passes on a quiet machine and fails on a
//     busy one (51 Go flake tasks named a time limit). Counted per file: time.Sleep and a bare <-time.After; an elapsed-time assert (time.Since, or a value taken from it, compared in
//     an if that fails the test, or passed to an assert/require comparison); a retry loop (a for loop whose counter is attempt, retry, try and the like). Wait for the condition
//     itself, or drive a clock the test controls. The counts are in testdata/go_test_waits_baseline.json.
//  2. TestNoNewPackageVarWrittenByRoutesTests: a test in internal/server/routes that writes a package-level variable (its own package's, or another package's such as
//     httputil.X) shares that state with every other test, so the package cannot run its tests side by side (151 shared variables keep its 5,382 tests in one line, 12 to 15
//     minutes). The variables written today are in testdata/routes_test_shared_vars_baseline.json; a new one fails. Pass the value in (a field, a parameter, an option).
//  3. TestGoTestsThatReadPageSourceAreMapped: a Go test that reads the dashboard's page source (a relative path into pkg/frontend, frontend.Static or frontend.Templates, the
//     server's staticFS, or in package frontend its own static/ and templates/) breaks when that page changes, and the author of the page change does not know to run it. Each
//     one is listed in tests/frontend/source_readers.json under "go", with the files or folders (dir/**) it reads, so the pre-review list of affected tests (affected_suites.mjs)
//     can name it. The "node" half of that file is the node tests' (task #24958).
//
// A change to a baseline or to the map is a reviewer's call, made in the diff with a reason. CORAL_UPDATE_TEST_BASELINES=1 go test ./internal/testguard -run 'NoNew|PageSource'
// rewrites the three files from the tree as it is (a count that went down, a variable no test writes any more and a test that no longer reads page source are also failures until
// the file is rewritten, so a slack in the baseline is never there for the next new case).
//
// Caching note: these read files outside this package; run with -count=1 after editing a test elsewhere.

const updateBaselinesEnv = "CORAL_UPDATE_TEST_BASELINES"

type goTestFile struct {
	rel  string // repo-relative, slash-separated: coral-go/internal/x/y_test.go
	dir  string // the package folder, repo-relative
	file *ast.File
	fset *token.FileSet
}

var (
	goTestFilesOnce sync.Once
	goTestFilesList []goTestFile
	goTestFilesErr  error
)

// goTestFiles parses every *_test.go under coral-go once (vendor, testdata, node_modules and hidden folders skipped), with object resolution on (check 2 needs it).
func goTestFiles(t *testing.T) []goTestFile {
	t.Helper()
	root := repoRootForLint(t)
	goTestFilesOnce.Do(func() {
		fset := token.NewFileSet()
		goTestFilesErr = filepath.WalkDir(filepath.Join(root, "coral-go"), func(p string, d os.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				if n := d.Name(); n == "vendor" || n == "testdata" || n == "node_modules" || (strings.HasPrefix(n, ".") && p != filepath.Join(root, "coral-go")) {
					return filepath.SkipDir
				}
				return nil
			}
			if !strings.HasSuffix(p, "_test.go") {
				return nil
			}
			f, err := parser.ParseFile(fset, p, nil, parser.ParseComments)
			if err != nil {
				return fmt.Errorf("parse %s: %w", p, err)
			}
			rel, _ := filepath.Rel(root, p)
			rel = filepath.ToSlash(rel)
			goTestFilesList = append(goTestFilesList, goTestFile{rel: rel, dir: path.Dir(rel), file: f, fset: fset})
			return nil
		})
	})
	if goTestFilesErr != nil {
		t.Fatal(goTestFilesErr)
	}
	if len(goTestFilesList) < 100 {
		t.Fatalf("found only %d Go test files under %s/coral-go: the walk is wrong", len(goTestFilesList), root)
	}
	return goTestFilesList
}

// importName is the name a file uses for the package at importPath ("" when it does not import it).
func importName(f *ast.File, importPath string) string {
	for _, im := range f.Imports {
		if p, _ := strconv.Unquote(im.Path.Value); p == importPath {
			if im.Name != nil {
				return im.Name.Name
			}
			return path.Base(p)
		}
	}
	return ""
}

func isPkgCall(e ast.Expr, pkg, fn string) bool {
	c, ok := e.(*ast.CallExpr)
	if !ok || pkg == "" {
		return false
	}
	s, ok := c.Fun.(*ast.SelectorExpr)
	if !ok || s.Sel.Name != fn {
		return false
	}
	x, ok := s.X.(*ast.Ident)
	return ok && x.Name == pkg && x.Obj == nil
}

// ── Check 1: sleeps, elapsed-time asserts, retry loops ─────────────────

type waitCounts struct {
	Sleep   int `json:"sleep,omitempty"`
	Elapsed int `json:"elapsed,omitempty"`
	Retry   int `json:"retry,omitempty"`
}

type waitFinding struct {
	kind string // sleep, elapsed or retry
	line int
}

var retryCounter = regexp.MustCompile(`(?i)^(attempts?|retry|retries|tries|try|tryn|n?try)$`)

// failCalls are the testing.T methods that fail a test; an if on elapsed time whose body calls one is an elapsed-time assert.
var failCalls = map[string]bool{"Error": true, "Errorf": true, "Fatal": true, "Fatalf": true, "Fail": true, "FailNow": true}

// compareAsserts are the testify comparisons that, given an elapsed time, assert on it.
var compareAsserts = map[string]bool{"Less": true, "Lessf": true, "LessOrEqual": true, "LessOrEqualf": true, "Greater": true, "Greaterf": true, "GreaterOrEqual": true,
	"GreaterOrEqualf": true, "True": true, "Truef": true, "False": true, "Falsef": true, "InDelta": true, "InDeltaf": true, "WithinDuration": true, "WithinDurationf": true}

// waitFindings finds the sleeps, elapsed-time asserts and retry loops in one test file.
func waitFindings(fset *token.FileSet, f *ast.File) []waitFinding {
	tm := importName(f, "time")
	var out []waitFinding
	add := func(kind string, n ast.Node) { out = append(out, waitFinding{kind, fset.Position(n.Pos()).Line}) }
	for _, decl := range f.Decls {
		fd, ok := decl.(*ast.FuncDecl)
		if !ok || fd.Body == nil {
			continue
		}
		// Names that hold an elapsed time in this function: elapsed := time.Since(start) (or anything made from it, such as time.Since(t0).Seconds()).
		elapsedNames := map[string]bool{}
		hasSince := func(e ast.Node) bool {
			found := false
			ast.Inspect(e, func(n ast.Node) bool {
				if found {
					return false
				}
				if isPkgCall(asExpr(n), tm, "Since") {
					found = true
				}
				if id, ok := n.(*ast.Ident); ok && elapsedNames[id.Name] {
					found = true
				}
				return !found
			})
			return found
		}
		ast.Inspect(fd.Body, func(n ast.Node) bool {
			if as, ok := n.(*ast.AssignStmt); ok && len(as.Lhs) == len(as.Rhs) {
				for i, r := range as.Rhs {
					if id, ok := as.Lhs[i].(*ast.Ident); ok && id.Name != "_" && hasSince(r) {
						elapsedNames[id.Name] = true
					}
				}
			}
			return true
		})
		selectCases := map[ast.Stmt]bool{} // <-time.After as a select case is a timeout beside another channel, not a sleep
		ast.Inspect(fd.Body, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.CommClause:
				if x.Comm != nil {
					selectCases[x.Comm] = true
				}
			case *ast.CallExpr:
				if isPkgCall(x, tm, "Sleep") {
					add("sleep", x)
				}
				if s, ok := x.Fun.(*ast.SelectorExpr); ok && compareAsserts[s.Sel.Name] {
					for _, a := range x.Args {
						if hasSince(a) {
							add("elapsed", x)
							break
						}
					}
				}
			case *ast.ExprStmt:
				if u, ok := x.X.(*ast.UnaryExpr); ok && !selectCases[x] && u.Op == token.ARROW && isPkgCall(u.X, tm, "After") {
					add("sleep", x)
				}
			case *ast.IfStmt:
				if comparesElapsed(x.Cond, hasSince) && callsFail(x.Body) {
					add("elapsed", x)
				}
			case *ast.ForStmt:
				if as, ok := x.Init.(*ast.AssignStmt); ok {
					for _, l := range as.Lhs {
						if id, ok := l.(*ast.Ident); ok && retryCounter.MatchString(id.Name) {
							add("retry", x)
						}
					}
				}
			case *ast.RangeStmt:
				if id, ok := x.Key.(*ast.Ident); ok && retryCounter.MatchString(id.Name) {
					add("retry", x)
				}
			}
			return true
		})
	}
	return out
}

func asExpr(n ast.Node) ast.Expr { e, _ := n.(ast.Expr); return e }

// comparesElapsed says whether cond has an ordered comparison (<, <=, >, >=) with an elapsed time on one side.
func comparesElapsed(cond ast.Expr, hasSince func(ast.Node) bool) bool {
	found := false
	ast.Inspect(cond, func(n ast.Node) bool {
		if b, ok := n.(*ast.BinaryExpr); ok && (b.Op == token.LSS || b.Op == token.LEQ || b.Op == token.GTR || b.Op == token.GEQ) && (hasSince(b.X) || hasSince(b.Y)) {
			found = true
		}
		return !found
	})
	return found
}

func callsFail(body *ast.BlockStmt) bool {
	found := false
	ast.Inspect(body, func(n ast.Node) bool {
		if c, ok := n.(*ast.CallExpr); ok {
			if s, ok := c.Fun.(*ast.SelectorExpr); ok && failCalls[s.Sel.Name] {
				found = true
			}
		}
		return !found
	})
	return found
}

func TestNoNewSleepElapsedAssertOrRetryLoopInGoTests(t *testing.T) {
	files := goTestFiles(t)
	cur := map[string]waitCounts{}
	lines := map[string][]string{}
	for _, f := range files {
		var c waitCounts
		for _, w := range waitFindings(f.fset, f.file) {
			switch w.kind {
			case "sleep":
				c.Sleep++
			case "elapsed":
				c.Elapsed++
			case "retry":
				c.Retry++
			}
			lines[f.rel+" "+w.kind] = append(lines[f.rel+" "+w.kind], strconv.Itoa(w.line))
		}
		if c != (waitCounts{}) {
			cur[f.rel] = c
		}
	}
	const file = "testdata/go_test_waits_baseline.json"
	if os.Getenv(updateBaselinesEnv) == "1" {
		writeJSON(t, file, cur)
		t.Logf("wrote %s: %d files", file, len(cur))
		return
	}
	var base map[string]waitCounts
	readJSON(t, file, &base)
	what := map[string]string{"sleep": "time.Sleep or <-time.After", "elapsed": "elapsed-time assert", "retry": "retry loop"}
	var fails []string
	for _, rel := range unionKeys(cur, base) {
		c, b := cur[rel], base[rel]
		for _, k := range []struct {
			kind     string
			cur, was int
		}{{"sleep", c.Sleep, b.Sleep}, {"elapsed", c.Elapsed, b.Elapsed}, {"retry", c.Retry, b.Retry}} {
			switch {
			case k.cur > k.was:
				fails = append(fails, fmt.Sprintf("%s: %d %s, the baseline has %d (lines %s): wait for the condition itself or drive a clock the test controls; a fixed wait, a stopwatch assert and a try-again loop all pass on a quiet machine and fail on a busy one",
					rel, k.cur, what[k.kind], k.was, strings.Join(lines[rel+" "+k.kind], ", ")))
			case k.cur < k.was:
				fails = append(fails, fmt.Sprintf("%s: %d %s, down from %d in the baseline: good; lower it (%s=1 go test ./internal/testguard -run NoNewSleep) so the slack is not there for the next one",
					rel, k.cur, what[k.kind], k.was, updateBaselinesEnv))
			}
		}
	}
	for _, f := range fails {
		t.Error(f)
	}
}

// ── Check 2: package-level variables written by routes tests ───────────

// sharedVarWrites returns "name" (a package-level variable of the test's own package) or "pkg.Name" (another package's) for each one written in f, with its line.
// pkgVars are the package's package-level variable names; topLevel are their declarations (a name resolved to another declaration is a local and is not counted).
func sharedVarWrites(fset *token.FileSet, f *ast.File, pkgVars map[string]bool, topLevel map[*ast.ValueSpec]bool) map[string][]int {
	imports := map[string]bool{}
	for _, im := range f.Imports {
		p, _ := strconv.Unquote(im.Path.Value)
		n := path.Base(p)
		if im.Name != nil {
			n = im.Name.Name
		}
		imports[n] = true
	}
	out := map[string][]int{}
	var root func(e ast.Expr) string
	root = func(e ast.Expr) string {
		switch x := e.(type) {
		case *ast.Ident:
			if x.Name == "_" || !pkgVars[x.Name] {
				return ""
			}
			if x.Obj != nil {
				if vs, ok := x.Obj.Decl.(*ast.ValueSpec); !ok || !topLevel[vs] {
					return "" // a local or a parameter of the same name
				}
			}
			return x.Name
		case *ast.SelectorExpr:
			if id, ok := x.X.(*ast.Ident); ok && id.Obj == nil && imports[id.Name] && !pkgVars[id.Name] {
				return id.Name + "." + x.Sel.Name
			}
			return root(x.X)
		case *ast.IndexExpr:
			return root(x.X)
		case *ast.IndexListExpr:
			return root(x.X)
		case *ast.StarExpr:
			return root(x.X)
		case *ast.ParenExpr:
			return root(x.X)
		}
		return ""
	}
	note := func(e ast.Expr) {
		if r := root(e); r != "" {
			out[r] = append(out[r], fset.Position(e.Pos()).Line)
		}
	}
	for _, decl := range f.Decls {
		fd, ok := decl.(*ast.FuncDecl)
		if !ok || fd.Body == nil {
			continue
		}
		ast.Inspect(fd.Body, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.AssignStmt:
				if x.Tok != token.DEFINE {
					for _, l := range x.Lhs {
						note(l)
					}
				}
			case *ast.IncDecStmt:
				note(x.X)
			case *ast.RangeStmt:
				if x.Tok == token.ASSIGN {
					if x.Key != nil {
						note(x.Key)
					}
					if x.Value != nil {
						note(x.Value)
					}
				}
			}
			return true
		})
	}
	return out
}

// packageVars parses every .go file in dir (one folder, not below it) and returns its package-level variable names and their declarations, with the test files parsed.
func packageVars(t *testing.T, dir string) (map[string]bool, map[*ast.ValueSpec]bool, *token.FileSet, map[string]*ast.File) {
	t.Helper()
	fset := token.NewFileSet()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	vars, top, tests := map[string]bool{}, map[*ast.ValueSpec]bool{}, map[string]*ast.File{}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".go") {
			continue
		}
		f, err := parser.ParseFile(fset, filepath.Join(dir, e.Name()), nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range f.Decls {
			g, ok := d.(*ast.GenDecl)
			if !ok || g.Tok != token.VAR {
				continue
			}
			for _, s := range g.Specs {
				vs := s.(*ast.ValueSpec)
				top[vs] = true
				for _, n := range vs.Names {
					vars[n.Name] = true
				}
			}
		}
		if strings.HasSuffix(e.Name(), "_test.go") {
			tests[e.Name()] = f
		}
	}
	return vars, top, fset, tests
}

func TestNoNewPackageVarWrittenByRoutesTests(t *testing.T) {
	root := repoRootForLint(t)
	vars, top, fset, tests := packageVars(t, filepath.Join(root, "coral-go", "internal", "server", "routes"))
	if len(tests) < 100 {
		t.Fatalf("found only %d test files in internal/server/routes", len(tests))
	}
	where := map[string][]string{}
	for name, f := range tests {
		for v, ls := range sharedVarWrites(fset, f, vars, top) {
			for _, l := range ls {
				where[v] = append(where[v], fmt.Sprintf("%s:%d", name, l))
			}
		}
	}
	cur := make([]string, 0, len(where))
	for v := range where {
		cur = append(cur, v)
	}
	sort.Strings(cur)
	const file = "testdata/routes_test_shared_vars_baseline.json"
	if os.Getenv(updateBaselinesEnv) == "1" {
		writeJSON(t, file, cur)
		t.Logf("wrote %s: %d variables", file, len(cur))
		return
	}
	var base []string
	readJSON(t, file, &base)
	was := map[string]bool{}
	for _, v := range base {
		was[v] = true
	}
	for _, v := range cur {
		if !was[v] {
			sort.Strings(where[v])
			t.Errorf("a routes test writes package-level variable %s (%s): every test in the package shares it, so they cannot run side by side; pass the value in (a field of the handler, a parameter, an option) instead",
				v, strings.Join(where[v], ", "))
		}
	}
	for _, v := range base {
		if _, ok := where[v]; !ok {
			t.Errorf("no routes test writes %s any more: good; take it out of %s (%s=1 go test ./internal/testguard -run NoNewPackageVar)", v, file, updateBaselinesEnv)
		}
	}
}

// ── Check 3: Go tests that read page source are in the map ──────────────

const frontendImport = "github.com/subgentic/coral/pkg/frontend"
const pageSourceRoot = "coral-go/pkg/frontend"

// pageSourceReads returns what a test file reads of the dashboard's page source (pkg/frontend's static/ and templates/), repo-relative (a file, or a folder as dir/**), or nil.
// It sees a path as a string or as filepath.Join's literal parts: relative to the test's folder ("../../pkg/frontend/static/x.js", in package frontend "static/x.js"), or to the module
// ("pkg/frontend/templates/..." after a root, with or without a leading coral-go). It sees the embedded copies too: frontend.Static and frontend.Templates (Static and Templates in package
// frontend, staticFS in package server) and the functions that read them, ParseIndex (the templates) and StartupModules (the static files). A path that is only data
// ("coral-go/pkg/frontend/static/a.js" as a diff's file name, "/static/app.js" as a URL) is not a read.
func pageSourceReads(f goTestFile) []string {
	set := map[string]bool{}
	inFrontend := f.dir == pageSourceRoot
	fe := importName(f.file, frontendImport)
	keep := func(p string, dir bool) {
		if strings.ContainsAny(p, " %\t\n") {
			return // a message or a format, not a path
		}
		p = path.Clean(p)
		if p != pageSourceRoot && !strings.HasPrefix(p, pageSourceRoot+"/static") && !strings.HasPrefix(p, pageSourceRoot+"/templates") {
			return
		}
		if dir || path.Ext(p) == "" {
			p += "/**"
		}
		set[p] = true
	}
	// lit places one path written in a test: relative to the test's folder, or (fromRoot) to the repository or the module.
	lit := func(s string, fromRoot bool) {
		dir := strings.HasSuffix(s, "/")
		switch {
		case strings.HasPrefix(s, "../"):
			keep(path.Join(f.dir, s), dir)
		case inFrontend && !fromRoot && (s == "static" || s == "templates" || strings.HasPrefix(s, "static/") || strings.HasPrefix(s, "templates/")):
			keep(path.Join(f.dir, s), dir)
		case strings.HasPrefix(s, "pkg/frontend/") || s == "pkg/frontend":
			keep("coral-go/"+s, dir)
		case fromRoot && strings.HasPrefix(s, "coral-go/pkg/frontend"):
			keep(s, dir)
		}
	}
	embedded := func(name string) {
		switch name {
		case "Static", "StartupModules":
			set[pageSourceRoot+"/static/**"] = true
		case "Templates", "ParseIndex":
			set[pageSourceRoot+"/templates/**"] = true
		}
	}
	joins := map[*ast.BasicLit]bool{}
	ast.Inspect(f.file, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.CallExpr:
			s, ok := x.Fun.(*ast.SelectorExpr)
			if !ok || s.Sel.Name != "Join" {
				return true
			}
			if id, ok := s.X.(*ast.Ident); !ok || (id.Name != importName(f.file, "path/filepath") && id.Name != importName(f.file, "path")) {
				return true
			}
			if len(x.Args) > 0 && scratchRoot(x.Args[0]) {
				for _, a := range x.Args {
					if b, ok := a.(*ast.BasicLit); ok {
						joins[b] = true
					}
				}
				return true // a path under t.TempDir() is a fixture the test writes, not the page source (task #27579: test_rules_test.go)
			}
			first := -1
			var parts []string
			for i, a := range x.Args {
				b, ok := a.(*ast.BasicLit)
				if !ok || b.Kind != token.STRING {
					if first >= 0 {
						parts = nil // a variable after the literals: not a path this can follow
						break
					}
					continue
				}
				v, err := strconv.Unquote(b.Value)
				if err != nil {
					continue
				}
				if first < 0 {
					first = i
				}
				parts = append(parts, v)
				joins[b] = true
			}
			if len(parts) > 0 {
				lit(path.Join(parts...), first > 0)
			}
		case *ast.BasicLit:
			if x.Kind != token.STRING || joins[x] {
				return true
			}
			if v, err := strconv.Unquote(x.Value); err == nil {
				lit(v, false)
			}
		case *ast.SelectorExpr:
			if id, ok := x.X.(*ast.Ident); ok && fe != "" && id.Name == fe && id.Obj == nil {
				embedded(x.Sel.Name)
			}
		case *ast.Ident:
			if x.Obj != nil {
				return true
			}
			if inFrontend {
				embedded(x.Name)
			}
			if f.dir == "coral-go/internal/server" && x.Name == "staticFS" {
				set[pageSourceRoot+"/static/**"] = true
			}
		}
		return true
	})
	if len(set) == 0 {
		return nil
	}
	out := make([]string, 0, len(set))
	for p := range set {
		covered := false
		for q := range set {
			if q != p && strings.HasSuffix(q, "/**") && strings.HasPrefix(p, strings.TrimSuffix(q, "**")) {
				covered = true // static/x.js is in static/**
			}
		}
		if !covered {
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out
}

// scratchRoot is whether a filepath.Join's first argument is a folder the test made for itself: a variable set from t.TempDir() or os.MkdirTemp. A path under it is a
// fixture ("coral-go/pkg/frontend/static/nav.js" in a scratch repository), so the test reads none of the real page source through it.
func scratchRoot(e ast.Expr) bool {
	id, ok := e.(*ast.Ident)
	if !ok || id.Obj == nil {
		return false
	}
	as, ok := id.Obj.Decl.(*ast.AssignStmt)
	if !ok {
		return false
	}
	for i, l := range as.Lhs {
		if lid, ok := l.(*ast.Ident); !ok || lid.Name != id.Name {
			continue
		}
		rhs := as.Rhs[0]
		if len(as.Rhs) == len(as.Lhs) {
			rhs = as.Rhs[i]
		}
		call, ok := rhs.(*ast.CallExpr)
		if !ok {
			return false
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		return ok && (sel.Sel.Name == "TempDir" || sel.Sel.Name == "MkdirTemp")
	}
	return false
}

// thisLint is this file: its examples name page source paths but it reads none.
const thisLint = "coral-go/internal/testguard/go_test_rules_lint_test.go"

const sourceReadersMap = "tests/frontend/source_readers.json"

func TestGoTestsThatReadPageSourceAreMapped(t *testing.T) {
	root := repoRootForLint(t)
	cur := map[string][]string{}
	for _, f := range goTestFiles(t) {
		if f.rel == thisLint {
			continue
		}
		var reads []string
		for _, p := range pageSourceReads(f) {
			if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(strings.TrimSuffix(p, "/**")))); err == nil {
				reads = append(reads, p) // a name that is not on disk is a test's own example (agent_docs/a.md.gz)
			}
		}
		if len(reads) > 0 {
			cur[f.rel] = reads
		}
	}
	mapPath := filepath.Join(root, filepath.FromSlash(sourceReadersMap))
	doc := map[string]json.RawMessage{}
	if b, err := os.ReadFile(mapPath); err == nil {
		if err := json.Unmarshal(b, &doc); err != nil {
			t.Fatalf("%s: %v", sourceReadersMap, err)
		}
	} else if !os.IsNotExist(err) {
		t.Fatal(err)
	}
	listed := map[string][]string{}
	if raw, ok := doc["go"]; ok {
		if err := json.Unmarshal(raw, &listed); err != nil {
			t.Fatalf("%s: \"go\" is not a map of test file to paths: %v", sourceReadersMap, err)
		}
	}
	if os.Getenv(updateBaselinesEnv) == "1" {
		next := map[string][]string{}
		for rel, reads := range cur {
			if old, ok := listed[rel]; ok && len(old) > 0 {
				next[rel] = old // a reviewer's narrower list stays
			} else {
				next[rel] = reads
			}
		}
		b, _ := json.Marshal(next)
		doc["go"] = b
		out, _ := json.MarshalIndent(doc, "", "  ")
		if err := os.WriteFile(mapPath, append(out, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("wrote %s: %d Go tests", sourceReadersMap, len(next))
		return
	}
	for _, rel := range unionKeys(cur, listed) {
		reads, isReader := cur[rel]
		paths, isListed := listed[rel]
		switch {
		case isReader && !isListed:
			b, _ := json.Marshal(reads)
			t.Errorf("%s reads the dashboard's page source (%s) and is not in %s: add \"%s\": %s under \"go\" (the files or dir/** it reads), so a change to that page lists this test to run before review",
				rel, strings.Join(reads, ", "), sourceReadersMap, rel, b)
		case !isReader:
			t.Errorf("%s is under \"go\" in %s but does not read the page source (or is gone): take it out", rel, sourceReadersMap)
		case len(paths) == 0:
			t.Errorf("%s: its list in %s is empty: name the files or dir/** it reads", rel, sourceReadersMap)
		default:
			for _, p := range paths {
				disk := strings.TrimSuffix(p, "/**")
				if !strings.HasPrefix(p, pageSourceRoot+"/") && p != pageSourceRoot+"/**" {
					t.Errorf("%s: %q in %s is not under %s", rel, p, sourceReadersMap, pageSourceRoot)
				} else if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(disk))); err != nil {
					t.Errorf("%s: %q in %s does not exist", rel, p, sourceReadersMap)
				}
			}
		}
	}
}

// ── helpers ─────────────────────────────────────────────────────────────

func unionKeys[A, B any](a map[string]A, b map[string]B) []string {
	seen := map[string]bool{}
	for k := range a {
		seen[k] = true
	}
	for k := range b {
		seen[k] = true
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func readJSON(t *testing.T, file string, v any) {
	t.Helper()
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatalf("%v (write it with %s=1)", err, updateBaselinesEnv)
	}
	if err := json.Unmarshal(b, v); err != nil {
		t.Fatalf("%s: %v", file, err)
	}
}

func writeJSON(t *testing.T, file string, v any) {
	t.Helper()
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, append(b, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
}

// ── the detectors on small sources (red-first: each kind is found, and the near misses are not) ─────────

func parseSnippet(t *testing.T, src string) (*token.FileSet, *ast.File) {
	t.Helper()
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "x_test.go", src, 0)
	if err != nil {
		t.Fatal(err)
	}
	return fset, f
}

func TestWaitFindingsSeesSleepsStopwatchesAndRetryLoops(t *testing.T) {
	fset, f := parseSnippet(t, `package x
import ("testing"; "time"; "github.com/stretchr/testify/assert")
func TestA(t *testing.T) {
	time.Sleep(10 * time.Millisecond)
	<-time.After(time.Second)
	start := time.Now()
	elapsed := time.Since(start)
	if elapsed > time.Second { t.Fatalf("slow") }
	if time.Since(start).Seconds() >= 2 { t.Errorf("slow") }
	assert.Less(t, time.Since(start), time.Second)
	for attempt := 0; attempt < 3; attempt++ {}
	for retries := range 5 { _ = retries }
	// near misses: a poll deadline, a select timeout, an elapsed time only logged, an ordinary loop
	for time.Since(start) < time.Second { break }
	select { case <-time.After(time.Second): }
	t.Logf("took %v", time.Since(start))
	for i := 0; i < 3; i++ {}
	if elapsed > time.Second { t.Logf("slow") }
}`)
	got := map[string]int{}
	for _, w := range waitFindings(fset, f) {
		got[w.kind]++
	}
	want := map[string]int{"sleep": 2, "elapsed": 3, "retry": 2}
	for k, n := range want {
		if got[k] != n {
			t.Errorf("%s: found %d, want %d (all: %v)", k, got[k], n, got)
		}
	}
}

func TestSharedVarWritesSeesPackageAndImportedVarsNotLocals(t *testing.T) {
	fset, f := parseSnippet(t, `package x
import ("testing"; "net/http")
var hook func()
var limits = map[string]int{}
func TestA(t *testing.T) {
	old := hook
	hook = func() {}
	t.Cleanup(func() { hook = old })
	limits["a"] = 2
	http.DefaultClient = nil
	counter++
	var local int
	local = 3
	hook := 1 // shadows
	hook = 2
	_ = local
}`)
	vars := map[string]bool{"hook": true, "limits": true, "counter": true}
	top := map[*ast.ValueSpec]bool{}
	for _, d := range f.Decls {
		if g, ok := d.(*ast.GenDecl); ok && g.Tok == token.VAR {
			for _, s := range g.Specs {
				top[s.(*ast.ValueSpec)] = true
			}
		}
	}
	got := sharedVarWrites(fset, f, vars, top)
	if len(got["hook"]) != 2 || len(got["limits"]) != 1 || len(got["http.DefaultClient"]) != 1 || len(got["counter"]) != 1 || len(got) != 4 {
		t.Errorf("writes: %v (want hook twice, the shadowing local not counted, limits, http.DefaultClient and counter once each)", got)
	}
}

func TestPageSourceReadsFollowsThePackageFolder(t *testing.T) {
	_, f := parseSnippet(t, `package x
import ("os"; "path/filepath"; "github.com/subgentic/coral/pkg/frontend")
func TestA() {
	os.ReadFile("../../pkg/frontend/static/routes.js")
	_ = frontend.Templates
	_ = "coral-go/pkg/frontend/static/a.js" // a path as data, not a read
	_ = "../../pkg/tunnel/routes.go"
	_ = filepath.Join(root, "pkg/frontend/templates/includes/modals.html")
	_ = filepath.Join("..", "..", "pkg", "frontend", "static", "css")
	_ = filepath.Join(root, "coral-go", "pkg", "frontend", "static", "agent_docs")
	_ = "pkg/frontend/bundle.go\tlazyPlugin" // Go source of the package, not page source
	_, _ = frontend.ParseIndex()
}`)
	got := pageSourceReads(goTestFile{rel: "coral-go/internal/server/x_test.go", dir: "coral-go/internal/server", file: f})
	want := []string{"coral-go/pkg/frontend/static/agent_docs/**", "coral-go/pkg/frontend/static/css/**", "coral-go/pkg/frontend/static/routes.js", "coral-go/pkg/frontend/templates/**"} // modals.html is in templates/**
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Errorf("reads %v, want %v", got, want)
	}
	_, g := parseSnippet(t, `package x
func TestB() { _ = "../../pkg/tunnel/x.go"; _ = "/static/app.js" }`)
	if r := pageSourceReads(goTestFile{rel: "coral-go/internal/server/y_test.go", dir: "coral-go/internal/server", file: g}); r != nil {
		t.Errorf("a file that reads no page source: %v", r)
	}
	_, h := parseSnippet(t, `package x
import "os"
func TestC(p string) { os.ReadFile("../../pkg/frontend/" + p); os.ReadFile("../../pkg/frontend/static/app.js") }`)
	if r := pageSourceReads(goTestFile{rel: "coral-go/internal/server/z_test.go", dir: "coral-go/internal/server", file: h}); strings.Join(r, " ") != "coral-go/pkg/frontend/**" {
		t.Errorf("a folder read with a name added at run time is the whole folder, and covers app.js: %v", r)
	}
	_, k := parseSnippet(t, `package x
import ("os"; "path/filepath"; "testing")
func TestD(t *testing.T) {
	dir := t.TempDir()
	tmp, _ := os.MkdirTemp("", "x")
	os.WriteFile(filepath.Join(dir, "coral-go/pkg/frontend/static/nav.js"), nil, 0o644)
	os.MkdirAll(filepath.Join(tmp, "coral-go", "pkg", "frontend", "templates"), 0o755)
	os.ReadFile(filepath.Join(root, "coral-go/pkg/frontend/static/app.js"))
}`)
	if r := pageSourceReads(goTestFile{rel: "coral-go/cmd/x/w_test.go", dir: "coral-go/cmd/x", file: k}); strings.Join(r, " ") != "coral-go/pkg/frontend/static/app.js" {
		t.Errorf("a path under t.TempDir() or os.MkdirTemp is a fixture, not a read; the read under root still counts: %v", r)
	}
}
